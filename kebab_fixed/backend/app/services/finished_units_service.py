"""finished_units — generacja z planu, skan produkcyjny, lookup."""
from typing import Any, Dict, List

from fastapi import HTTPException

from app.db import cx_execute, cx_query_all, cx_query_one, query_all, query_one, transaction
from app.logging_config import get_logger
from app.utils.ids import cuid, format_carton_no, now_iso
from app.utils.kod_krotki import nowe_id_sztuki
from app.utils.unit_codes import next_produced_status, parse_unit_qr, unit_qr

logger = get_logger(__name__)


def batch_sequence(qty, batch_allocation, seasoned_batch_no=None,
                   seasoned_batch_nos=None) -> List[str]:
    """Numer partii dla każdej z `qty` sztuk, wg `batch_allocation` (rozbicie
    partii ustawione w planowaniu, np. 6 z 346 + 18 z 347).

    Gdy alokacja sumuje się do qty — rozdaj partie per sztuka. W innym wypadku
    (brak alokacji / niezgodna suma) cała linia idzie na jedną partię
    (`seasoned_batch_no`, a w razie braku pierwszy z `seasoned_batch_nos`).
    Spójne z HDI (`hdi_service.units_from_plan_lines`).
    """
    qty = int(qty or 0)
    ba = batch_allocation if isinstance(batch_allocation, dict) else {}
    alloc = {bno: int((info or {}).get("pieces") or 0) for bno, info in ba.items()}
    seq: List[str] = []
    if alloc and sum(alloc.values()) == qty:
        for bno, pieces in alloc.items():
            seq.extend([bno] * int(pieces))
        return seq
    sbn = seasoned_batch_no or ""
    if not sbn and seasoned_batch_nos:
        sbn = seasoned_batch_nos[0] if seasoned_batch_nos else ""
    return [sbn or ""] * qty


def resolve_unit_goods_id(unit_batch_no, candidates) -> "str | None":
    """Twardy link sztuka → wyrób gotowy (finished_goods.id).

    `candidates` to wiersze z junction `finished_goods_sessions` (przez
    plan_line_id sztuki), każdy: ``{"goods_id", "seasoned_batch_nos"}``.

    Zasada: NIGDY nie zgaduj.
      * 0 kandydatów → None (linia bez finished_goods — dzień niezamknięty)
      * dokładnie 1 wyrób → przypisz (nawet gdy batch_no nie pasuje)
      * >1 wyrobów → dezambiguuj po batch_no ∈ seasoned_batch_nos;
        jednoznaczne dopasowanie → przypisz, w przeciwnym razie None
        (sierota do ręcznej decyzji — błędny link gorszy niż brak).
    """
    ids = list({c.get("goods_id") for c in (candidates or []) if c.get("goods_id")})
    if not ids:
        return None
    if len(ids) == 1:
        return ids[0]
    bn = (unit_batch_no or "").strip()
    if not bn:
        return None
    matches = {
        c.get("goods_id")
        for c in candidates
        if c.get("goods_id") and bn in (c.get("seasoned_batch_nos") or [])
    }
    return next(iter(matches)) if len(matches) == 1 else None


def _goods_candidates(conn, plan_line_id: str) -> List[Dict[str, Any]]:
    """Wyroby gotowe powiązane z daną linią planu przez junction."""
    if not plan_line_id:
        return []
    return cx_query_all(
        conn,
        """
        SELECT fgs.goods_id, fg.seasoned_batch_nos
        FROM finished_goods_sessions fgs
        JOIN finished_goods fg ON fg.id = fgs.goods_id
        WHERE fgs.plan_line_id = %s
        """,
        (plan_line_id,),
    )


def link_units_for_plan_line(conn, plan_line_id: str) -> int:
    """Ustaw source_finished_goods_id dla sztuk jednej linii planu (w trwającej tx).

    Wywoływane przy finish_day (gdy powstaje finished_goods) oraz w backfillu.
    Zwraca liczbę zaktualizowanych sztuk.
    """
    if not plan_line_id:
        return 0
    candidates = _goods_candidates(conn, plan_line_id)
    if not candidates:
        return 0
    units = cx_query_all(
        conn,
        "SELECT id, batch_no, source_finished_goods_id FROM finished_units WHERE plan_line_id=%s",
        (plan_line_id,),
    )
    updated = 0
    for u in units:
        gid = resolve_unit_goods_id(u.get("batch_no"), candidates)
        if gid and gid != u.get("source_finished_goods_id"):
            cx_execute(
                conn,
                "UPDATE finished_units SET source_finished_goods_id=%s WHERE id=%s",
                (gid, u["id"]),
            )
            updated += 1
    return updated


