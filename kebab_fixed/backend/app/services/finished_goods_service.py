"""Finished goods: list, create, finish-day.

The ``finish_day`` operation is the MES's terminal step and MUST:
    * run inside a single transaction,
    * record every kg of packaging consumption,
    * emit ``stock_movements`` IN entries for every finished_goods row,
    * emit ``stock_movements`` OUT entries for the seasoned_meat consumed,
    * deduct seasoned_meat.kg_reserved + kg_available (and bump kg_used),
    * maintain write-time lineage (source_mixing_ids / seasoned / deboning).
"""
import json
from datetime import datetime
from typing import Any, Dict, List

from fastapi import HTTPException

from app.db import (
    cx_execute,
    cx_execute_returning,
    cx_execute_rowcount,
    cx_query_all,
    cx_query_one,
    query_all,
    transaction,
)
from app.logging_config import get_logger
from app.models.production import (
    FinishDayDto,
    FinishDayEntry,
    FinishedGoodCreate,
)
from app.utils.body import body_get
from app.utils.batch_numbers import kebab_batch_no, production_mixed_batch_no
from app.utils.ids import cuid, next_seq, now_iso
from app.utils.stock import create_stock_movement

logger = get_logger(__name__)


# ── Helpers ────────────────────────────────────────────────────────────

def _resolve_lineage(conn, seasoned_batch_nos: List[str]) -> Dict[str, List[str]]:
    """Walk seasoned_meat → mixing_orders → lots → meat_stock → raw_batches.

    Returns a dict of ID lists suitable for the finished_goods lineage columns.
    """
    mixing_order_ids: List[str] = []
    seasoned_meat_ids: List[str] = []
    deboning_entry_ids: List[str] = []
    raw_batch_ids: List[str] = []
    supplier_ids: List[str] = []

    for bno in seasoned_batch_nos or []:
        sm = cx_query_one(
            conn, "SELECT * FROM seasoned_meat WHERE batch_no=%s", (bno,)
        )
        if not sm:
            continue
        if sm["id"] not in seasoned_meat_ids:
            seasoned_meat_ids.append(sm["id"])

        for did in sm.get("source_deboning_ids") or []:
            if did and did not in deboning_entry_ids:
                deboning_entry_ids.append(did)

        mo = cx_query_one(
            conn,
            "SELECT * FROM mixing_orders WHERE order_no=%s",
            (sm.get("mixing_order_no"),),
        )
        if mo and mo["id"] not in mixing_order_ids:
            mixing_order_ids.append(mo["id"])
            lots = cx_query_all(
                conn,
                """
                SELECT mol.meat_stock_id, ms.raw_batch_id, ms.deboning_session_id
                FROM mixing_order_lots mol
                LEFT JOIN meat_stock ms ON ms.id = mol.meat_stock_id
                WHERE mol.order_id = %s
                """,
                (mo["id"],),
            )
            for lot in lots:
                if (
                    lot.get("deboning_session_id")
                    and lot["deboning_session_id"] not in deboning_entry_ids
                ):
                    deboning_entry_ids.append(lot["deboning_session_id"])
                if (
                    lot.get("raw_batch_id")
                    and lot["raw_batch_id"] not in raw_batch_ids
                ):
                    raw_batch_ids.append(lot["raw_batch_id"])
                    rb = cx_query_one(
                        conn,
                        "SELECT supplier_id FROM raw_batches WHERE id=%s",
                        (lot["raw_batch_id"],),
                    )
                    if (
                        rb
                        and rb.get("supplier_id")
                        and rb["supplier_id"] not in supplier_ids
                    ):
                        supplier_ids.append(rb["supplier_id"])

    return {
        "mixing_order_ids": mixing_order_ids,
        "seasoned_meat_ids": seasoned_meat_ids,
        "deboning_entry_ids": deboning_entry_ids,
        "raw_batch_ids": raw_batch_ids,
        "supplier_ids": supplier_ids,
    }


