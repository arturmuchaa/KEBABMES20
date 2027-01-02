from typing import Any, Dict, List, Tuple

from fastapi import HTTPException

from app.db import (
    cx_execute,
    execute,
    cx_execute_returning,
    cx_query_all,
    cx_query_one,
    execute_returning,
    query_all,
    query_one,
    transaction,
)
from app.logging_config import get_logger
from app.models.orders import ClientOrderCreate, OrderLineCreate
from app.services import towary_service
from app.services.finished_goods_service import przepnij_do_pilniejszego_cx
from app.services.order_fulfillment import attach_fulfillment
from app.utils.ids import cuid, now_iso, slugify_for_number
from app.utils.product_key import Klucz, kandydaci, klucz_wyrobu
from datetime import datetime

logger = get_logger(__name__)


def _order_period(order_date_raw: str | None) -> str:
    if order_date_raw:
        try:
            return datetime.fromisoformat(order_date_raw).strftime("%m/%y")
        except ValueError:
            pass
    return datetime.now().strftime("%m/%y")


def _next_client_order_no(
    conn, client_display_name: str, order_date_raw: str | None
) -> str:
    # Format numeru: {nazwa_wyświetlana_klienta}/Z/{kolejny_w_msc}/MM/RR
    # (np. ZAGROS/Z/1/05/26). Sekwencja jest liczona PER KLIENT i miesiąc.
    period = _order_period(order_date_raw)
    month_part, year_part = period.split("/")
    client_slug = slugify_for_number(client_display_name)
    seq_key = f"client_order_seq:{client_slug}:{period}"

    # Lock one row per client+month so parallel creates cannot allocate the same number.
    cx_execute(
        conn,
        """
        INSERT INTO sequences (key, value)
        VALUES (%s, 0)
        ON CONFLICT (key) DO NOTHING
        """,
        (seq_key,),
    )
    cx_query_one(
        conn,
        """
        SELECT value
        FROM sequences
        WHERE key = %s
        FOR UPDATE
        """,
        (seq_key,),
    )

    # Numer bierzemy spośród WOLNYCH — zamówienie założone pomyłkowo
    # i skasowane oddaje numer. Ale numer, pod którym stoi choćby jedna
    # sztuka wyrobu, jest SPALONY: po usunięciu zamówienia wracał do puli
    # i dawna, dawno wysłana produkcja przyklejała się do nowego
    # zamówienia — POLAT/Z/1/08/26 z 14.08 pokazał 26.08 pokrycie 100 %
    # przy pustym magazynie (biuro, 27.08.2026).
    rows = cx_query_all(
        conn,
        """
        SELECT DISTINCT seq FROM (
            SELECT split_part(order_no, '/', 1) AS klient,
                   split_part(order_no, '/', 2) AS typ,
                   split_part(order_no, '/', 3) AS seq,
                   split_part(order_no, '/', 4) AS msc,
                   split_part(order_no, '/', 5) AS rok
            FROM client_orders
            UNION ALL
            SELECT split_part(client_order_no, '/', 1),
                   split_part(client_order_no, '/', 2),
                   split_part(client_order_no, '/', 3),
                   split_part(client_order_no, '/', 4),
                   split_part(client_order_no, '/', 5)
            FROM finished_goods
            WHERE COALESCE(client_order_no, '') <> ''
        ) n
        WHERE klient = %s AND typ = 'Z' AND msc = %s AND rok = %s
          AND seq ~ '^[0-9]+$'
        """,
        (client_slug, month_part, year_part),
    )
    used = {int(row["seq"]) for row in rows}
    seq = 1
    while seq in used:
        seq += 1

    cx_execute(
        conn,
        "UPDATE sequences SET value = GREATEST(value, %s) WHERE key = %s",
        (seq, seq_key),
    )
    return f"{client_slug}/Z/{seq}/{period}"


def _resolve_line_names(conn, line: OrderLineCreate) -> Tuple[str, str, str]:
    recipe_name = line.recipe_name
    product_type_name = line.product_type_name
    if not recipe_name and line.recipe_id:
        r = cx_query_one(
            conn,
            "SELECT name, product_type_name FROM recipes WHERE id=%s",
            (line.recipe_id,),
        )
        if r:
            recipe_name = r["name"] or ""
            if not product_type_name:
                product_type_name = r.get("product_type_name") or ""
    if not product_type_name and line.product_type_id:
        pt = cx_query_one(
            conn, "SELECT name FROM product_types WHERE id=%s", (line.product_type_id,)
        )
        if pt:
            product_type_name = pt["name"] or ""
    packaging_name = line.packaging_name
    if not packaging_name and line.packaging_id:
        pkg = cx_query_one(
            conn, "SELECT name FROM packaging WHERE id=%s", (line.packaging_id,)
        )
        if pkg:
            packaging_name = pkg["name"] or ""
    return recipe_name or "", product_type_name or "", packaging_name or ""


_klucz = klucz_wyrobu
_kandydaci = kandydaci


def _bierz(polka: Dict[Klucz, int], klucz: Klucz, ile: int) -> int:
    """Zdejmij do `ile` sztuk z półki (rodzaj musi pasować). Zwraca wzięte."""
    wziete = 0
    for k in _kandydaci(polka, klucz):
        if ile <= 0:
            break
        bierz = min(ile, polka.get(k, 0))
        if bierz <= 0:
            continue
        polka[k] -= bierz
        wziete += bierz
        ile -= bierz
    return wziete