def backfill_unit_goods_links() -> Dict[str, int]:
    """Migracja danych: podłącz istniejące sztuki do wyrobów gotowych.

    Idempotentne — pomija sztuki już podłączone. Sztuki, których linia planu
    nie ma jeszcze finished_goods (dzień niezamknięty) zostają NULL — to stan
    oczekujący, NIE sierota. Zwraca statystyki.
    """
    with transaction() as conn:
        plan_lines = cx_query_all(
            conn,
            """
            SELECT DISTINCT plan_line_id
            FROM finished_units
            WHERE plan_line_id IS NOT NULL AND plan_line_id <> ''
              AND source_finished_goods_id IS NULL
            """,
        )
        linked = 0
        for row in plan_lines:
            linked += link_units_for_plan_line(conn, row["plan_line_id"])
    logger.info("finished_units.backfill_goods_links", extra={"linked": linked})
    return {"linked": linked, "plan_lines_checked": len(plan_lines)}


def _insert_unit(conn, line: Dict[str, Any], plan_date: str, qr_seq: int, batch_no: str) -> str:
    uid = nowe_id_sztuki(conn)
    cx_execute(
        conn,
        """
        INSERT INTO finished_units
            (id, qr_code, qr_seq, plan_line_id, order_id, client_name,
             product_type_id, recipe_id, tuleja, weight_kg, batch_no,
             produced_date, status, created_at)
        VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,'planned',%s)
        """,
        (
            uid,
            unit_qr(uid),
            qr_seq,
            line["id"],
            line.get("client_order_id"),
            line.get("client_name") or "",
            line.get("product_type_id") or "",
            line.get("recipe_id") or "",
            # Linia planu trzyma tuleję w packaging_name (brak kolumny tuleja).
            line.get("tuleja") or line.get("packaging_name") or "",
            float(line.get("kg_per_unit") or 0),
            batch_no,
            plan_date or line.get("produced_date") or "",
            now_iso(),
        ),
    )
    return uid


def generate_units_from_plan_line(plan_line_id: str) -> Dict[str, Any]:
    """Tworzy `qty` rekordów finished_units (status 'planned') dla linii planu.

    Idempotentne per linia: gdy sztuki już są, dopasowuje je do pozycji
    (patrz `sync_units_cx`).
    """
    with transaction() as conn:
        return sync_units_cx(conn, plan_line_id)


# Pola sztuki, które idą za pozycją planu, dopóki sztuka jest 'planned'.
# Zmiana któregokolwiek po wydruku = etykieta do przedruku (przegląd B, I3c).
def _pola_sztuki(line: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "weight_kg": float(line.get("kg_per_unit") or 0),
        "recipe_id": line.get("recipe_id") or "",
        "product_type_id": line.get("product_type_id") or "",
        "client_name": line.get("client_name") or "",
        "tuleja": line.get("tuleja") or line.get("packaging_name") or "",
        "order_id": line.get("client_order_id"),
    }