def _consume_seasoned_for_entry(
    conn,
    *,
    plan_id: str,
    plan_line_id: str,
    entry_qty: int,
    total_kg: float,
    seasoned_batch_nos: List[str],
    recipe_id: str = "",
) -> float:
    """Zdejmij seasoned_meat odpowiadające ``entry_qty`` sztuk z linii planu.

    Strategia:
        1. Spróbuj wczytać ``production_plan_lines.batch_allocation`` —
           tam plan zapamiętał kto-ile-kg ma dostarczyć. Skaluj proporcjonalnie
           ``entry_qty / line.qty`` (operator może domykać w kilku wpisach).
        2. Brak alokacji w planie → fallback: równy podział ``total_kg``
           pomiędzy ``seasoned_batch_nos``.

    Dla każdej partii:
        * lockuje wiersz ``FOR UPDATE``,
        * dekrementuje kg_reserved i kg_available, inkrementuje kg_used,
        * emituje ``stock_movements`` OUT (źródło: plan).

    Zdejmuje najwyżej tyle, ile partia ma: wyrób już powstał, więc brak
    w masowni nie blokuje zapisu. Zwraca kilogramy, których zabrakło.

    Funkcja musi działać wewnątrz transakcji wywołującego.
    """
    if total_kg <= 0:
        return 0.0

    per_batch: Dict[str, Dict[str, Any]] = {}

    if plan_line_id:
        line = cx_query_one(
            conn,
            """
            SELECT batch_allocation, qty
            FROM production_plan_lines
            WHERE id = %s FOR UPDATE
            """,
            (plan_line_id,),
        )
        if line:
            ba = line.get("batch_allocation") or {}
            if isinstance(ba, str):
                try:
                    ba = json.loads(ba)
                except Exception:
                    ba = {}
            line_qty = max(1, int(line.get("qty") or 0))
            scale = entry_qty / line_qty if line_qty > 0 else 1.0
            if isinstance(ba, dict):
                def _add(bid: str, batch_no: str, kg: float) -> None:
                    take = round(kg * scale, 3)
                    if not bid or take <= 0:
                        return
                    cur = per_batch.setdefault(bid, {"kg": 0.0, "batch_no": batch_no or ""})
                    cur["kg"] = round(float(cur["kg"]) + take, 3)

                for batch_no, alloc in ba.items():
                    if not isinstance(alloc, dict):
                        continue
                    parts = alloc.get("parts")
                    if isinstance(parts, dict):
                        # Kubełek sztuk mieszanych (PM) — kg siedzą w parts,
                        # konsumpcja schodzi z partii źródłowych.
                        for p_no, p in parts.items():
                            if isinstance(p, dict):
                                _add(p.get("batch_id"), p_no, float(p.get("kg") or 0))
                        continue
                    _add(alloc.get("batch_id"), batch_no, float(alloc.get("kg") or 0))

    # Fallback: equal split when allocation missing — NIE dla planów z blokadą
    # palet (plan produkcji 26.11.2026): tam partia wynika z palet, a zgadywanie
    # po równo zapisałoby zużycie, którego nikt nie potwierdził.
    gated = bool(plan_id) and bool((cx_query_one(
        conn, "SELECT pallet_gate FROM production_plans WHERE id=%s", (plan_id,)) or {}).get("pallet_gate"))
    if not per_batch and seasoned_batch_nos and not gated:
        share = round(total_kg / max(1, len(seasoned_batch_nos)), 3)
        for bno in seasoned_batch_nos:
            # Ten sam surowiec przyprawiony na dwie receptury daje dwa wsady
            # o jednym numerze (802 w KIRMIZI i w WROCŁAWIU, prod 29.12.2026).
            wsady = cx_query_all(
                conn,
                """SELECT id, kg_available FROM seasoned_meat
                    WHERE batch_no=%s AND (%s='' OR COALESCE(recipe_id,'') IN ('', %s))
                    ORDER BY production_day NULLS LAST, created_at, id""",
                (bno, recipe_id or "", recipe_id or ""),
            )
            zostalo = share
            for i, sm in enumerate(wsady):
                # Ostatni wsad bierze resztę — brak wyjdzie niżej, przy zdejmowaniu.
                kg = zostalo if i == len(wsady) - 1 else min(zostalo, float(sm.get("kg_available") or 0))
                if kg > 0:
                    per_batch[sm["id"]] = {"kg": round(kg, 3), "batch_no": bno}
                    zostalo = round(zostalo - kg, 3)

    # Skany zdjęły już swoje kg z partii z etykiety — tu tylko reszta.
    if plan_line_id and per_batch:
        from app.services.przyprawione_skan_service import zdjete_skanami
        ln = cx_query_one(conn, "SELECT seasoned_taken FROM production_plan_lines WHERE id=%s", (plan_line_id,))
        for bid, kg in zdjete_skanami(ln or {}).items():
            if bid in per_batch:
                per_batch[bid]["kg"] = round(max(0.0, float(per_batch[bid]["kg"]) - kg), 3)

    if not per_batch:
        logger.warning(
            "finish_day.seasoned_consume.no_target",
            extra={
                "plan_id": plan_id,
                "plan_line_id": plan_line_id,
                "total_kg": total_kg,
                "seasoned_batch_nos": seasoned_batch_nos,
            },
        )
        return 0.0

    # Lock all touched rows in deterministic order first to avoid deadlocks
    dostepne: Dict[str, float] = {}
    for bid in sorted(per_batch.keys()):
        sm = cx_query_one(
            conn,
            "SELECT id, kg_available FROM seasoned_meat WHERE id=%s FOR UPDATE",
            (bid,),
        )
        dostepne[bid] = float((sm or {}).get("kg_available") or 0)

    brak = 0.0
    for bid, payload in per_batch.items():
        potrzeba = float(payload["kg"])
        if potrzeba <= 0:
            continue
        # Baza na produkcji pilnuje: wyprodukowane − zużyte = dostępne.
        take = round(min(potrzeba, dostepne[bid]), 3)
        if potrzeba - take > 0.01:
            brak = round(brak + potrzeba - take, 3)
            logger.warning("seasoned_consume.za_malo", extra={
                "batch_no": payload["batch_no"], "potrzeba": potrzeba, "bylo": dostepne[bid], "source_id": plan_id})
        if take <= 0:
            continue
        # Konsumpcja: zdejmij z kg_available, dodaj do kg_used.
        # kg_reserved NIE ruszamy tutaj — to robi `release_plan_reservations`
        # przy zamknięciu planu (finish_day kończy => zwalnia wszystkie
        # rezerwacje planu hurtowo, niezależnie czy linie zostały wyprodukowane).
        # Bez tego nie-wyprodukowane linie zostawały z kg_reserved na zawsze.
        cx_execute(
            conn,
            """
            UPDATE seasoned_meat
            SET kg_available = GREATEST(0, kg_available - %s),
                kg_used      = COALESCE(kg_used, 0) + %s
            WHERE id = %s
            """,
            (take, take, bid),
        )
        create_stock_movement(
            conn,
            product_type="seasoned",
            batch_id=bid,
            qty=take,
            movement_type="OUT",
            source_type="plan",
            source_id=plan_id,
        )
    return brak


def _consume_packaging(conn, packaging_id: str, qty: int, source_id: str) -> None:
    """Deduct packaging atomically with FOR UPDATE + >= guard."""
    if not packaging_id or qty <= 0:
        return
    pkg = cx_query_one(
        conn, "SELECT * FROM packaging WHERE id=%s FOR UPDATE", (packaging_id,)
    )
    if not pkg:
        raise HTTPException(
            404, f"Opakowanie nie znalezione: {packaging_id}"
        )
    kg_available = float(pkg.get("kg_available") or 0)
    if kg_available < qty - 0.01:
        raise HTTPException(
            400,
            f"Niewystarczająca ilość opakowania '{pkg.get('name','?')}': "
            f"dostępne {kg_available}, wymagane {qty}",
        )
    rowcount = cx_execute_rowcount(
        conn,
        """
        UPDATE packaging
        SET kg_available = kg_available - %s,
            kg_used = COALESCE(kg_used, 0) + %s
        WHERE id = %s AND kg_available >= %s
        """,
        (qty, qty, packaging_id, qty),
    )
    if rowcount == 0:
        raise HTTPException(
            409,
            f"Race condition na opakowaniu {packaging_id} (update failed)",
        )
    create_stock_movement(
        conn,
        product_type="packaging",
        batch_id=packaging_id,
        qty=float(qty),
        movement_type="OUT",
        source_type="finished_goods",
        source_id=source_id,
    )