def rozdziel_pokrycie(
    zamowienia: List[Dict[str, Any]],
    zapas: List[Dict[str, Any]],
    wydania: List[Dict[str, Any]],
) -> Dict[str, Dict[str, Dict[str, int]]]:
    """Ile z każdej POZYCJI zamówienia leży na magazynie, a ile już wydano.

    * `zamowienia` — od najstarszego:
      `{"id", "order_no", "client_id", "bierze_z_puli", "zrealizowane",
        "lines": [{"id", "key", "qty"}]}`
    * `zapas` — wyrób FIZYCZNIE leżący na magazynie (tylko `qty_available`):
      `{"order_no": stempel albo "", "client_id", "key", "qty"}`
    * `wydania` — pozycje WZ (nieanulowanych): `{"order_id": "" albo id,
      "client_id": nabywca, "key", "qty"}`

    Zwraca `{order_id: {line_id: {"stan": szt, "wydane": szt}}}`.

    Reguła nadrzędna (właściciel, 27.08.2026): **magazyn wyrobu gotowego to
    świętość**. Zamówienie pokrywa tylko to, co leży na magazynie, plus to,
    co wyjechało DO TEGO KLIENTA. Towar sprzedany komuś innemu po prostu
    znika ze stanu — na zamówieniu nie zostawia żadnego śladu, bo klient
    nadal go potrzebuje. Każda sztuka liczy się dokładnie raz: najpierw
    zamówieniu, na które jest ostemplowana, potem swojemu klientowi, na
    końcu (towar niczyj) po kolei od najstarszego zamówienia.
    """
    wynik: Dict[str, Dict[str, Dict[str, int]]] = {
        z["id"]: {l["id"]: {"stan": 0, "wydane": 0} for l in z["lines"]}
        for z in zamowienia
    }

    # ── Wydania ──────────────────────────────────────────────────────────
    wyd_zam: Dict[str, Dict[Klucz, int]] = {}
    wyd_klient: Dict[str, List[Dict[str, Any]]] = {}
    for w in wydania:
        ile = int(w.get("qty") or 0)
        if ile <= 0:
            continue
        oid = (w.get("order_id") or "").strip()
        if oid:
            polka = wyd_zam.setdefault(oid, {})
            polka[w["key"]] = polka.get(w["key"], 0) + ile
            continue
        cid = (w.get("client_id") or "").strip()
        if not cid:                       # nabywca spoza kartoteki — nie wiemy czyje
            continue
        wyd_klient.setdefault(cid, []).append(
            {"key": w["key"], "qty": ile, "kiedy": str(w.get("kiedy") or "")})
    for lista in wyd_klient.values():
        lista.sort(key=lambda p: p["kiedy"])

    for zam in zamowienia:                # WZ wystawiony Z zamówienia
        polka = wyd_zam.get(zam["id"])
        if not polka:
            continue
        for linia in zam["lines"]:
            wynik[zam["id"]][linia["id"]]["wydane"] += _bierz(
                polka, linia["key"], int(linia.get("qty") or 0))

    # Zamówienie ZREALIZOWANE jest zamknięte — jego liczby już się nie ruszają.
    #
    # Zamykamy je dopiero wtedy, gdy KAŻDA pozycja jest w całości wydana
    # (`zamknij_wyslane_zamowienia`), więc pokrycie znamy bez żadnej migawki:
    # wydane = zamówione. Wcześniej liczyło się dalej ze wspólnej puli klienta
    # i każdy nowy ręczny WZ przepisywał liczby na dokumencie, który dawno
    # wyjechał — u klienta z kilkoma spółkami (YALCIN) wysyłka do jednej
    # zabierała kilogramy zamówieniu drugiej (zgłoszenie 28.08.2026).
    for zam in zamowienia:
        if not zam.get("zrealizowane"):
            continue
        for linia in zam["lines"]:
            wynik[zam["id"]][linia["id"]]["wydane"] = int(linia.get("qty") or 0)

    # WZ ręczny — po nabywcy, od najstarszego zamówienia. Liczy się tylko
    # dokument wystawiony PO założeniu zamówienia: lipcowa dostawa do YBM
    # doklejała się do zamówienia z 27.08 i pokazywała „wydane" na pozycjach,
    # których nikt nie wydał (biuro, 27.08.2026).
    for zam in zamowienia:
        # Zamknięte zamówienie do wspólnej puli już nie sięga — inaczej
        # trzymałoby sztuki, których potrzebuje zamówienie wciąż otwarte.
        if not zam.get("bierze_z_puli", True):
            continue
        lista = wyd_klient.get((zam.get("client_id") or "").strip())
        if not lista:
            continue
        od = str(zam.get("kiedy") or "")
        for linia in zam["lines"]:
            stan = wynik[zam["id"]][linia["id"]]
            brak = max(0, int(linia.get("qty") or 0) - stan["wydane"])
            if brak <= 0:
                continue
            for poz in lista:
                if brak <= 0:
                    break
                if poz["qty"] <= 0 or poz["kiedy"] < od:
                    continue
                if not _kandydaci({poz["key"]: poz["qty"]}, linia["key"]):
                    continue
                bierz = min(brak, poz["qty"])
                poz["qty"] -= bierz
                stan["wydane"] += bierz
                brak -= bierz

    # ── Zapas na magazynie ───────────────────────────────────────────────
    stemple: Dict[str, Dict[Klucz, int]] = {}
    wlasne: Dict[str, Dict[Klucz, int]] = {}
    niczyje: Dict[Klucz, int] = {}
    for row in zapas:
        ile = int(row.get("qty") or 0)
        if ile <= 0:
            continue
        stempel = (row.get("order_no") or "").strip()
        cid = (row.get("client_id") or "").strip()
        if stempel:
            polka = stemple.setdefault(stempel, {})
        elif cid:
            polka = wlasne.setdefault(cid, {})
        else:
            polka = niczyje
        polka[row["key"]] = polka.get(row["key"], 0) + ile

    def brakuje(zam: Dict[str, Any], linia: Dict[str, Any]) -> int:
        stan = wynik[zam["id"]][linia["id"]]
        return max(0, int(linia.get("qty") or 0) - stan["wydane"] - stan["stan"])

    # 1. Najpierw to, co ostemplowane TYM zamówieniem.
    zywe = [z for z in zamowienia if z.get("bierze_z_puli", True)]
    for zam in zywe:
        polka = stemple.get(zam.get("order_no") or "")
        if not polka:
            continue
        for linia in zam["lines"]:
            wynik[zam["id"]][linia["id"]]["stan"] += _bierz(
                polka, linia["key"], brakuje(zam, linia))

    # 2. Reszta stempla wraca do zapasu klienta — sztuki zrobione ponad jedno
    #    zamówienie leżą na magazynie i mogą pokryć następne. Na zamówieniu
    #    NIE pokazujemy ich jako nadwyżki: pokrycie kończy się na zamówionej
    #    ilości, inaczej pozycja pokazuje 120 ze 80.
    wg_numeru = {z.get("order_no"): z for z in zamowienia}
    for numer, polka in stemple.items():
        cel_zam = wg_numeru.get(numer) or {}
        cid = (cel_zam.get("client_id") or "").strip()
        cel = wlasne.setdefault(cid, {}) if cid else niczyje
        for klucz, ile in polka.items():
            if ile > 0:
                cel[klucz] = cel.get(klucz, 0) + ile
        polka.clear()

    # 3. Zapas klienta, a na końcu towar niczyj („na magazyn") — po kolei od
    #    najstarszego zamówienia, każda sztuka RAZ.
    for zam in zywe:
        cid = (zam.get("client_id") or "").strip()
        polki = [p for p in (wlasne.get(cid) if cid else None, niczyje) if p is not None]
        for linia in zam["lines"]:
            for polka in polki:
                brak = brakuje(zam, linia)
                if brak <= 0:
                    break
                wynik[zam["id"]][linia["id"]]["stan"] += _bierz(polka, linia["key"], brak)

    return wynik