def sync_units_cx(conn, plan_line_id: str) -> Dict[str, Any]:
    """Sztuki pozycji zgodne z pozycją — w transakcji wołającego.

    Brak sztuk → tworzy `qty`. Sztuki są i wszystkie 'planned' → liczba idzie
    za `qty` (dopisuje / usuwa od końca), partia za alokacją, a waga,
    receptura, rodzaj, klient i tuleja za pozycją. Sztuka, której coś się
    zmieniło po wydruku, traci znacznik wydruku i trafia do `reprint`;
    usunięta po wydruku — do `invalidated` (etykieta do wyrzucenia).
    Sztuki są blokowane FOR UPDATE, a zmiany warunkowane `status='planned'`
    — skan na hali w tej samej chwili nie zostanie skasowany (przegląd B, I4).
    """
    # Serialize concurrent generate requests for this line BEFORE checking
    # existing units. UNIQUE(qr_code) alone cannot prevent two distinct
    # sets of valid QR tokens being created for the same planned quantity.
    line = cx_query_one(
        conn,
        "SELECT * FROM production_plan_lines WHERE id=%s FOR UPDATE",
        (plan_line_id,),
    )
    if not line:
        raise HTTPException(404, "Linia planu nie znaleziona")

    # Data produkcji na etykiecie = DATA PLANU (produkcja zaplanowana, np. na
    # poniedziałek 22.06), a nie dzień drukowania. Plan trzyma plan_date.
    plan = cx_query_one(
        conn,
        "SELECT plan_date FROM production_plans WHERE id=%s",
        (line.get("plan_id"),),
    )
    plan_date = str((plan or {}).get("plan_date") or "")[:10]

    # Sztuki mieszane (resztki kilku partii w jednej sztuce) muszą mieć
    # realny numer PM zanim rozdamy partie na etykiety. Normalnie nadaje
    # go aktywacja planu; tu defensywnie dla starszych planów.
    from app.services.production_plans_service import ensure_pm_assigned
    allocation = ensure_pm_assigned(conn, line)

    existing = cx_query_all(
        conn,
        "SELECT * FROM finished_units WHERE plan_line_id=%s ORDER BY qr_seq FOR UPDATE",
        (plan_line_id,),
    )
    if existing:
        resynced = 0
        reprint: List[str] = []
        invalidated: List[Dict[str, Any]] = []
        added = removed = 0
        if all((u.get("status") == "planned") for u in existing):
            qty_now = int(line.get("qty") or 0)
            if qty_now > 0 and len(existing) > qty_now:
                usun = existing[qty_now:]
                skasowane = cx_query_all(
                    conn,
                    "DELETE FROM finished_units WHERE id = ANY(%s) AND status='planned' RETURNING id",
                    ([u["id"] for u in usun],),
                )
                removed = len(skasowane)
                ids = {r["id"] for r in skasowane}
                invalidated = [
                    {"id": u["id"], "qrSeq": u.get("qr_seq"), "batchNo": u.get("batch_no") or "",
                     "linePosition": line.get("position")}
                    for u in usun if u["id"] in ids and u.get("label_printed_at")
                ]
                existing = existing[:qty_now]
            target = max(qty_now, len(existing))
            seq = batch_sequence(
                target,
                allocation,
                line.get("seasoned_batch_no"),
                line.get("seasoned_batch_nos"),
            )
            nastepny = max([int(u.get("qr_seq") or 0) for u in existing] + [0])
            for i in range(len(existing), target):
                nastepny += 1
                _insert_unit(conn, line, plan_date, nastepny,
                             seq[i] if i < len(seq) else (seq[-1] if seq else ""))
                added += 1
            # Data produkcji = data planu (etykiety drukowane z wyprzedzeniem).
            if plan_date:
                cx_execute(
                    conn,
                    "UPDATE finished_units SET produced_date=%s "
                    "WHERE plan_line_id=%s AND status='planned' "
                    "AND COALESCE(produced_date,'') <> %s",
                    (plan_date, plan_line_id, plan_date),
                )
            pola = _pola_sztuki(line)
            for u in existing:
                idx = int(u.get("qr_seq") or 0) - 1
                want = seq[idx] if 0 <= idx < len(seq) else (seq[-1] if seq else "")
                zmiany = {k: v for k, v in pola.items()
                          if (float(u.get(k) or 0) != v if k == "weight_kg" else (u.get(k) or None) != (v or None))}
                if want and want != (u.get("batch_no") or ""):
                    zmiany["batch_no"] = want
                if not zmiany:
                    continue
                kolumny = ", ".join(f"{k}=%s" for k in zmiany)
                cx_execute(conn, f"UPDATE finished_units SET {kolumny}, label_printed_at=NULL "
                           "WHERE id=%s AND status='planned'", (*zmiany.values(), u["id"]))
                resynced += 1
                if u.get("label_printed_at"):
                    reprint.append(u["id"])
            if resynced:
                logger.info("finished_units.resynced",
                            extra={"plan_line_id": plan_line_id, "resynced_count": resynced})
        return {"planLineId": plan_line_id, "created": 0,
                "existing": len(existing), "resynced": resynced,
                "reprint": reprint, "added": added, "removed": removed, "invalidated": invalidated}

    qty = int(line.get("qty") or 0)
    if qty <= 0:
        raise HTTPException(400, "Linia planu ma qty <= 0")

    # Numer partii per sztuka wg rozbicia z planowania (batch_allocation);
    # sztuki mieszane dostają wspólny numer PM{n}.
    seq = batch_sequence(
        qty,
        allocation,
        line.get("seasoned_batch_no"),
        line.get("seasoned_batch_nos"),
    )
    created = 0
    for i in range(qty):
        _insert_unit(conn, line, plan_date, i + 1,
                     seq[i] if i < len(seq) else (seq[-1] if seq else ""))
        created += 1

    logger.info("finished_units.generated", extra={"plan_line_id": plan_line_id, "created_count": created})
    return {"planLineId": plan_line_id, "created": created, "existing": 0,
            "reprint": [], "added": created, "removed": 0, "invalidated": []}