# ── Queries ────────────────────────────────────────────────────────────

def list_finished() -> List[Dict]:
    items = query_all("SELECT * FROM finished_goods ORDER BY created_at DESC")
    for item in items:
        item["sub_entries"] = query_all(
            "SELECT * FROM finished_goods_sessions WHERE goods_id = %s ORDER BY added_at",
            (item["id"],),
        )
    return items


def create_finished_good(dto: FinishedGoodCreate) -> Dict:
    """Jeden wyrób wpisany ręcznie z biura."""
    with transaction() as conn:
        return _create_finished_good(conn, dto)


def create_finished_goods_bulk(items: List[FinishedGoodCreate]) -> List[Dict]:
    """Kilka wyrobów naraz — JEDNA transakcja.

    Biuro zaznacza kilka pozycji zamówienia i klika raz. Bez wspólnej
    transakcji błąd na trzeciej pozycji (np. brak tulei) zostawiłby dwa
    wyroby, zdjęte tuleje i operatora bez pojęcia, co właściwie weszło.
    """
    if not items:
        return []
    with transaction() as conn:
        out = [_create_finished_good(conn, dto) for dto in items]
    logger.info("finished_goods.created_bulk", extra={"rows": len(out)})
    return out


def zmien_rodzaj(goods_id: str, product_type_id: str) -> Dict[str, Any]:
    """Popraw RODZAJ na wierszu wyrobu gotowego.

    Rodzaj jest częścią tożsamości wyrobu (UDO 100% i MIX 95/5 mają tę samą
    recepturę, tuleję i wagę, a inny skład mięsa), więc pomyłka przy wpisie
    robi na magazynie towar, którego tam nie ma. Dotąd jedyną drogą był SQL
    na produkcji (Truva 80 × 20 kg, 28.08.2026).

    Poprawiamy TYLKO wiersz, z którego nic nie wyjechało. Po wydaniu rodzaj
    stoi już na WZ i HDI u klienta — cicha zmiana rozjechałaby magazyn
    z dokumentami, a papieru u odbiorcy i tak nie poprawi.
    """
    with transaction() as conn:
        row = cx_query_one(
            conn,
            "SELECT id, product_type_name, qty_shipped, recipe_name, kg_per_unit "
            "FROM finished_goods WHERE id=%s FOR UPDATE", (goods_id,))
        if not row:
            raise HTTPException(404, "Wiersz wyrobu gotowego nie istnieje")
        if int(row.get("qty_shipped") or 0) > 0:
            raise HTTPException(
                409,
                f"Z tej pozycji wyjechało już {row['qty_shipped']} szt. — rodzaj stoi "
                f"na wystawionych dokumentach. Anuluj wydanie albo zrób korektę.")

        pt = cx_query_one(
            conn, "SELECT id, name FROM product_types WHERE id=%s", (product_type_id,))
        if not pt:
            raise HTTPException(404, "Nie ma takiego rodzaju w kartotece")

        cx_execute(
            conn,
            "UPDATE finished_goods SET product_type_id=%s, product_type_name=%s WHERE id=%s",
            (pt["id"], pt["name"], goods_id))

    logger.info("finished_goods.type_changed", extra={
        "goods_id": goods_id, "z_rodzaju": row.get("product_type_name") or "",
        "na_rodzaj": pt["name"]})
    return {"id": goods_id, "productTypeId": pt["id"], "productTypeName": pt["name"],
            "poprzedni": row.get("product_type_name") or ""}


def zmien_recepture(goods_id: str, recipe_id: str) -> Dict[str, Any]:
    """Popraw RECEPTURĘ na wierszu wyrobu gotowego.

    Bliźniak `zmien_rodzaj`. Receptura jest częścią tożsamości wyrobu tak samo
    jak rodzaj: pokrycie zamówienia dopasowuje po (rodzaj, receptura, tuleja,
    waga), więc dwie sztuki wpisane z inną recepturą leżą na magazynie, ale
    zamówienia NIE pokrywają — i nikt nie widzi dlaczego, bo na ekranie stoi
    ta sama nazwa rodzaju i ta sama gramatura.

    Realny przypadek (ZAGROS, 30.08.2026): zamówienie na 6 szt. KEBAB YAPRAK
    30 kg w recepturze SHAORMA TRUVA + AROMAT, na magazynie 4 szt. w tej
    recepturze i 2 szt. w recepturze YAPRAK. Zamówienie widziało 4.

    Poprawiamy TYLKO wiersz, z którego nic nie wyjechało — po wydaniu
    receptura stoi już na WZ i HDI u klienta.
    """
    with transaction() as conn:
        row = cx_query_one(
            conn,
            "SELECT id, recipe_name, qty_shipped, product_type_name, kg_per_unit "
            "FROM finished_goods WHERE id=%s FOR UPDATE", (goods_id,))
        if not row:
            raise HTTPException(404, "Wiersz wyrobu gotowego nie istnieje")
        if int(row.get("qty_shipped") or 0) > 0:
            raise HTTPException(
                409,
                f"Z tej pozycji wyjechało już {row['qty_shipped']} szt. — receptura stoi "
                f"na wystawionych dokumentach. Anuluj wydanie albo zrób korektę.")

        rec = cx_query_one(
            conn, "SELECT id, name FROM recipes WHERE id=%s", (recipe_id,))
        if not rec:
            raise HTTPException(404, "Nie ma takiej receptury w kartotece")

        cx_execute(
            conn,
            "UPDATE finished_goods SET recipe_id=%s, recipe_name=%s WHERE id=%s",
            (rec["id"], rec["name"], goods_id))

    logger.info("finished_goods.recipe_changed", extra={
        "goods_id": goods_id, "z_receptury": row.get("recipe_name") or "",
        "na_recepture": rec["name"]})
    return {"id": goods_id, "recipeId": rec["id"], "recipeName": rec["name"],
            "poprzednia": row.get("recipe_name") or ""}