def _pokrycie_zamowien() -> Dict[str, Dict[str, Dict[str, int]]]:
    """Liczy pokrycie WSZYSTKICH zamówień naraz — inaczej ten sam zapas
    pokazuje się przy każdym z osobna.

    Klienta sprowadzamy do PULI: spółki w jednej grupie odbiorców dzielą zapas,
    bo dla hali to jeden kontrahent (YALCIN to dwie spółki, odbiorca wrocławski
    ma pięć oddziałów). Spółka bez grupy jest własną pulą, więc dla reszty
    kartoteki nic się nie zmienia."""
    from app.services.client_groups_service import pule_klientow
    pule = pule_klientow()
    pula = lambda cid: pule.get((cid or "").strip(), (cid or "").strip())  # noqa: E731
    orders = query_all(
        """
        SELECT id, order_no, client_id, status, created_at
        FROM client_orders
        ORDER BY do_przodu, order_date, created_at, order_no
        """
    )
    if not orders:
        return {}
    # Stempel liczy się tylko dla ŻYWEGO zamówienia. Po skasowaniu (albo
    # zamknięciu) zamówienia sztuki wracają do zapasu klienta, zamiast
    # zniknąć z każdego widoku.
    zywe_numery = {
        o["order_no"] for o in orders
        if (o["status"] or "") not in ("done", "cancelled")
    }
    linie = query_all(
        "SELECT id, order_id, recipe_id, kg_per_unit, product_type_id, packaging_id, qty "
        "FROM client_order_lines ORDER BY order_id, position"
    )
    wg_zam: Dict[str, List[Dict[str, Any]]] = {}
    for l in linie:
        wg_zam.setdefault(l["order_id"], []).append({
            "id": l["id"],
            "key": _klucz(l["recipe_id"], l["kg_per_unit"], l["product_type_id"], l["packaging_id"]),
            "qty": int(l["qty"] or 0),
        })

    # Zapas: tylko sztuki, które FIZYCZNIE leżą (qty_available). Klienta
    # bierzemy z client_id, a dla starszych wpisów rozpoznajemy go po nazwie:
    # w wyrobie stoi nazwa z KRS („POLAT D.O.O."), w zamówieniu handlowa
    # („POLAT").
    zapas = [
        {
            "order_no": r["client_order_no"] if r["client_order_no"] in zywe_numery else "",
            "client_id": pula(r["client_id"] or ""),
            "key": _klucz(r["recipe_id"], r["kg_per_unit"], r["product_type_id"], r["packaging_id"]),
            "qty": int(r["qty"] or 0),
        }
        for r in query_all(
            """
            SELECT COALESCE(fg.client_order_no, '') AS client_order_no,
                   COALESCE(NULLIF(fg.client_id, ''), (
                       SELECT c.id FROM clients c
                       WHERE c.name = fg.client_name OR c.display_name = fg.client_name
                       ORDER BY (c.name = fg.client_name) DESC
                       LIMIT 1
                   ), '') AS client_id,
                   fg.recipe_id, fg.kg_per_unit, fg.product_type_id, fg.packaging_id,
                   SUM(fg.qty_available) AS qty
            FROM finished_goods fg
            WHERE COALESCE(fg.qty_available, 0) > 0
            GROUP BY 1, 2, fg.recipe_id, fg.kg_per_unit, fg.product_type_id, fg.packaging_id
            """
        )
    ]

    # Wydania: pozycje wyrobu z WZ (nieanulowanych). Nabywcę rozpoznajemy
    # w kartotece — WZ na kogoś spoza niej (np. zakup pracownika) nie jest
    # wydaniem na żadne zamówienie.
    wydania = [
        {
            "order_id": r["order_id"] or "",
            "client_id": pula(r["client_id"] or ""),
            "key": _klucz(r["recipe_id"], r["kg_per_unit"], r["product_type_id"], r["packaging_id"]),
            "qty": int(float(r["qty"] or 0)),
            "kiedy": str(r["kiedy"] or ""),
        }
        for r in query_all(
            """
            SELECT CASE WHEN w.source_type = 'order' THEN COALESCE(w.source_id, '')
                        ELSE '' END AS order_id,
                   COALESCE((
                       SELECT c.id FROM clients c
                       WHERE c.name = w.buyer_name OR c.display_name = w.buyer_name
                       ORDER BY (c.name = w.buyer_name) DESC
                       LIMIT 1
                   ), '') AS client_id,
                   COALESCE(fg.recipe_id, li->>'recipe_id', '') AS recipe_id,
                   COALESCE(fg.kg_per_unit, (li->>'kg_per_unit')::numeric, 0) AS kg_per_unit,
                   COALESCE(fg.product_type_id, li->>'product_type_id', '') AS product_type_id,
                   COALESCE(fg.packaging_id, li->>'packaging_id', '') AS packaging_id,
                   w.created_at AS kiedy,
                   SUM(COALESCE((li->>'qty')::numeric, 0)) AS qty
            FROM wz_documents w
            CROSS JOIN LATERAL jsonb_array_elements(COALESCE(w.lines, '[]'::jsonb)) li
            LEFT JOIN finished_goods fg ON fg.id = li->>'stock_id'
            WHERE COALESCE(w.status, '') <> 'anulowany'
              AND (COALESCE(li->>'stock_type', '') = 'fg'
                   OR (w.source_type = 'order' AND COALESCE(li->>'recipe_id', '') <> ''))
            GROUP BY 1, 2, 3, 4, 5, 6, 7
            """
        )
    ]

    return rozdziel_pokrycie(
        [
            {
                "id": o["id"],
                "order_no": o["order_no"],
                "client_id": pula(o["client_id"] or ""),
                "bierze_z_puli": (o["status"] or "") not in ("done", "cancelled"),
                "zrealizowane": (o["status"] or "") == "done",
                "kiedy": str(o["created_at"] or ""),
                "lines": wg_zam.get(o["id"], []),
            }
            for o in orders
        ],
        zapas,
        wydania,
    )


def numery_zamowien_klienta(nazwa_nabywcy: str) -> List[str]:
    """Otwarte zamówienia nabywcy — po nazwie z kartoteki (pełnej albo
    handlowej). Ręczny WZ zdejmuje czasem sztuki NICZYJE, więc stempel na
    wierszu wyrobu nie wystarcza, żeby wiedzieć, czyje zamówienie sprawdzić.
    """
    nazwa = (nazwa_nabywcy or "").strip()
    if not nazwa:
        return []
    return [
        r["order_no"]
        for r in query_all(
            """
            SELECT o.order_no
            FROM client_orders o
            LEFT JOIN clients c ON c.id = o.client_id
            WHERE o.status NOT IN ('done', 'cancelled')
              AND (c.name = %s OR c.display_name = %s OR o.client_name = %s)
            ORDER BY o.order_date, o.created_at, o.order_no
            """,
            (nazwa, nazwa, nazwa),
        )
    ]


def zamknij_wyslane_zamowienia(numery: List[str]) -> List[str]:
    """Zamówienie, z którego WSZYSTKO wyjechało, samo przechodzi na „zrealizowane".

    Wołane po wystawieniu WZ. Towar leżący jeszcze u nas zamówienia nie zamyka
    — magazynier ma je nadal na liście do kompletowania.
    """
    numery = [n for n in {(n or "").strip() for n in numery} if n]
    if not numery:
        return []
    orders = query_all(
        "SELECT id, order_no, rodzaj FROM client_orders "
        "WHERE order_no = ANY(%s) AND status NOT IN ('done', 'cancelled')",
        (numery,),
    )
    if not orders:
        return []
    pokrycie = _pokrycie_zamowien()
    zamkniete: List[str] = []
    for o in orders:
        lines = query_all(
            "SELECT id, qty FROM client_order_lines WHERE order_id = %s", (o["id"],)
        )
        moje = pokrycie.get(o["id"], {})
        if not lines or sum(int(l["qty"] or 0) for l in lines) <= 0:
            continue
        if all(int((moje.get(l["id"]) or {}).get("wydane") or 0) >= int(l["qty"] or 0)
               for l in lines):
            from app.services.dispatch_completeness import dispatch_contents_cx
            with transaction() as conn:
                # Wyjazd sztuk nie ma palet: powstał z tego, co pojechało, więc pokrycie z WM wystarcza.
                if o["rodzaj"] != "sztuki" and not dispatch_contents_cx(conn, o["id"], shipped_only=True)[1]["complete"]:
                    continue
                cx_execute(conn, "UPDATE client_orders SET status='done' WHERE id=%s", (o["id"],))
            zamkniete.append(o["order_no"])
            logger.info("order.shipped.closed", extra={"order_id": o["id"]})
    return zamkniete


def _hydrate_order(
    order: Dict[str, Any],
    pokrycie: Dict[str, Dict[str, Dict[str, int]]] | None = None,
    loaded_lines: List[Dict[str, Any]] | None = None,
    towary: List[Dict[str, Any]] | None = None,
) -> Dict[str, Any]:
    lines = loaded_lines if loaded_lines is not None else query_all(
        "SELECT * FROM client_order_lines WHERE order_id = %s ORDER BY position",
        (order["id"],)
    )
    for line in ([] if loaded_lines is not None else lines):
        if not line.get("recipe_name") and line.get("recipe_id"):
            r = query_one(
                "SELECT name, product_type_name FROM recipes WHERE id=%s",
                (line["recipe_id"],),
            )
            if r:
                line["recipe_name"] = r["name"] or ""
                if not line.get("product_type_name"):
                    line["product_type_name"] = r.get("product_type_name") or ""
        if not line.get("product_type_name") and line.get("product_type_id"):
            pt = query_one(
                "SELECT name FROM product_types WHERE id=%s",
                (line["product_type_id"],),
            )
            if pt:
                line["product_type_name"] = pt["name"] or ""
        if not line.get("packaging_name") and line.get("packaging_id"):
            pkg = query_one(
                "SELECT name FROM packaging WHERE id=%s", (line["packaging_id"],)
            )
            if pkg:
                line["packaging_name"] = pkg["name"] or ""

    if pokrycie is None:
        pokrycie = _pokrycie_zamowien()
    moje = pokrycie.get(order["id"], {})
    for line in lines:
        stan = moje.get(line["id"]) or {}
        # qty_stock — leży na magazynie, qty_delivered — pojechało do klienta.
        # qty_done (suma) zostaje dla widoków, które pytają „ile z tego już
        # jest": pasek postępu, pulpit, import z zamówień.
        line["qty_stock"] = int(stan.get("stan") or 0)
        line["qty_delivered"] = int(stan.get("wydane") or 0)
        line["qty_done"] = line["qty_stock"] + line["qty_delivered"]

    order["lines"] = lines
    order["towary"] = towary if towary is not None else towary_service.dla_zamowien([order["id"]]).get(order["id"], [])
    return attach_fulfillment(order)