def units_for_plan(plan_id: str) -> List[Dict[str, Any]]:
    """Sztuki całego planu do druku etykiet z PROTRIMA: pozycja po pozycji,
    w kolejności sztuk (= kolejność palet z planu)."""
    rows = query_all(
        """
        SELECT u.*, l.position AS line_position, l.recipe_name, l.product_type_name,
               l.packaging_name, l.product_type_id AS line_product_type_id, l.recipe_id AS line_recipe_id,
               COALESCE(r.shelf_life_days, 0) AS shelf_life_days,
               COALESCE(NULLIF(o.client_id, ''), (
                   SELECT c.id FROM clients c
                   WHERE c.display_name = l.client_name OR c.name = l.client_name
                   ORDER BY (c.display_name = l.client_name) DESC LIMIT 1), '') AS line_client_id
        FROM finished_units u JOIN production_plan_lines l ON l.id = u.plan_line_id
        LEFT JOIN client_orders o ON o.id = l.client_order_id
        LEFT JOIN recipes r ON r.id = COALESCE(NULLIF(u.recipe_id, ''), l.recipe_id)
        WHERE l.plan_id = %s
        ORDER BY l.position, l.id, u.qr_seq
        """,
        (plan_id,),
    )
    return [
        {
            "id": r["id"], "qrCode": r["qr_code"], "qrSeq": r.get("qr_seq"),
            "planLineId": r["plan_line_id"], "linePosition": r.get("line_position"),
            "batchNo": r.get("batch_no") or "", "recipeName": r.get("recipe_name") or "",
            "productTypeName": r.get("product_type_name") or "",
            "packagingName": r.get("packaging_name") or r.get("tuleja") or "",
            "clientName": r.get("client_name") or "", "weightKg": float(r.get("weight_kg") or 0),
            "producedDate": r.get("produced_date") or "", "status": r["status"],
            "labelPrintedAt": r["label_printed_at"].isoformat() if r.get("label_printed_at") else None,
            # Projektor etykiet: dobór szablonu i termin (data produkcji + dni z receptury).
            "clientId": r.get("line_client_id") or "",
            "productTypeId": r.get("product_type_id") or r.get("line_product_type_id") or "",
            "recipeId": r.get("recipe_id") or r.get("line_recipe_id") or "",
            "shelfLifeDays": int(r.get("shelf_life_days") or 0),
        }
        for r in rows
    ]


def mark_labels_printed(ids: List[str]) -> Dict[str, int]:
    """Biuro wydrukowało etykiety sztuk. Tylko sztuki jeszcze niewyprodukowane."""
    if not ids:
        return {"marked": 0}
    with transaction() as conn:
        rows = cx_query_all(
            conn,
            "UPDATE finished_units SET label_printed_at=now() "
            "WHERE id = ANY(%s) AND status='planned' RETURNING id",
            (list(ids),),
        )
    return {"marked": len(rows)}


def list_units_by_plan_line(plan_line_id: str) -> List[Dict[str, Any]]:
    """Lista sztuk danej linii planu (do druku etykiet)."""
    rows = query_all(
        "SELECT * FROM finished_units WHERE plan_line_id=%s ORDER BY qr_seq",
        (plan_line_id,),
    )
    return [
        {
            "id": r["id"], "qrCode": r["qr_code"], "status": r["status"],
            "clientName": r.get("client_name") or "", "recipeId": r.get("recipe_id") or "",
            "productTypeId": r.get("product_type_id") or "", "tuleja": r.get("tuleja") or "",
            "weightKg": float(r.get("weight_kg") or 0), "batchNo": r.get("batch_no") or "",
            "producedDate": r.get("produced_date") or "",
        }
        for r in rows
    ]