def _match_open_order(conn, dto: FinishedGoodCreate, qty: int) -> str:
    """Numer OTWARTEGO zamówienia, które ten wyrób domyka — albo pusty.

    Wpis bez numeru lądował w „puli bez przypisania", a ta liczy się do
    pokrycia KAŻDEGO pasującego zamówienia naraz: 30 szt. KIRMIZI 50 kg
    pokazywało postęp jednocześnie na ZAGROS i TRUVA (produkcja 26.08.2026).
    Skoro klient, receptura i waga sztuki się zgadzają, wyrób ma trafić do
    KONKRETNEGO zamówienia.

    Dopasowanie jest wąskie i nie zgaduje:
      * ten sam klient (po id, w zapasie po nazwie),
      * ta sama receptura i ta sama waga sztuki — inna waga to inny towar,
      * ten sam RODZAJ i ta sama TULEJA, o ile obie strony je podają: ten sam
        klient miewa dwie pozycje tej samej receptury różniące się właśnie
        rodzajem albo tuleją. Zamówienie, które ich nie precyzuje, przyjmuje
        każdy — brak wskazania nie może blokować dopasowania.
      * zamówienie otwarte i z niepokrytą resztą na tej pozycji.

    Przy kilku pasujących wygrywa NAJSTARSZE — tak samo jak przy wydaniu
    z magazynu, żeby zamówienia domykały się po kolei.
    """
    if dto.client_order_no or not dto.recipe_id or qty <= 0:
        return dto.client_order_no or ""
    if not (dto.client_id or dto.client_name):
        return ""      # produkcja „na magazyn" nie należy do nikogo

    wiersz = cx_query_one(
        conn,
        """
        SELECT o.order_no
        FROM client_orders o
        JOIN client_order_lines l ON l.order_id = o.id
        WHERE o.status NOT IN ('done', 'cancelled') AND NOT o.do_przodu
          AND (o.client_id = %s OR (%s <> '' AND o.client_name = %s))
          AND l.recipe_id = %s
          AND l.kg_per_unit = %s
          AND (%s = '' OR COALESCE(l.product_type_id,'') = '' OR l.product_type_id = %s)
          AND (%s = '' OR COALESCE(l.packaging_id,'') = ''   OR l.packaging_id   = %s)
          AND l.qty > COALESCE((
                SELECT SUM(fg.qty) FROM finished_goods fg
                WHERE fg.client_order_no = o.order_no
                  AND fg.recipe_id = l.recipe_id
                  AND fg.kg_per_unit = l.kg_per_unit
              ), 0)
        -- Pierwszeństwo ma zamówienie, które WYJEŻDŻA najwcześniej, a nie to
        -- złożone najwcześniej. 31.08.2026 YALCIN złożył rano zamówienie na
        -- wyjazd tego samego dnia, a świeże sztuki poszły na zamówienie
        -- sprzed czterech dni jadące dopiero 3 września — auto stało puste
        -- obok pełnej chłodni. Zamówienie bez daty dostawy idzie na koniec:
        -- nie wiadomo, kiedy jedzie, więc nie może wyprzedzać tych, o których
        -- wiadomo.
        ORDER BY o.delivery_date ASC NULLS LAST, o.order_date, o.created_at, o.order_no
        LIMIT 1
        """,
        (dto.client_id or "", dto.client_name or "", dto.client_name or "",
         dto.recipe_id, float(dto.kg_per_unit),
         dto.product_type_id or "", dto.product_type_id or "",
         dto.packaging_id or "", dto.packaging_id or ""),
    )
    return (wiersz or {}).get("order_no") or ""