def list_orders(status: str | None) -> List[Dict]:
    sql = "SELECT * FROM client_orders"
    params: list = []
    if status:
        sql += " WHERE status = %s"
        params.append(status)
    sql += " ORDER BY created_at DESC"
    orders = query_all(sql, params or None)
    if not orders:
        return []
    pokrycie = _pokrycie_zamowien()
    # One batch instead of a query per order (and per missing catalog name).
    # Keep historical names, exactly as in the single-order hydration path.
    lines = query_all(
        """SELECT l.*,
                  COALESCE(NULLIF(l.recipe_name, ''), r.name, '') AS recipe_name,
                  COALESCE(NULLIF(l.product_type_name, ''),
                           CASE WHEN COALESCE(l.recipe_name, '') = ''
                                THEN NULLIF(r.product_type_name, '') END,
                           pt.name, '') AS product_type_name,
                  COALESCE(NULLIF(l.packaging_name, ''), p.name, '') AS packaging_name
           FROM client_order_lines l
           LEFT JOIN recipes r ON r.id = l.recipe_id
           LEFT JOIN product_types pt ON pt.id = l.product_type_id
           LEFT JOIN packaging p ON p.id = l.packaging_id
           WHERE l.order_id = ANY(%s)
           ORDER BY l.order_id, l.position""",
        ([order["id"] for order in orders],),
    )
    by_order: Dict[str, List[Dict[str, Any]]] = {}
    for line in lines:
        by_order.setdefault(line["order_id"], []).append(line)
    towary = towary_service.dla_zamowien([order["id"] for order in orders])
    return [_hydrate_order(order, pokrycie, by_order.get(order["id"], []), towary.get(order["id"], [])) for order in orders]


def get_order(order_id: str) -> Dict[str, Any]:
    order = query_one("SELECT * FROM client_orders WHERE id = %s", (order_id,))
    if not order:
        raise HTTPException(404, "Zamówienie nie znalezione")
    return _hydrate_order(order)


PRIORYTETY = (0, 1, 2)   # Normalny, Wysoki, Najwyższy


def ustaw_priorytet(order_id: str, priorytet: int) -> Dict[str, Any]:
    """Priorytet dla planowania — osobno od edycji zamówienia."""
    if priorytet not in PRIORYTETY:
        raise HTTPException(400, "Priorytet: 0 (Normalny), 1 (Wysoki) albo 2 (Najwyższy)")
    r = execute_returning("UPDATE client_orders SET priorytet=%s WHERE id=%s RETURNING id", (priorytet, order_id))
    if not r:
        raise HTTPException(404, "Zamówienie nie znalezione")
    return {"ok": True, "priorytet": priorytet}


def create_order(dto: ClientOrderCreate) -> Dict:
    total_kg = sum(l.qty * l.kg_per_unit for l in dto.lines)
    total_units = sum(l.qty for l in dto.lines)

    with transaction() as conn:
        client = cx_query_one(
            conn, "SELECT * FROM clients WHERE id = %s", (dto.client_id,)
        )
        if not client:
            raise HTTPException(404, "Klient nie znaleziony")
        client_display = client.get("display_name") or client["name"]
        order_no = _next_client_order_no(conn, client_display, dto.order_date)

        order = cx_execute_returning(
            conn,
            """
            INSERT INTO client_orders
                (id, order_no, client_id, client_name, order_date, delivery_date,
                 total_kg, total_units, status, notes, created_at)
            VALUES (%s,%s,%s,%s,%s,%s,%s,%s,'draft',%s,%s)
            RETURNING *
            """,
            (
                cuid(),
                order_no,
                dto.client_id,
                client.get("display_name") or client["name"],
                dto.order_date,
                dto.delivery_date or None,
                round(total_kg, 3),
                total_units,
                dto.notes or None,
                now_iso(),
            ),
        )
        assert order is not None

        # `position` utrwala KOLEJNOŚĆ dokumentu — wiersze dostają nowe id
        # przy każdej edycji, więc bez niej nie ma czego sortować.
        for poz, line in enumerate(dto.lines):
            rn, ptn, pkgn = _resolve_line_names(conn, line)
            cx_execute(
                conn,
                """
                INSERT INTO client_order_lines
                    (id, order_id, position, qty, kg_per_unit, total_kg,
                     product_type_id, product_type_name, recipe_id, recipe_name,
                     packaging_id, packaging_name, usluga)
                VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
                """,
                (
                    cuid(),
                    order["id"],
                    poz,
                    line.qty,
                    line.kg_per_unit,
                    round(line.qty * line.kg_per_unit, 3),
                    line.product_type_id or None,
                    ptn or None,
                    line.recipe_id,
                    rn or None,
                    line.packaging_id or None,
                    pkgn or None,
                    bool(line.usluga),
                ),
            )

        towary_service.zapisz_w_zamowieniu_cx(conn, order["id"], [t.model_dump() for t in dto.towary] if dto.towary is not None else None)

        # Sztuki nieruszone, ostemplowane zamówieniem tego klienta jadącym
        # PÓŹNIEJ, przechodzą na to zamówienie — jeśli wyjeżdża wcześniej.
        # Stempel to przydział, nie fakt fizyczny (patrz
        # `przepnij_do_pilniejszego_cx`).
        przepiete = przepnij_do_pilniejszego_cx(conn, order["id"])
        from app.services.do_przodu_service import przejmij_cx
        przejmij_cx(conn, order["id"])
        # Palety odłożone z usuniętego/zmienionego zamówienia tego odbiorcy
        # wracają tutaj, jeśli pasują — bez przeklejania kartek.
        from app.services.pallet_transfer_service import attach_orphans_cx
        order["movedPallets"] = attach_orphans_cx(conn, order["id"])

        order["lines"] = cx_query_all(
            conn,
            "SELECT * FROM client_order_lines WHERE order_id = %s ORDER BY position",
            (order["id"],),
        )
    # Po COMMIT-cie: kartony magazynowe klienta przypinają się same, od najstarszych.
    from app.services.stock_carton_link_service import auto_assign_fefo_safely
    order["linkedCartons"] = auto_assign_fefo_safely(order["id"])
    order["towary"] = towary_service.dla_zamowien([order["id"]]).get(order["id"], [])
    logger.info("order.created",
                extra={"order_id": order["id"], "reallocated": przepiete})
    return order


def przepnij_sztuki(order_id: str) -> Dict[str, Any]:
    """Ręczne uruchomienie przepięcia dla istniejącego zamówienia.

    Przy zakładaniu zamówienia dzieje się to samo. Ta droga jest dla zamówień
    ZAŁOŻONYCH WCZEŚNIEJ oraz dla sytuacji, gdy data wyjazdu zmieniła się już
    po założeniu — wtedy pierwszeństwo się przestawia, a nikt nie zakłada
    zamówienia od nowa.
    """
    with transaction() as conn:
        przepiete = przepnij_do_pilniejszego_cx(conn, order_id)
    logger.info("order.reallocated_manually",
                extra={"order_id": order_id, "qty": przepiete})
    return {"orderId": order_id, "przepiete": przepiete}