def plan_scan_progress(plan_id: str) -> List[Dict[str, Any]]:
    """Ile sztuk każdej pozycji planu wygenerowano i ile z nich zeskanowano.

    Osobny endpoint, a nie kolumna w `list_plans`: biuro ciągnie WSZYSTKIE plany
    naraz, a ten licznik jest potrzebny wyłącznie hali i tylko dla planu dnia.

    LEFT JOIN, bo pozycja bez wydrukowanych etykiet też musi być na liście
    wyboru w panelu skanowania — z zerem, zamiast zniknąć.
    """
    if not plan_id:
        return []
    rows = query_all(
        """
        SELECT l.id AS plan_line_id,
               count(u.id) AS total,
               count(u.id) FILTER (WHERE u.status <> 'planned') AS scanned
        FROM production_plan_lines l
        LEFT JOIN finished_units u ON u.plan_line_id = l.id
        WHERE l.plan_id = %s
        GROUP BY l.id, l.position
        ORDER BY l.position, l.id
        """,
        (plan_id,),
    )
    return [
        {
            "planLineId": r["plan_line_id"],
            "total": int(r["total"] or 0),
            "scanned": int(r["scanned"] or 0),
        }
        for r in rows
    ]


def _line_label(conn, plan_line_id: str) -> str:
    """„3 (KIRMIZI)" — pozycja tak, jak operator widzi ją na liście planu.

    Numer liczymy `row_number()` po (position, id), czyli tym samym porządkiem,
    którym plan jedzie na ekran. Kolumna `position` bywa 0-based i sama w sobie
    kazałaby operatorowi szukać pozycji o numer niżej.
    """
    if not plan_line_id:
        return ""
    row = cx_query_one(
        conn,
        """
        SELECT lp, recipe_name FROM (
            SELECT id, recipe_name, plan_id,
                   row_number() OVER (PARTITION BY plan_id ORDER BY position, id) AS lp
            FROM production_plan_lines
            WHERE plan_id = (SELECT plan_id FROM production_plan_lines WHERE id=%s)
        ) t WHERE t.id = %s
        """,
        (plan_line_id, plan_line_id),
    )
    if not row:
        return ""
    nazwa = (row.get("recipe_name") or "").strip()
    return f"{int(row['lp'])} ({nazwa})" if nazwa else str(int(row["lp"]))


def _guard_expected_plan(conn, unit: Dict[str, Any], expected_plan_id: str) -> Dict[str, Any]:
    """Sztuka skanowana z głównego ekranu HMI musi należeć do planu, który
    hala widziała w chwili skanu, a ten plan musi być nadal otwarty.

    Wołane PRZED jakąkolwiek zmianą sztuki i magazynu. Kolejność blokad jak
    w `book_scanned_unit`: najpierw sztuka (już zablokowana przez wołającego),
    potem plan `FOR UPDATE` — dzięki temu biuro nie zamknie planu między
    sprawdzeniem a zaksięgowaniem. Zwraca wiersz pozycji.
    """
    plan_line_id = unit.get("plan_line_id") or ""
    if not plan_line_id:
        raise HTTPException(409, "Ta sztuka nie należy do żadnej pozycji planu")
    line = cx_query_one(
        conn, "SELECT id, plan_id FROM production_plan_lines WHERE id=%s", (plan_line_id,)
    )
    if not line:
        raise HTTPException(409, "Pozycji tej sztuki nie ma już w planie")
    if (line.get("plan_id") or "") != expected_plan_id:
        obcy = cx_query_one(
            conn, "SELECT plan_no, plan_date FROM production_plans WHERE id=%s",
            (line.get("plan_id"),),
        ) or {}
        opis = " ".join(str(x) for x in (obcy.get("plan_no"), obcy.get("plan_date")) if x)
        raise HTTPException(
            409,
            f"Ta sztuka jest z innego planu ({opis}) — odłóż ją" if opis
            else "Ta sztuka jest z innego planu — odłóż ją",
        )
    plan = cx_query_one(
        conn,
        "SELECT id, status, tablet_finished_at, office_confirmed_at "
        "FROM production_plans WHERE id=%s FOR UPDATE",
        (expected_plan_id,),
    )
    if not plan:
        raise HTTPException(409, "Planu tej sztuki nie ma już w systemie")
    if plan.get("office_confirmed_at") or plan.get("status") not in ("active", "draft"):
        raise HTTPException(409, "Plan jest już zamknięty — skan nie wszedł")
    if plan.get("tablet_finished_at"):
        raise HTTPException(409, "Dzień wysłany do biura — skan nie wszedł")
    # Pozycja ponownie, już pod blokadą planu: biuro mogło ją zdjąć w międzyczasie.
    line = cx_query_one(
        conn,
        "SELECT id, plan_id, recipe_name, product_type_name "
        "FROM production_plan_lines WHERE id=%s AND plan_id=%s",
        (plan_line_id, expected_plan_id),
    )
    if not line:
        raise HTTPException(409, "Pozycji tej sztuki nie ma już w planie")
    return line