def przepnij_do_pilniejszego_cx(conn, order_id: str) -> int:
    """Przepina nieruszone sztuki na zamówienie, które wyjeżdża WCZEŚNIEJ.

    POWÓD (biuro, 31.08.2026): YALCIN złożył rano zamówienie na wyjazd tego
    samego dnia. Sztuki wyprodukowane poprzedniego wieczoru były już
    ostemplowane zamówieniem sprzed czterech dni, jadącym 3 września — auto
    stało puste obok pełnej chłodni. Sam stempel nie jest faktem fizycznym,
    tylko PRZYDZIAŁEM, więc wolno go zmienić, dopóki towar nie wyjechał.

    Bierzemy WYŁĄCZNIE:
      * sztuki tego samego klienta,
      * ostemplowane zamówieniem OTWARTYM o PÓŹNIEJSZEJ dacie wyjazdu,
      * nieruszone: nic z wiersza nie wyjechało (`qty_shipped = 0`
        i `qty_available = qty`) — po wydaniu stempel stoi już na WZ i HDI
        u odbiorcy i cicha zmiana rozjechałaby magazyn z dokumentami,
      * tyle, ile pilniejsze zamówienie faktycznie POTRZEBUJE.

    Kolejność FEFO: najstarsza produkcja idzie na najbliższy wyjazd.
    Zwraca liczbę przepiętych sztuk.
    """
    zam = cx_query_one(
        conn,
        "SELECT id, order_no, client_id, client_name, delivery_date "
        "FROM client_orders WHERE id=%s", (order_id,))
    if not zam or not zam.get("delivery_date"):
        # Bez daty wyjazdu nie wiadomo, czy to zamówienie jest pilniejsze.
        return 0

    przepiete = 0
    for linia in cx_query_all(
        conn,
        "SELECT qty, kg_per_unit, recipe_id, product_type_id, packaging_id "
        "FROM client_order_lines WHERE order_id=%s", (order_id,)
    ):
        potrzeba = int(linia.get("qty") or 0) - _juz_przypisane_cx(conn, zam["order_no"], linia)
        if potrzeba <= 0:
            continue

        for wiersz in cx_query_all(
            conn,
            """
            SELECT fg.id, fg.qty, fg.kg_per_unit, fg.client_order_no
            FROM finished_goods fg
            WHERE COALESCE(fg.client_id,'') = COALESCE(%s,'')
              AND (
                -- (1) ostemplowane zamówieniem OTWARTYM, jadącym PÓŹNIEJ
                EXISTS (
                  SELECT 1 FROM client_orders o
                  WHERE o.order_no = fg.client_order_no
                    AND o.id <> %s
                    AND o.status NOT IN ('done','cancelled')
                    AND o.delivery_date IS NOT NULL
                    AND o.delivery_date > %s
                )
                -- (2) albo WOLNE: bez stempla, po zamówieniu zamkniętym albo
                -- ze stemplem wskazującym numer, którego już nie ma. Ten
                -- ostatni przypadek zablokował 31.08.2026 dwanaście sztuk
                -- 70 kg i dwadzieścia dziewięć 30 kg: nosiły numer
                -- „YALCIN/Z/1/08/26", a takiego zamówienia nie ma w bazie,
                -- więc przepinanie po złączeniu ich nie widziało. Ta sama
                -- reguła, co przy pokryciu zamówień (order_stock_service).
                OR COALESCE(fg.client_order_no,'') = ''
                OR NOT EXISTS (
                  SELECT 1 FROM client_orders o2
                  WHERE o2.order_no = fg.client_order_no
                    AND o2.status NOT IN ('done','cancelled')
                )
              )
              AND fg.recipe_id = %s
              AND fg.kg_per_unit = %s
              AND (%s = '' OR COALESCE(fg.product_type_id,'') = '' OR fg.product_type_id = %s)
              AND (%s = '' OR COALESCE(fg.packaging_id,'') = ''   OR fg.packaging_id   = %s)
              AND COALESCE(fg.qty_shipped,0) = 0
              AND fg.qty_available = fg.qty
              AND fg.qty > 0
            ORDER BY fg.produced_date ASC NULLS LAST, fg.created_at ASC
            FOR UPDATE
            """,
            (zam.get("client_id") or "", order_id, zam["delivery_date"],
             linia["recipe_id"], float(linia["kg_per_unit"]),
             linia.get("product_type_id") or "", linia.get("product_type_id") or "",
             linia.get("packaging_id") or "", linia.get("packaging_id") or ""),
        ):
            if potrzeba <= 0:
                break
            ile = int(wiersz["qty"])
            bierzemy = min(potrzeba, ile)
            if bierzemy == ile:
                cx_execute(
                    conn,
                    "UPDATE finished_goods SET client_order_no=%s WHERE id=%s",
                    (zam["order_no"], wiersz["id"]))
            else:
                _odetnij_czesc_wiersza_cx(conn, wiersz, bierzemy, zam["order_no"])
            potrzeba -= bierzemy
            przepiete += bierzemy

    if przepiete:
        logger.info("finished_goods.reallocated", extra={
            "order_no": zam["order_no"], "qty": przepiete})
    return przepiete


def _juz_przypisane_cx(conn, order_no: str, linia) -> int:
    row = cx_query_one(
        conn,
        "SELECT COALESCE(SUM(qty),0) AS q FROM finished_goods "
        "WHERE client_order_no=%s AND recipe_id=%s AND kg_per_unit=%s",
        (order_no, linia["recipe_id"], float(linia["kg_per_unit"])))
    return int(float((row or {}).get("q") or 0))


def _odetnij_czesc_wiersza_cx(conn, wiersz, ile: int, order_no: str) -> str:
    """Dzieli wiersz magazynu: część idzie na pilniejsze zamówienie.

    Ten sam zabieg co przy wydaniu części partii na WZ — źródło maleje,
    a odcięta część powstaje jako nowy wiersz z tą samą partią i produkcją,
    więc identyfikowalność zostaje nietknięta. Zwraca id nowego wiersza.
    """
    nowy_id = cuid()
    kgpu = float(wiersz["kg_per_unit"] or 0)
    cx_execute(
        conn,
        """UPDATE finished_goods
           SET qty=qty-%s, qty_available=qty_available-%s,
               total_kg=GREATEST(0, total_kg-%s)
           WHERE id=%s""",
        (ile, ile, round(ile * kgpu, 3), wiersz["id"]))
    cx_execute(
        conn,
        """INSERT INTO finished_goods
             (id, batch_no, plan_no, product_type_id, product_type_name,
              recipe_id, recipe_name, packaging_id, packaging_name,
              client_name, client_id, client_order_no, qty, kg_per_unit, total_kg,
              qty_available, qty_shipped, produced_date, produced_by,
              seasoned_batch_nos, source_production_id, source_mixing_ids,
              source_seasoned_ids, source_deboning_ids, created_at)
           SELECT %s, batch_no, plan_no, product_type_id, product_type_name,
                  recipe_id, recipe_name, packaging_id, packaging_name,
                  client_name, client_id, %s, %s, kg_per_unit,
                  %s, %s, 0, produced_date, produced_by,
                  seasoned_batch_nos, source_production_id, source_mixing_ids,
                  source_seasoned_ids, source_deboning_ids, now()
           FROM finished_goods WHERE id=%s""",
        (nowy_id, order_no, ile, round(ile * kgpu, 3), ile, wiersz["id"]))
    return nowy_id