def update_order_status(order_id: str, status: str) -> Dict:
    with transaction() as conn:
        if status == "done":
            from app.services.dispatch_completeness import dispatch_contents_cx
            wyjechalo, checked = dispatch_contents_cx(conn, order_id, shipped_only=True)
            if not wyjechalo and not checked["complete"]:
                raise HTTPException(409, "Towar z tego zamówienia nie ma zapisanego wyjazdu. Użyj „Załaduj na auto z biura” w zamówieniu "
                                         "albo zakończ załadunek na HMI, a potem oznacz je jako zrealizowane.")
            if not checked["complete"]:
                raise HTTPException(409, "Wydanie częściowe — zamówienie pozostaje niezrealizowane w całości. Brakujące sztuki nie zostały wysłane.")
        if status == "cancelled":
            # Anulowanie z przypisanymi kartonami magazynowymi zostawiłoby towar
            # „zaklepany" na martwym zamówieniu — najpierw odłączenie.
            from app.services.stock_carton_link_service import refuse_if_linked_cartons_cx
            from app.services import pallet_transfer_service as palety
            current = cx_query_one(conn, "SELECT * FROM client_orders WHERE id=%s FOR UPDATE", (order_id,))
            if current:
                refuse_if_linked_cartons_cx(conn, order_id, "Nie można anulować zamówienia")
                # Spakowane palety nie przepadają z anulowanym zamówieniem.
                palety.park_order_pallets_cx(conn, current, "anulowanie zamówienia",
                                             "Nie można anulować zamówienia", keep_shipped=True)
        row = cx_execute_returning(
            conn,
            "UPDATE client_orders SET status=%s WHERE id=%s RETURNING *",
            (status, order_id),
        )
        if row and status == "cancelled":
            palety.attach_to_pool_cx(conn, row.get("client_id") or "", order_id)
    if not row:
        raise HTTPException(404, "Zamówienie nie znalezione")
    logger.info("order.status_updated", extra={"order_id": order_id, "status": status})
    return row


def cofnij_realizacje(order_id: str) -> Dict[str, Any]:
    """Zamówienie ze „Zrealizowanych" wraca do „Potwierdzonych".

    25.09.2026, SAS ISSA: po omyłkowym WZ zamówienie zostało `done`, a HDI
    dla zamkniętego zamówienia wychodzi zamrożone — biuro nie miało jak tego
    odkręcić bez zmiany w bazie.

    Tylko gdy NIE trzyma go żaden aktywny dokument wydania (WZ/WM): wydane
    naprawdę zamówienie, otwarte na nowo, wróciłoby do puli i zaczęło znowu
    brać towar z magazynu ([[kebab-pokrycie-zamowien]]). Odmowa podaje
    numery dokumentów — to one są do anulowania najpierw.
    """
    with transaction() as conn:
        order = cx_query_one(conn, "SELECT id, order_no, status, rodzaj FROM client_orders "
                                   "WHERE id=%s FOR UPDATE", (order_id,))
        if not order:
            raise HTTPException(404, "Zamówienie nie znalezione")
        if (order.get("status") or "") != "done":
            raise HTTPException(409, "Cofnąć można tylko zamówienie zrealizowane")
        if order.get("rodzaj") == "sztuki":
            raise HTTPException(409, "To wyjazd sztuk, który już pojechał. Ilości, partie i firmę zmienisz przyciskiem „Popraw wyjazd…”")
        trzymaja = cx_query_all(
            conn,
            "SELECT number FROM wz_documents WHERE source_type='order' AND source_id=%s "
            "AND COALESCE(status,'')<>'anulowany' ORDER BY created_at",
            (order_id,))
        if trzymaja:
            numery = ", ".join(d["number"] for d in trzymaja)
            raise HTTPException(
                409, f"Zamówienie trzymają wystawione dokumenty: {numery}. "
                     "Najpierw je anuluj w Wydaniach.")
        cx_execute(conn, "UPDATE client_orders SET status='confirmed' WHERE id=%s", (order_id,))
    logger.info("order.reopened", extra={"order_id": order_id})
    return {"id": order_id, "status": "confirmed"}


def delete_order(order_id: str) -> Dict[str, bool]:
    with transaction() as conn:
        order = cx_query_one(
            conn, "SELECT * FROM client_orders WHERE id=%s FOR UPDATE", (order_id,)
        )
        if not order:
            raise HTTPException(404, "Zamówienie nie znalezione")
        if order["status"] not in ("draft", "confirmed"):
            raise HTTPException(
                400,
                "Można usunąć tylko zamówienie w statusie Szkic lub Potwierdzone",
            )
        # Rodzona siostra bramki z `update_order`, ta sama odmowa i to samo
        # wyjście. Wystawienie kompletu nie zmienia statusu zamówienia, więc
        # sam status znowu nie wystarcza: `confirmed` z wystawionym WM da się
        # SKASOWAĆ razem z pozycjami, a `wz_documents.source_id` to zwykła
        # kolumna tekstowa bez klucza obcego — dokument, który ZDJĄŁ STAN
        # MAGAZYNU, zostaje sierotą wskazującą na zamówienie, którego nie ma,
        # i identyfikowalność „gotowe → surowiec" urywa się w pół drogi.
        # CLAUDE.md: „no data loss: no silent updates, no deletes".
        from app.services.order_split_service import \
            odmow_edycji_gdy_dokumenty_wystawione
        odmow_edycji_gdy_dokumenty_wystawione(order_id)
        # Kartony magazynowe przypisane do zamówienia: odmowa zamiast cichego
        # zostawienia sierot (linked_order_id bez zamówienia, order_id na sztukach).
        from app.services.stock_carton_link_service import refuse_if_linked_cartons_cx
        refuse_if_linked_cartons_cx(conn, order_id, "Nie można usunąć zamówienia")
        # Palety NIE giną kaskadą z zamówieniem: czekają w poczekalni i same
        # wracają do zgodnego zamówienia odbiorcy (stare kartki działają).
        from app.services import pallet_transfer_service as palety
        palety.park_order_pallets_cx(conn, order, "usunięcie zamówienia", "Nie można usunąć zamówienia")
        cx_execute(conn, "DELETE FROM client_orders WHERE id=%s", (order_id,))
        moved = palety.attach_to_pool_cx(conn, order.get("client_id") or "", order_id)
    logger.info("order.deleted", extra={"order_id": order_id, "moved_pallets": len(moved)})
    return {"ok": True, "movedPallets": moved}


def _druki_palet(order_id: str) -> List[Dict[str, Any]]:
    from app.services.palety_kursu_service import druki_palet
    return druki_palet(order_id)