def scan_produced(
    code: str, trolley_id: str | None = None, plan_line_id: str | None = None,
    expected_plan_id: str | None = None,
) -> Dict[str, Any]:
    """Skan produkcyjny: planned → produced (+ wózek). Dubel → 409.

    `plan_line_id` — pozycja WYBRANA na HMI. Operator skanuje jedną pozycję
    naraz („poz. 1: 20×40 kg"), więc sztuka z innej pozycji musi się odbić
    z nazwą tej właściwej, zamiast po cichu zaliczyć się gdzie indziej.
    Skanowanie mobilne pozycji nie zna i podaje `None` — działa jak dotąd.

    `expected_plan_id` — skan z GŁÓWNEGO ekranu HMI (03.10.2026): pozycji nie
    wybiera nikt, etykieta sama ją wskazuje, ale sztuka musi być z planu
    widocznego na hali, a plan otwarty (`_guard_expected_plan`). Odpowiedź
    niesie autorytatywne `planId`/`planLineId` i nazwę produktu.
    """
    unit_id = parse_unit_qr(code)
    if not unit_id:
        raise HTTPException(400, "Nieprawidłowy kod QR sztuki")

    with transaction() as conn:
        unit = cx_query_one(
            conn, "SELECT * FROM finished_units WHERE id=%s FOR UPDATE", (unit_id,)
        )
        if not unit:
            raise HTTPException(404, "Sztuka nie znaleziona")
        line = _guard_expected_plan(conn, unit, expected_plan_id) if expected_plan_id else None
        # Sprawdzamy pozycję PRZED zmianą statusu — odbita sztuka ma zostać
        # nietknięta, żeby dało się ją zeskanować na właściwej pozycji.
        if plan_line_id and (unit.get("plan_line_id") or "") != plan_line_id:
            gdzie = _line_label(conn, unit.get("plan_line_id") or "")
            raise HTTPException(
                409,
                f"Ta sztuka jest z pozycji {gdzie}" if gdzie
                else "Ta sztuka jest z innej pozycji planu",
            )
        # Plan z blokadą palet: sztuka tylko z partii, której paleta
        # wyjechała na halę (plan produkcji, 26.11.2026). Przed zmianą
        # statusu — odbita sztuka zostaje do ponownego skanu.
        if unit.get("status") == "planned" and unit.get("plan_line_id"):
            bramka = cx_query_one(
                conn,
                "SELECT l.plan_id, p.pallet_gate FROM production_plan_lines l "
                "JOIN production_plans p ON p.id = l.plan_id WHERE l.id=%s",
                (unit["plan_line_id"],),
            ) or {}
            if bramka.get("pallet_gate"):
                from app.services.seasoned_pallets_service import assert_unit_batch_on_hall
                assert_unit_batch_on_hall(conn, unit, bramka["plan_id"])
        try:
            new_status = next_produced_status(unit["status"])
        except ValueError as exc:
            raise HTTPException(409, str(exc))

        cx_execute(
            conn,
            """
            UPDATE finished_units
            SET status=%s, produced_at=now(), trolley_id=%s
            WHERE id=%s
            """,
            (new_status, trolley_id, unit_id),
        )

        # Sztuka wchodzi NA MAGAZYN wyrobu gotowego od razu — hala nie czeka
        # z pakowaniem do wieczornego potwierdzenia biura. `finish_day`
        # dopisze wyłącznie to, czego nikt nie zeskanował.
        from app.services.unit_stock_service import book_scanned_unit

        goods_id = book_scanned_unit(conn, unit)
        # Mięso przyprawione schodzi od razu — z partii z etykiety (20.12.2026).
        from app.services.przyprawione_skan_service import zdejmij_za_sztuke
        zdejmij_za_sztuke(conn, unit)

        counts = cx_query_one(
            conn,
            """
            SELECT count(*) FILTER (WHERE status <> 'planned') AS done,
                   count(*) AS total
            FROM finished_units WHERE plan_line_id=%s
            """,
            (unit.get("plan_line_id"),),
        )
        if line is None and unit.get("plan_line_id"):
            line = cx_query_one(
                conn,
                "SELECT id, plan_id, recipe_name, product_type_name "
                "FROM production_plan_lines WHERE id=%s",
                (unit.get("plan_line_id"),),
            )
        line = line or {}
        return {
            "ok": True,
            "unitId": unit_id,
            "status": new_status,
            "goodsId": goods_id,
            "planId": line.get("plan_id") or "",
            "planLineId": unit.get("plan_line_id") or "",
            "recipeName": line.get("recipe_name") or "",
            "productTypeName": line.get("product_type_name") or "",
            "onStock": bool(goods_id),
            "clientName": unit.get("client_name") or "",
            "batchNo": unit.get("batch_no") or "",
            "weightKg": float(unit.get("weight_kg") or 0),
            "done": int((counts or {}).get("done") or 0),
            "total": int((counts or {}).get("total") or 0),
        }