def _create_finished_good(conn, dto: FinishedGoodCreate) -> Dict:
    qty = int(dto.qty)
    kg_per_unit = float(dto.kg_per_unit)
    total_kg = round(qty * kg_per_unit, 3)
    produced_date = dto.produced_date or datetime.now().date().isoformat()
    # Numer zamówienia: wskazany ręcznie wygrywa, w przeciwnym razie
    # dopasowujemy do otwartego zamówienia tego klienta.
    # Wyrób z produkcji do przodu nie jest przypisany: pasuje do pierwszego prawdziwego zamówienia.
    from app.services.do_przodu_service import czy_do_przodu_cx
    if czy_do_przodu_cx(conn, dto.client_order_no):
        dto = dto.model_copy(update={"client_order_no": ""})
    client_order_no = _match_open_order(conn, dto, qty)
    if dto.batch_no:
        batch_no = dto.batch_no
    else:
        batch_no = _compute_kebab_batch_no(produced_date, dto.seasoned_batch_nos or [])

    item = cx_execute_returning(
        conn,
        """
        INSERT INTO finished_goods
            (id, batch_no, plan_no, product_type_id, product_type_name,
             recipe_id, recipe_name, packaging_id, packaging_name,
             client_name, client_id, client_order_no, qty, kg_per_unit, total_kg,
             qty_available, qty_shipped, produced_date, produced_by,
             seasoned_batch_nos, created_at)
        VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,0,%s,%s,%s,%s)
        RETURNING *
        """,
        (
            cuid(),
            batch_no,
            dto.plan_no or "",
            dto.product_type_id or "",
            dto.product_type_name or "",
            dto.recipe_id or "",
            dto.recipe_name or "",
            dto.packaging_id or None,
            dto.packaging_name or None,
            dto.client_name or None,
            dto.client_id or None,
            client_order_no or None,
            qty,
            kg_per_unit,
            total_kg,
            qty,
            produced_date,
            dto.produced_by or [],
            dto.seasoned_batch_nos or [],
            now_iso(),
        ),
    )
    assert item is not None

    # Every IN on finished_goods is logged
    if total_kg > 0:
        create_stock_movement(
            conn,
            product_type="finished_goods",
            batch_id=item["id"],
            qty=total_kg,
            movement_type="IN",
            source_type="manual",
            source_id=item["id"],
        )

    if dto.packaging_id and qty > 0:
        _consume_packaging(conn, dto.packaging_id, qty, item["id"])

    # Mięso przyprawione — tylko na wyraźne życzenie (patrz komentarz przy
    # `consume_seasoned` w modelu). Brak partii w masowni NIE blokuje
    # wpisu: biuro wprowadza też historię sprzed wdrożenia, a funkcja
    # sama loguje, że nie miała czego zdjąć.
    if dto.consume_seasoned and total_kg > 0:
        # `plan_id` służy tu wyłącznie jako źródło ruchu magazynowego —
        # przy wpisie ręcznym wskazujemy wiersz wyrobu, żeby OUT mięsa
        # dało się powiązać z tym, co z niego powstało.
        item["seasoned_brak_kg"] = _consume_seasoned_for_entry(
            conn, plan_id=item["id"], plan_line_id="",
            entry_qty=qty, total_kg=total_kg,
            seasoned_batch_nos=dto.seasoned_batch_nos or [],
            recipe_id=dto.recipe_id or "",
        )

    logger.info(
        "finished_goods.created",
        extra={"id": item["id"], "batch_no": item["batch_no"], "qty": qty},
    )
    return item


def finish_day(dto: FinishDayDto) -> Dict[str, Any]:
    """Close a production day: create (or increment) finished_goods rows.

    * One transaction for the whole plan.
    * Full lineage (mixing/seasoned/deboning) resolved at write time.
    * Packaging consumption deducted atomically with FOR UPDATE.
    * Every qty/kg mutation emits a stock_movement record.
    * Plan status flipped to 'done' at the end.
    """
    if not dto.plan_id:
        raise HTTPException(400, "planId wymagane")

    today = datetime.now().date().isoformat()
    created: List[Dict] = []

    with transaction() as conn:
        plan = cx_query_one(
            conn,
            "SELECT * FROM production_plans WHERE id = %s FOR UPDATE",
            (dto.plan_id,),
        )
        if not plan:
            raise HTTPException(404, "Plan nie znaleziony")
        if plan.get("status") == "done":
            raise HTTPException(400, "Plan już zamknięty")

        for entry in dto.entries:
            created.extend(_process_finish_day_entry(conn, plan, entry, today) or [])

        # Zamknij wszystkie linie planu i sam plan.
        # Bez tego linie z qty_done > 0 zostają jako IN_PROGRESS i dashboard
        # nadal pokazuje "Na żywo" mimo że dzień jest zamknięty.
        cx_execute(
            conn,
            """
            UPDATE production_plan_lines
            SET line_status = 'DONE',
                progress_updated_at = COALESCE(progress_updated_at, now())
            WHERE plan_id = %s
              AND qty_done > 0
            """,
            (dto.plan_id,),
        )

        # Zwolnij wszystkie kg_reserved tego planu — niezależnie od tego
        # czy linie zostały faktycznie wyprodukowane. Bez tego nie-wykonane
        # linie blokowały kg_reserved na zawsze (plan.status='done' a
        # rezerwacja stała). Konsumpcja (kg_available / kg_used) odbyła się
        # już per-entry; tu zamykamy stronę rezerwacyjną.
        from app.services.production_plans_service import _restore_reservations
        _restore_reservations(conn, dto.plan_id)

        cx_execute(
            conn,
            "UPDATE production_plans SET status='done' WHERE id=%s",
            (dto.plan_id,),
        )

    logger.info(
        "finished_goods.finish_day",
        extra={
            "plan_id": dto.plan_id,
            "plan_no": plan.get("plan_no"),
            "rows": len([c for c in created if c]),
        },
    )
    return {"created": len([c for c in created if c]), "items": [c for c in created if c]}


def _compute_kebab_batch_no(produced_date: str, seasoned_batch_nos: List[str]) -> str:
    """Numer kebaba (tryb łączony — fallback gdy brak czystej alokacji).

    * 1 partia wsadowa → 'ddmmrr <numer wsadu>' (np. '020626 344').
    * >1 partii (fizycznie zmieszane na PRODUKCJI w tych samych sztukach)
      → nowa partia mieszana PM{n}, numer 'ddmmrr PM{n}'.
      (PP zostaje zarezerwowane dla łączenia w masownicy; historyczne
      numery PPP pozostają w danych i są rozpoznawane jako legacy.)
    """
    if seasoned_batch_nos and len(seasoned_batch_nos) == 1:
        return kebab_batch_no(produced_date, seasoned_batch_nos[0])
    pm = production_mixed_batch_no(next_seq("pm_seq"))
    return kebab_batch_no(produced_date, pm)