def order_documents(order_id: str) -> Dict[str, Any]:
    """Wszystkie nieanulowane dokumenty zamówienia: WM/WZ, HDI i CMR.

    Ten sam kształt co pozycja kursu (`loading_service.zaladunek`), żeby biuro
    miało w zamówieniu dokładnie te papiery, które widziało przy kursie — także
    po realizacji i gdy wysyłka szła kilkoma kursami.
    """
    o = query_one("SELECT id, order_no, client_id, client_name FROM client_orders WHERE id=%s", (order_id,))
    if not o:
        raise HTTPException(404, "Zamówienie nie znalezione")
    rozl = query_one(
        """SELECT (EXISTS (SELECT 1 FROM clients rc WHERE rc.id = %s AND NOT rc.rozl_wylaczony)
                   AND (EXISTS (SELECT 1 FROM rozl_otwarcia ro WHERE ro.client_id = %s)
                        OR EXISTS (SELECT 1 FROM rozl_dokumenty rd WHERE rd.client_id = %s
                                   AND rd.zrodlo='otwarcie' AND rd.usuniety_at IS NULL))) AS otwarte,
                  COALESCE((SELECT rozl_saldo_na_wz FROM clients WHERE id = %s), true) AS saldo_na_wz,
                  COALESCE((SELECT CASE WHEN rc.rozl_saldo_na_wz THEN rc.rozl_saldo_zakres ELSE 'brak' END
                            FROM clients rc WHERE rc.id = %s), 'wszystko') AS saldo_zakres""",
        (o.get("client_id"),) * 5)
    return {
        "order_id": o["id"], "order_no": o.get("order_no"),
        "client_id": o.get("client_id"), "client_name": o.get("client_name"),
        "rozliczenia_otwarte": bool((rozl or {}).get("otwarte")),
        "saldo_na_wz": bool((rozl or {}).get("saldo_na_wz", True)),
        "saldo_zakres": (rozl or {}).get("saldo_zakres") or "wszystko",
        "wz": query_all(
            "SELECT id, number, doc_series, split_scope, status, valued, loading_status, issued_date AS date "
            "FROM wz_documents WHERE source_type='order' AND source_id=%s "
            "AND COALESCE(status,'')<>'anulowany' ORDER BY created_at, number", (order_id,)),
        "hdi": query_all(
            "SELECT id, number, scope, status, issue_date AS date FROM hdi_documents WHERE order_id=%s "
            "AND COALESCE(status,'')<>'anulowany' ORDER BY created_at, number", (order_id,)),
        "cmr": query_all(
            "SELECT id, number, scope, status, issue_date AS date FROM cmr_documents WHERE order_id=%s "
            "AND COALESCE(status,'')<>'anulowany' ORDER BY created_at, number", (order_id,)),
        # Faktury z Subiekta (kilka, gdy wysyłka szła kilkoma kursami) — tylko z PDF-em.
        "faktury": query_all(
            "SELECT id, invoice_no AS number, to_char(issued_at,'YYYY-MM-DD') AS date FROM faktury_subiekt "
            "WHERE (order_id=%s OR id IN (SELECT faktura_id FROM faktury_dostawy WHERE order_id=%s)) "
            "AND status='wystawiona' AND pdf IS NOT NULL ORDER BY created_at, id", (order_id, order_id)),
        # Ostatni kurs zamówienia, także zdjęty z pulpitu: stąd biuro wraca do papierów i zmienia podział.
        "kurs": query_one(
            "SELECT l.id, l.plate FROM loading_orders lo JOIN loadings l ON l.id=lo.loading_id "
            "WHERE lo.order_id=%s ORDER BY l.finished_at DESC NULLS LAST, l.id LIMIT 1", (order_id,)),
        # Druk „WZ na PALETY” z kursów tego zamówienia (saldo palet zwrotnych).
        "palety": _druki_palet(order_id),
    }


def _line_identity(product_type_id, recipe_id, packaging_id, kg_per_unit) -> tuple:
    """Tożsamość pozycji dla dopasowania bez identyfikatora.

    Zaokrąglenie kg do 3 miejsc, bo z bazy wraca Decimal, a z formularza
    float — bez tego ta sama pozycja nie dopasowałaby się do samej siebie.
    """
    return (product_type_id or "", recipe_id or "", packaging_id or "",
            round(float(kg_per_unit or 0), 3))


def _reconcile_lines_cx(conn, order_id: str, lines) -> None:
    """Uzgodnij pozycje zamówienia zamiast kasować je i tworzyć od nowa.

    DLACZEGO to jest ważne: `order_pallet_items` wskazuje pozycję po id
    i ma `ON DELETE CASCADE`. Kasowanie wszystkich wierszy przy każdej
    edycji zabierało ze sobą CAŁY rozpis palet — poprawka daty dostawy
    kasowała pracę magazynu (biuro: „ciągle mi znikają te palety").

    Pozycja, która przetrwała edycję, zachowuje swój identyfikator.
    Pozycja naprawdę usunięta zabiera swój rozpis i to jest poprawne.

    Dopasowanie idzie dwuetapowo:
      1. po identyfikatorze przysłanym przez formularz (pewne),
      2. po tożsamości produktu (rodzaj + receptura + tuleja + waga sztuki)
         — furtka dla starszego klienta, który identyfikatorów nie wysyła.
         Bez niej desktop biura sprzed aktualizacji dalej gubiłby palety.

    Ten sam mechanizm chroni PODZIAŁ na fakturę/WZ (`qty_invoice`, biuro,
    2026-09-09): zapamiętujemy go PRZED uzgodnieniem, po starym id pozycji,
    i przywracamy dla pozycji, które dopasowanie uznało za tę samą (etap 1
    lub 2). Bez tego edycja zamówienia po cichu kasowałaby rozpis palet
    ORAZ podział — dokładnie ten sam mechanizm zabrania obu.
    """
    istniejace = cx_query_all(
        conn,
        "SELECT * FROM client_order_lines WHERE order_id=%s ORDER BY position",
        (order_id,),
    )
    qty_invoice_wg_id: Dict[str, Any] = {r["id"]: r.get("qty_invoice") for r in istniejace}
    usluga_wg_id: Dict[str, bool] = {r["id"]: bool(r.get("usluga")) for r in istniejace}
    wolne: Dict[str, Any] = {r["id"]: r for r in istniejace}
    dopasowane: Dict[int, str] = {}

    # 1) po identyfikatorze
    for i, line in enumerate(lines):
        lid = (getattr(line, "id", "") or "").strip()
        if lid and lid in wolne:
            dopasowane[i] = lid
            del wolne[lid]

    # 2) po tożsamości produktu — pierwszy wolny kandydat
    wg_tozsamosci: Dict[tuple, List[str]] = {}
    for rid, r in wolne.items():
        wg_tozsamosci.setdefault(
            _line_identity(r["product_type_id"], r["recipe_id"],
                           r["packaging_id"], r["kg_per_unit"]), []).append(rid)
    for i, line in enumerate(lines):
        if i in dopasowane:
            continue
        kandydaci = wg_tozsamosci.get(
            _line_identity(line.product_type_id, line.recipe_id,
                           line.packaging_id, line.kg_per_unit))
        if kandydaci:
            rid = kandydaci.pop(0)
            dopasowane[i] = rid
            wolne.pop(rid, None)

    # 3) pozycje, których nikt nie odebrał — usuwane razem ze swoim rozpisem
    for rid in wolne:
        cx_execute(conn, "DELETE FROM client_order_lines WHERE id=%s", (rid,))

    # 4) aktualizacja dopasowanych i wstawienie nowych.
    #    `position` utrwala KOLEJNOŚĆ dokumentu — bez niej odczyt nie ma
    #    czego sortować, bo id są losowe.
    for poz, line in enumerate(lines):
        rn, ptn, pkgn = _resolve_line_names(conn, line)
        wartosci = (
            poz,
            line.qty,
            line.kg_per_unit,
            round(line.qty * line.kg_per_unit, 3),
            line.product_type_id or None,
            ptn or None,
            line.recipe_id,
            rn or None,
            line.packaging_id or None,
            pkgn or None,
        )
        rid = dopasowane.get(poz)
        if rid:
            # Podział na fakturę/WZ (`qty_invoice`) zapamiętany PRZED
            # uzgodnieniem — wpisujemy go z powrotem WPROST w tym samym
            # UPDATE-cie, żeby przetrwanie nie zależało od tego, czy ktoś
            # kiedyś doda tę kolumnę do SET-a z innym pomysłem na wartość.
            #
            # Przycięcie do NOWEGO `qty` (recenzja, 2026-09-09): edycja może
            # ZMNIEJSZYĆ ilość poniżej starego `qty_invoice` (np. qty 10→3
            # przy qty_invoice=8). Bez przycięcia część na WZ liczona jako
            # qty - qty_invoice wyszłaby UJEMNA (3-8=-5) — ujemna pozycja na
            # dokumencie handlowym (Task 4).
            stary_qty_invoice = qty_invoice_wg_id.get(rid)
            if stary_qty_invoice is not None:
                stary_qty_invoice = min(int(stary_qty_invoice), int(line.qty))
            # Brak pola (starszy formularz) = flaga bez zmian. Pozycja usługowa
            # nigdy nie idzie na fakturę, więc jej zapamiętany podział to 0.
            usluga = usluga_wg_id.get(rid, False) if line.usluga is None else bool(line.usluga)
            if usluga and stary_qty_invoice is not None:
                stary_qty_invoice = 0
            cx_execute(
                conn,
                """
                UPDATE client_order_lines
                   SET position=%s, qty=%s, kg_per_unit=%s, total_kg=%s,
                       product_type_id=%s, product_type_name=%s,
                       recipe_id=%s, recipe_name=%s,
                       packaging_id=%s, packaging_name=%s,
                       qty_invoice=%s, usluga=%s
                 WHERE id=%s
                """,
                wartosci + (stary_qty_invoice, usluga, rid),
            )
        else:
            cx_execute(
                conn,
                """
                INSERT INTO client_order_lines
                    (id, order_id, position, qty, kg_per_unit, total_kg,
                     product_type_id, product_type_name, recipe_id, recipe_name,
                     packaging_id, packaging_name, usluga)
                VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
                """,
                (cuid(), order_id) + wartosci + (bool(line.usluga),),
            )