def lookup_unit(code: str) -> Dict[str, Any]:
    """Pełna karta sztuki po QR (identyfikacja w dowolnym momencie)."""
    unit_id = parse_unit_qr(code)
    if not unit_id:
        raise HTTPException(400, "Nieprawidłowy kod QR sztuki")
    unit = query_one("SELECT * FROM finished_units WHERE id=%s", (unit_id,))
    if not unit:
        raise HTTPException(404, "Sztuka nie znaleziona")
    recipe = query_one("SELECT name FROM recipes WHERE id=%s", (unit.get("recipe_id"),)) or {}
    ptype = query_one("SELECT name FROM product_types WHERE id=%s", (unit.get("product_type_id"),)) or {}
    # Numer kartonu — globalny, sformatowany; do lokalizacji „Karton 000042".
    # Źródło: paleta zamówienia (pallet_id) ALBO karton magazynowy (carton_id).
    carton_no = ""
    if unit.get("pallet_id"):
        pal = query_one(
            "SELECT carton_no FROM order_pallets WHERE id=%s", (unit.get("pallet_id"),)
        )
        if pal and pal.get("carton_no") is not None:
            carton_no = format_carton_no(pal["carton_no"])
    if not carton_no and unit.get("carton_id"):
        sc = query_one(
            "SELECT carton_no FROM stock_cartons WHERE id=%s", (unit.get("carton_id"),)
        )
        if sc and sc.get("carton_no") is not None:
            carton_no = format_carton_no(sc["carton_no"])
    return {
        "id": unit["id"],
        "qrCode": unit["qr_code"],
        "status": unit["status"],
        "clientName": unit.get("client_name") or "",
        "productTypeId": unit.get("product_type_id") or "",
        "productTypeName": ptype.get("name") or "",
        "recipeId": unit.get("recipe_id") or "",
        "recipeName": recipe.get("name") or "",
        "tuleja": unit.get("tuleja") or "",
        "weightKg": float(unit.get("weight_kg") or 0),
        "batchNo": unit.get("batch_no") or "",
        "trolleyId": unit.get("trolley_id"),
        "cartonId": unit.get("carton_id"),
        "cartonNo": carton_no,
        "producedAt": str(unit.get("produced_at") or ""),
    }


def location_summary_by_batch(batch_no: str) -> Dict[str, Any]:
    """Rozkład sztuk partii po statusach + numery kartonów spakowanych.

    Dla biura: „gdzie jest kebab" bez chodzenia do hali. Zwraca liczniki
    planned/produced/packed/shipped oraz listę numerów kartonów (sformatowanych)
    dla sztuk spakowanych tej partii.
    """
    rows = query_all(
        """
        SELECT fu.status, op.carton_no
        FROM finished_units fu
        LEFT JOIN order_pallets op ON op.id = fu.pallet_id
        WHERE fu.batch_no = %s
        """,
        (batch_no,),
    )
    summary: Dict[str, Any] = {
        "planned": 0, "produced": 0, "packed": 0, "shipped": 0, "cartons": [],
    }
    cartons: List[str] = []
    for r in rows:
        st = r.get("status") or ""
        if st in summary:
            summary[st] += 1
        if r.get("carton_no") is not None:
            c = format_carton_no(r["carton_no"])
            if c not in cartons:
                cartons.append(c)
    summary["cartons"] = sorted(cartons)
    return summary