def entry_batch_portions(qty, batch_allocation) -> List[Dict[str, Any]]:
    """Rozbij wpis zamknięcia dnia na porcje per partia wsadowa wg
    ``batch_allocation`` (sztuki na partię ustawione w planowaniu).

    Zwraca ``[{"batch_no", "qty", "source_nos"}]`` gdy alokacja dzieli się
    czysto na sztuki (suma ``pieces`` == qty) — wtedy każda partia dostaje
    osobny wiersz finished_goods, więc każda sztuka ma poprawną partię.
    Kubełek sztuk MIESZANYCH (numer PM{n}, kg w ``parts``) daje porcję,
    której ``source_nos`` to partie źródłowe z ``parts`` (lineage).
    W innym wypadku ``[]`` (sygnał: tryb łączony — jedna partia / PM gdy
    fizycznie zmieszane bez alokacji). Spójne z `finished_units` i HDI.
    """
    qty = int(qty or 0)
    ba = batch_allocation if isinstance(batch_allocation, dict) else {}
    portions: List[Dict[str, Any]] = []
    total = 0
    for bno, alloc in ba.items():
        if not isinstance(alloc, dict):
            continue
        pieces = int(alloc.get("pieces") or 0)
        if pieces <= 0:
            continue
        parts = alloc.get("parts")
        source_nos = (
            [p for p in parts.keys() if p]
            if isinstance(parts, dict) and parts
            else [bno]
        )
        total += pieces
        portions.append({"batch_no": bno, "qty": pieces, "source_nos": source_nos})
    if portions and total == qty:
        return portions
    return []


def _upsert_goods_row(conn, plan, entry, today, batch_no, qty, total_kg,
                      seasoned_batch_nos, lineage) -> str:
    """Utwórz lub zinkrementuj jeden wiersz finished_goods dla danej partii
    kebaba (+ sesja + ruch IN). Zwraca id wiersza."""
    src_mixing = lineage["mixing_order_ids"]
    src_seasoned = lineage["seasoned_meat_ids"]
    src_deboning = lineage["deboning_entry_ids"]
    # Produkcja do przodu = wolny zapas klienta, bez przypisania do zamówienia.
    from app.services.do_przodu_service import czy_do_przodu_cx
    stempel = "" if czy_do_przodu_cx(conn, entry.client_order_no) else entry.client_order_no

    # RODZAJ jest częścią tożsamości wiersza, nie opisem. KEBAB UDO 100%
    # i KEBAB MIX 95/5 mają ten sam przepis, tuleję, klienta i wagę, a różnią
    # się składem mięsa — bez `product_type_id` w kluczu dwa rodzaje z tej samej
    # partii wpadłyby w JEDEN wiersz, który zachowałby rodzaj wpisany pierwszy.
    # W bazie to strata nieodwracalna: drugiego rodzaju nie da się już odtworzyć.
    existing = cx_query_one(
        conn,
        """
        SELECT * FROM finished_goods
        WHERE produced_date = %s
          AND batch_no = %s
          AND COALESCE(product_type_id,'') = %s
          AND recipe_id = %s
          AND COALESCE(packaging_id,'') = %s
          AND COALESCE(client_name,'') = %s
          AND kg_per_unit = %s
        FOR UPDATE
        """,
        (today, batch_no, entry.product_type_id or "", entry.recipe_id,
         entry.packaging_id or "", entry.client_name or "", entry.kg_per_unit),
    )

    if existing:
        cx_execute(
            conn,
            """
            UPDATE finished_goods
            SET qty = qty + %s,
                total_kg = total_kg + %s,
                qty_available = qty_available + %s,
                produced_by = array_cat(COALESCE(produced_by,'{}'::text[]), %s::text[]),
                seasoned_batch_nos = (
                    SELECT ARRAY(SELECT DISTINCT unnest(
                        COALESCE(seasoned_batch_nos,'{}'::text[]) || %s::text[]))),
                source_mixing_ids = (
                    SELECT ARRAY(SELECT DISTINCT unnest(
                        COALESCE(source_mixing_ids,'{}'::text[]) || %s::text[]))),
                source_seasoned_ids = (
                    SELECT ARRAY(SELECT DISTINCT unnest(
                        COALESCE(source_seasoned_ids,'{}'::text[]) || %s::text[]))),
                source_deboning_ids = (
                    SELECT ARRAY(SELECT DISTINCT unnest(
                        COALESCE(source_deboning_ids,'{}'::text[]) || %s::text[])))
            WHERE id = %s
            """,
            (qty, total_kg, qty, entry.worker_names, seasoned_batch_nos,
             src_mixing, src_seasoned, src_deboning, existing["id"]),
        )
        item_id = existing["id"]
    else:
        item = cx_execute_returning(
            conn,
            """
            INSERT INTO finished_goods
                (id, batch_no, plan_no, product_type_id, product_type_name,
                 recipe_id, recipe_name, packaging_id, packaging_name,
                 client_name, client_order_no, qty, kg_per_unit, total_kg,
                 qty_available, qty_shipped, produced_date, produced_by,
                 seasoned_batch_nos, source_production_id,
                 source_mixing_ids, source_seasoned_ids, source_deboning_ids,
                 created_at)
            VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,0,%s,%s,%s,%s,%s,%s,%s,%s)
            RETURNING id
            """,
            (cuid(), batch_no, plan["plan_no"], entry.product_type_id,
             entry.product_type_name, entry.recipe_id, entry.recipe_name,
             entry.packaging_id or None, entry.packaging_name or None,
             entry.client_name or None, stempel or None,
             qty, entry.kg_per_unit, total_kg, qty, today, entry.worker_names,
             seasoned_batch_nos, plan["id"], src_mixing, src_seasoned,
             src_deboning, now_iso()),
        )
        assert item is not None
        item_id = item["id"]

    cx_execute(
        conn,
        """
        INSERT INTO finished_goods_sessions
            (id, goods_id, plan_line_id, qty, total_kg,
             seasoned_batch_nos, worker_names, added_at)
        VALUES (%s,%s,%s,%s,%s,%s,%s,%s)
        """,
        (cuid(), item_id, entry.plan_line_id, qty, total_kg,
         seasoned_batch_nos, entry.worker_names, now_iso()),
    )

    if total_kg > 0:
        create_stock_movement(
            conn, product_type="finished_goods", batch_id=item_id,
            qty=total_kg, movement_type="IN", source_type="plan",
            source_id=plan["id"],
        )
    return item_id