def update_order(order_id: str, dto: ClientOrderCreate) -> Dict:
    with transaction() as conn:
        order = cx_query_one(
            conn, "SELECT * FROM client_orders WHERE id=%s FOR UPDATE", (order_id,)
        )
        if not order:
            raise HTTPException(404, "Zamówienie nie znalezione")
        if order["status"] not in ("draft", "confirmed"):
            raise HTTPException(
                400,
                "Można edytować tylko zamówienia w statusie Szkic lub Potwierdzone",
            )
        # Papiery z podziału nie zmieniają statusu zamówienia, więc sam status
        # NIE wystarcza: zamówienie z wystawionym WM i WZ dla klienta zostaje
        # `confirmed` i wchodzi w edycję, która po cichu przepisuje
        # `qty_invoice` pod wydrukowanym dokumentem (`_reconcile_lines_cx`).
        # Bramka stoi obok swoich sióstr, w `order_split_service`; import jest
        # lokalny, bo `wz_service` importuje ten moduł i modułowy zamknąłby
        # cykl (review końcowy, I1, 2026-09-11).
        from app.services.order_split_service import \
            odmow_edycji_gdy_dokumenty_wystawione
        odmow_edycji_gdy_dokumenty_wystawione(order_id)
        client = cx_query_one(
            conn, "SELECT * FROM clients WHERE id=%s", (dto.client_id,)
        )
        if not client:
            raise HTTPException(404, "Klient nie znaleziony")
        # Przypisane kartony magazynowe trzymają klienta i ilości zamówienia:
        # zmiana klienta odpada, a spadek ilości/zmiana specyfikacji pod
        # kartonem jest sprawdzana po uzgodnieniu pozycji (rollback przy odmowie).
        from app.services import stock_carton_link_service as karton_link
        if (dto.client_id or "") != (order.get("client_id") or ""):
            karton_link.refuse_if_linked_cartons_cx(conn, order_id, "Nie można zmienić klienta")
        overflow_before = karton_link.check_order_reservations_cx(conn, order_id)
        from app.services import rozpis_palet_limit
        nadmiar_palet_przed = rozpis_palet_limit.nadmiar_cx(conn, order_id)

        total_kg = sum(l.qty * l.kg_per_unit for l in dto.lines)
        total_units = sum(l.qty for l in dto.lines)

        cx_execute(
            conn,
            """
            UPDATE client_orders
            SET client_id=%s, client_name=%s, order_date=%s, delivery_date=%s,
                total_kg=%s, total_units=%s, notes=%s
            WHERE id=%s
            """,
            (
                dto.client_id,
                client.get("display_name") or client["name"],
                dto.order_date,
                dto.delivery_date or None,
                round(total_kg, 3),
                total_units,
                dto.notes or None,
                order_id,
            ),
        )

        from app.services import pallet_transfer_service as palety
        from app.services import do_przodu_service as przod
        linie_przed = przod.sumy_linii_cx(conn, order_id)
        # Data wyjazdu robi z zamówienia do przodu zwykłe zamówienie.
        cx_execute(conn, "UPDATE client_orders SET do_przodu=false WHERE id=%s AND do_przodu AND delivery_date IS NOT NULL", (order_id,))
        rozpis_przed = palety.snapshot_items(conn, order_id)
        _reconcile_lines_cx(conn, order_id, dto.lines)
        towary_service.zapisz_w_zamowieniu_cx(conn, order_id, [t.model_dump() for t in dto.towary] if dto.towary is not None else None)
        przod.przejmij_cx(conn, order_id, linie_przed)
        # Paleta, której edycja zabrała pozycję, nie zostaje okrojona: wraca do
        # poczekalni z pełnym rozpisem i od razu próbuje wrócić tutaj albo do
        # innego zamówienia odbiorcy. Zmiana klienta — tak samo.
        palety.park_changed_pallets_cx(conn, order, rozpis_przed)
        if (dto.client_id or "") != (order.get("client_id") or ""):
            palety.park_order_pallets_cx(conn, order, "zmiana klienta zamówienia",
                                         "Nie można zmienić klienta")
        moved = palety.attach_orphans_cx(conn, order_id)
        if (dto.client_id or "") != (order.get("client_id") or ""):
            moved += palety.attach_to_pool_cx(conn, order.get("client_id") or "", order_id)
        karton_link.check_order_reservations_cx(conn, order_id, overflow_before)
        # Zmniejszenie pozycji poniżej rozpisu palet (incydent ISSA 30.10.2026):
        # skaner ładuje z palet, więc nadmiar pojechałby do klienta.
        rozpis_palet_limit.pilnuj_cx(conn, order_id, nadmiar_palet_przed,
                                     "Nie można zmniejszyć pozycji poniżej rozpisu palet")

        updated = cx_query_one(
            conn, "SELECT * FROM client_orders WHERE id=%s", (order_id,)
        )
        assert updated is not None
        updated["lines"] = cx_query_all(
            conn, "SELECT * FROM client_order_lines WHERE order_id=%s ORDER BY position",
            (order_id,)
        )
        updated["movedPallets"] = moved
    # Warunek zamknięcia oceniamy PO edycji, nie tylko przy wystawianiu WZ.
    # Biuro (2026-09-09, ZAGROS/Z/1/09/26): „zostało już zrealizowane, a nadal
    # wisi w zamówieniach — przez to, że wykonałem WZ, a potem zmieniłem
    # zamówienie i ono utknęło". Edycja zmienia to, ile trzeba wydać, więc
    # dokument pokryty dopiero po poprawce nie miał kto zamknąć.
    #
    # POZA transakcją: `zamknij_wyslane_zamowienia` liczy pokrycie własnym
    # zapytaniem, więc przed COMMIT-em widziałoby jeszcze stare pozycje.
    if zamknij_wyslane_zamowienia([updated.get("order_no") or ""]):
        updated = query_one("SELECT * FROM client_orders WHERE id=%s", (order_id,)) or updated
        updated["lines"] = query_all(
            "SELECT * FROM client_order_lines WHERE order_id=%s ORDER BY position",
            (order_id,))

    # Zwiększona pozycja albo nowa pozycja → kolejne kartony klienta (FEFO).
    from app.services.stock_carton_link_service import auto_assign_fefo_safely
    updated["linkedCartons"] = auto_assign_fefo_safely(order_id)
    updated["towary"] = towary_service.dla_zamowien([order_id]).get(order_id, [])
    logger.info("order.updated", extra={"order_id": order_id})
    return updated