def _process_finish_day_entry(
    conn, plan: Dict, entry: FinishDayEntry, today: str
) -> List[Dict]:
    """Zapis wpisu zamknięcia dnia.

    Gdy linia ma rozbicie partii (`batch_allocation`) dzielące się czysto na
    sztuki → OSOBNY wiersz finished_goods per partia (każda sztuka ma poprawną
    partię, spójnie z `finished_units`/HDI). W innym wypadku jeden wiersz
    (partia, a przy fizycznym zmieszaniu — PP). Konsumpcja mięsa i opakowań
    odbywa się RAZ na cały wpis (rozbicie kg per partia w `_consume_seasoned`).
    """
    if entry.qty <= 0:
        return []
    if not entry.seasoned_batch_nos:
        logger.warning(
            "finish_day.missing_seasoned",
            extra={"plan_line_id": entry.plan_line_id,
                   "recipe_id": entry.recipe_id, "qty": entry.qty},
        )

    # Rozbicie partii z linii planu (sztuki per partia). ensure_pm_assigned
    # zamienia ewentualny sentinel sztuk mieszanych na realny numer PM
    # (normalnie zrobiła to już aktywacja planu).
    allocation: Dict[str, Any] = {}
    if entry.plan_line_id:
        ln = cx_query_one(
            conn, "SELECT id, batch_allocation FROM production_plan_lines WHERE id=%s",
            (entry.plan_line_id,))
        if ln:
            from app.services.production_plans_service import ensure_pm_assigned
            allocation = ensure_pm_assigned(conn, ln)

    # Sztuki zeskanowane na hali są JUŻ na magazynie (skan QR księguje je na
    # bieżąco). Tu dopisujemy wyłącznie resztę — per partia, bo pozycja bywa
    # rozbita na kilka i zbiorcze odejmowanie zjadłoby pulę niewłaściwej.
    from app.services.unit_stock_service import booked_by_batch
    zeskanowane = booked_by_batch(conn, entry.plan_line_id)
    juz_na_stanie = sum(zeskanowane.values())

    portions = entry_batch_portions(entry.qty, allocation)
    item_ids: List[str] = []

    if portions:
        # Osobny wiersz per partia — każda sztuka dostaje swój numer partii.
        # Porcja PM (sztuki mieszane) ma lineage z partii źródłowych (parts).
        for p in portions:
            raw = p["batch_no"]
            pqty = int(p["qty"]) - int(zeskanowane.get(raw, 0))
            if pqty <= 0:
                continue
            source_nos = p.get("source_nos") or [raw]
            pkg_kg = round(pqty * entry.kg_per_unit, 3)
            bno = kebab_batch_no(today, raw)
            lineage = _resolve_lineage(conn, source_nos)
            item_ids.append(_upsert_goods_row(
                conn, plan, entry, today, bno, pqty, pkg_kg, source_nos, lineage))
    else:
        # Tryb łączony: jedna partia (lub PP gdy fizycznie zmieszane).
        zostalo = int(entry.qty) - juz_na_stanie
        if zostalo > 0:
            total_kg = round(zostalo * entry.kg_per_unit, 3)
            bno = _compute_kebab_batch_no(today, entry.seasoned_batch_nos or [])
            lineage = _resolve_lineage(conn, entry.seasoned_batch_nos or [])
            item_ids.append(_upsert_goods_row(
                conn, plan, entry, today, bno, zostalo, total_kg,
                entry.seasoned_batch_nos or [], lineage))

    # Konsumpcja seasoned_meat — RAZ na cały wpis (split per partia w środku).
    # Domyka łańcuch audytu — patrz CLAUDE.md "TRACEABILITY MUST WORK BOTH WAYS".
    total_kg = round(entry.qty * entry.kg_per_unit, 3)
    if total_kg > 0:
        _consume_seasoned_for_entry(
            conn, plan_id=plan["id"], plan_line_id=entry.plan_line_id,
            entry_qty=entry.qty, total_kg=total_kg,
            seasoned_batch_nos=entry.seasoned_batch_nos or [],
            recipe_id=entry.recipe_id or "",
        )

    # Opakowania — RAZ na cały wpis, i TYLKO to, czego hala nie zdjęła już
    # na bieżąco. Stanowisko produkcyjne zdejmuje tuleje przy zapisie sztuk
    # i zapisuje licznik w `packaging_used`; bez tego odjęcia zeszłyby drugi
    # raz. Dni prowadzone bez kiosku mają `packaging_used = 0`, więc działają
    # dokładnie jak dotąd.
    # Uwaga: warunek NIE patrzy na `item_ids` — dzień w całości zeskanowany nie
    # tworzy tu żadnego nowego wiersza wyrobu, a tuleje i tak trzeba rozliczyć.
    if entry.packaging_id and entry.qty > 0:
        juz = 0
        if entry.plan_line_id:
            row = cx_query_one(
                conn,
                "SELECT packaging_used FROM production_plan_lines WHERE id=%s",
                (entry.plan_line_id,),
            )
            juz = int((row or {}).get("packaging_used") or 0)
        zostalo = int(entry.qty) - juz
        if zostalo > 0:
            _consume_packaging(conn, entry.packaging_id, zostalo,
                               item_ids[0] if item_ids else entry.plan_line_id)

    # Twardy link sztuka → wyrób gotowy (raz, gdy wszystkie wyroby tej linii już są).
    if entry.plan_line_id:
        from app.services.finished_units_service import link_units_for_plan_line

        link_units_for_plan_line(conn, entry.plan_line_id)

    return [cx_query_one(conn, "SELECT * FROM finished_goods WHERE id=%s", (iid,))
            for iid in item_ids]