def aggregate_order_progress(
    order_lines: List[Dict[str, Any]], plan_lines: List[Dict[str, Any]],
    covered: Dict[str, int] | None = None,
) -> List[Dict[str, Any]]:
    """Dla każdej linii zamówienia liczy:
      qty_done    — faktycznie wyprodukowane szt (qty_done linii) z planów 'done'
      qty_pending — sumarycznie szt z planów 'draft' i 'active' (zarezerwowane)
      qty_reported — szt wpisane na tablecie we WSZYSTKICH planach poza
                     'cancelled' (także aktywnych) — tyle wejdzie na WZ/HDI
                     z zamówienia, które nie patrzą na status planu
      qty_covered — „Pokrycie” zamówienia: wyrób na magazynie + wydany klientowi
      qty_total   — ilość zamówiona
      qty_remaining — ile jeszcze zaplanować:
          qty_total − max(pokrycie, zrobione w planach) − niezrobione z planów
          w toku. Pokrycie łapie też sztuki spoza planów (Dodaj wyrób, zapas
          klienta — właściciel 27.11.2026: „5 zrobione wcześniej → 25 × 30”);
          max zamiast sumy, bo sztuka z planu po zrobieniu leży na magazynie
          i liczy się w obu.

    Plany 'cancelled' nie liczą się wcale; plany 'done' liczą się tylko
    w wysokości realnej produkcji (qty_done), nie ilości zaplanowanej —
    plan zamknięty częściowo lub bez produkcji nie blokuje ponownego
    zaplanowania pozostałych sztuk.
    """
    agg: Dict[str, Dict[str, int]] = {}
    for pl in plan_lines:
        lid = pl.get("client_order_line_id")
        if not lid:
            continue
        a = agg.setdefault(lid, {"qty_done": 0, "qty_pending": 0, "qty_reported": 0,
                                 "zrobione": 0, "w_toku": 0})
        status = pl.get("plan_status")
        qty, done = int(pl.get("qty") or 0), int(pl.get("qty_done") or 0)
        if status == "done":
            a["qty_done"] += done
            a["zrobione"] += done
        elif status in ("draft", "active"):
            a["qty_pending"] += qty
            a["zrobione"] += done
            a["w_toku"] += max(0, qty - done)
        if status != "cancelled":
            a["qty_reported"] += done

    result_lines = []
    for line in order_lines:
        a = agg.get(line["id"], {})
        qty_total = int(line["qty"] or 0)
        pokrycie = int((covered or {}).get(line["id"]) or 0)
        zrobione = max(pokrycie, int(a.get("zrobione") or 0))
        qty_remaining = max(0, qty_total - zrobione - int(a.get("w_toku") or 0))
        result_lines.append(
            {
                "line_id": line["id"],
                "qty_total": qty_total,
                "qty_done": int(a.get("qty_done") or 0),
                "qty_pending": int(a.get("qty_pending") or 0),
                "qty_reported": int(a.get("qty_reported") or 0),
                "qty_covered": pokrycie,
                "qty_remaining": qty_remaining,
            }
        )
    return result_lines


def quantity_chain(order_id: str) -> Dict[str, Any]:
    """Raport rozjazdu: łańcuch ilości per pozycja zamówienia (receptura+waga):
    zamówiono → zaplanowano → wpisano na tablecie → zeskanowano na produkcji →
    spakowano do kartonów → wyjechało (shipped) → na dokumencie WZ.
    Pokazuje, na którym etapie zginęły/przybyły sztuki.
    """
    import json as _json

    order = query_one(
        "SELECT id, order_no, client_name FROM client_orders WHERE id=%s", (order_id,))
    if not order:
        raise HTTPException(404, "Zamówienie nie znalezione")

    def key_of(rid: Any, kg: Any) -> tuple:
        return (str(rid or ""), round(float(kg or 0), 3))

    rows: Dict[tuple, Dict[str, Any]] = {}

    def bucket(rid: Any, kg: Any, name: str = "") -> Dict[str, Any]:
        k = key_of(rid, kg)
        b = rows.setdefault(k, {
            "recipe_id": k[0], "kg_per_unit": k[1], "name": name,
            "ordered": 0, "planned": 0, "reported": 0,
            "scanned": 0, "packed": 0, "shipped": 0, "documented": 0,
        })
        if name and not b["name"]:
            b["name"] = name
        return b

    for ln in query_all(
        "SELECT recipe_id, recipe_name, kg_per_unit, qty FROM client_order_lines WHERE order_id=%s",
        (order_id,),
    ):
        b = bucket(ln["recipe_id"], ln["kg_per_unit"], ln.get("recipe_name") or "")
        b["ordered"] += int(ln.get("qty") or 0)

    plan_lines = query_all(
        """SELECT pl.id, pl.recipe_id, pl.recipe_name, pl.kg_per_unit, pl.qty, pl.qty_done
           FROM production_plan_lines pl
           JOIN production_plans pp ON pp.id = pl.plan_id
           WHERE pl.client_order_id=%s AND pp.status <> 'cancelled'""",
        (order_id,))
    for pl in plan_lines:
        b = bucket(pl["recipe_id"], pl["kg_per_unit"], pl.get("recipe_name") or "")
        b["planned"] += int(pl.get("qty") or 0)
        b["reported"] += int(pl.get("qty_done") or 0)

    plan_line_ids = [pl["id"] for pl in plan_lines]
    if plan_line_ids:
        for u in query_all(
            """SELECT recipe_id, weight_kg, status, COUNT(*) AS c
               FROM finished_units WHERE plan_line_id = ANY(%s)
               GROUP BY recipe_id, weight_kg, status""",
            (plan_line_ids,),
        ):
            b = bucket(u["recipe_id"], u["weight_kg"])
            c = int(u["c"] or 0)
            status = u.get("status") or ""
            if status != "planned":
                b["scanned"] += c
            if status in ("packed", "shipped"):
                b["packed"] += c
            if status == "shipped":
                b["shipped"] += c

    wz = query_one(
        "SELECT number, lines, loading_status, loading_diff, vehicle_plate "
        "FROM wz_documents WHERE source_type='order' AND source_id=%s "
        "ORDER BY created_at LIMIT 1",
        (order_id,))
    if wz:
        wz_lines = wz.get("lines")
        if isinstance(wz_lines, str):
            wz_lines = _json.loads(wz_lines or "[]")
        from app.services.wz_service import linie_wyrobu
        for ln in linie_wyrobu(wz_lines):
            b = bucket(ln.get("recipe_id"), ln.get("kg_per_unit"), ln.get("name") or "")
            b["documented"] += int(ln.get("qty") or 0)

    out = sorted(rows.values(), key=lambda r: (r["name"], -r["kg_per_unit"]))
    return {
        "order_id": order_id,
        "order_no": order["order_no"],
        "client_name": order.get("client_name"),
        "wz_number": (wz or {}).get("number"),
        "loading_status": (wz or {}).get("loading_status"),
        "vehicle_plate": (wz or {}).get("vehicle_plate"),
        "lines": out,
    }


def production_progress(order_id: str) -> Dict[str, Any]:
    """Postęp produkcji per linia zamówienia — patrz aggregate_order_progress."""
    order = query_one("SELECT id, order_no FROM client_orders WHERE id=%s", (order_id,))
    if not order:
        raise HTTPException(404, "Zamówienie nie znalezione")
    lines = query_all(
        "SELECT id, qty FROM client_order_lines WHERE order_id=%s", (order_id,)
    )
    plan_lines = query_all(
        """
        SELECT pl.client_order_line_id, pl.qty, pl.qty_done, pp.status AS plan_status
        FROM production_plan_lines pl
        JOIN production_plans pp ON pp.id = pl.plan_id
        WHERE pl.client_order_line_id IN (SELECT id FROM client_order_lines WHERE order_id=%s)
        """,
        (order_id,),
    )
    moje = _pokrycie_zamowien().get(order_id, {})
    covered = {lid: int(v.get("stan") or 0) + int(v.get("wydane") or 0) for lid, v in moje.items()}
    result_lines = aggregate_order_progress(lines, plan_lines, covered)
    return {"order_id": order_id, "order_no": order["order_no"], "lines": result_lines}

