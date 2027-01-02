"""Dokument WZ (Wydanie Zewnętrzne) — numeracja, budowa pozycji, generowanie.

Wzorzec jak HDI: numer WZ/NN/MM/RR z MAX(seq) per year_month, idempotencja
per (source_type, source_id), druk przez headless Chrome.
"""
import json
from datetime import date
from typing import Any, Dict, List, Optional, Tuple

from fastapi import HTTPException

from app.db import (
    cx_execute,
    cx_execute_returning,
    cx_query_all,
    cx_query_one,
    query_all,
    query_one,
    transaction,
)
from app.logging_config import get_logger
from app.services.container_ledger_service import book_assets
from app.services.container_partners_service import resolve_partner, resolve_partner_by_nip
from app.services.orders_service import (
    numery_zamowien_klienta,
    zamknij_wyslane_zamowienia,
)
from app.services.order_stock_service import (
    picks_for_order,
    produced_by_key_from_plan_lines,
    stock_portions_for_order,
)
from app.services.settings_service import get_company
from app.services.document_naming import tuleja_suffix
from app.services.hdi_service import (client_naming, document_type_names,
                                      nazwa_u_odbiorcy)
from app.utils.containers import (
    ASSET_TYPES, containers_for_kg, normalize_nip, prorate_containers,
)
from app.utils.meat_lots import raw_batch_no_from_lot
from app.utils.ids import cuid, now_iso
from app.utils.nazwy import nazwa_klienta
from app.utils.pallets import pallet_containers
from app.utils.stock import create_stock_movement

logger = get_logger(__name__)


def kg_zablokowane_dla_masowni(meat_stock_id: str, conn=None) -> float:
    """Ile kg tej partii jest już przeznaczone do masowania i NIE idzie na WZ.

    Właściciel, 17.09.2026: „nie może być sytuacji, że wsadzone do masownicy
    600 kg, a biuro nagle wystawia z tego mięsa WZ".

    Blokujemy dwie rzeczy:
      • mięso ZWAŻONE NA PALETY (ważenie zbiorcze) — hala przygotowała je pod
        masownię, więc nie jest towarem na sprzedaż;
      • mięso STOJĄCE W MASOWNICY — fizycznie już go nie ma, ale księgowanie
        zejdzie z niego dopiero przy odbiorze, więc przez 50 minut cyklu
        magazyn pokazuje je jako wolne.

    Kilogramy palety, które poszły już do maszyny, liczą się RAZ: paleta
    zgłasza tylko to, co na niej zostało.
    """
    def _pytaj(sql: str, params: tuple) -> float:
        row = cx_query_one(conn, sql, params) if conn is not None else query_one(sql, params)
        return float((row or {}).get("kg") or 0)

    na_paletach = _pytaj(
        """
        SELECT COALESCE(SUM(GREATEST(0, l.kg - COALESCE(z.zdjete, 0))), 0) AS kg
        FROM meat_pallet_lots l
        JOIN meat_pallets p ON p.id = l.pallet_id
                           AND p.deleted_at IS NULL AND p.consumed_at IS NULL
        JOIN meat_stock ms ON ms.lot_no = l.lot_no
        LEFT JOIN (
            SELECT cp.pallet_id, SUM(cp.kg) AS zdjete
            FROM mixing_charge_pallets cp
            JOIN mixing_charges c ON c.id = cp.charge_id AND c.status <> 'cancelled'
            GROUP BY cp.pallet_id
        ) z ON z.pallet_id = p.id
        WHERE ms.id = %s
        """,
        (meat_stock_id,),
    )
    w_masownicach = _pytaj(
        """
        SELECT COALESCE(SUM(cp.kg), 0) AS kg
        FROM mixing_charge_pallets cp
        -- Załadowana, choć jeszcze niepuszczona masownica trzyma mięso tak samo
        -- jak pracująca: operator ma je fizycznie w bębnie, a biuro nie może go
        -- w tym czasie sprzedać (stan 'loaded' doszedł 18.09.2026).
        JOIN mixing_charges c ON c.id = cp.charge_id AND c.status IN ('loaded','mixing')
        WHERE cp.meat_stock_id = %s
        """,
        (meat_stock_id,),
    )
    return round(na_paletach + w_masownicach, 3)


def format_wz_number(seq: int, year_month: str, series: str = "WZ") -> str:
    # year_month = "RRMM" (np. "2606"); numer = WZ/NN/MM/RR albo WM/NN/MM/RR
    yy, mm = year_month[:2], year_month[2:]
    return f"{series}/{seq}/{mm}/{yy}"


#: Anulowane dokumenty odkładamy poza serię — numer ma wrócić do puli, a ślad
#: zostać. Ta sama zasada i ta sama granica co przy przyjęciach surowca.
_POZA_SERIA = 9000


def _seq_key_wz(year_month: str, series: str = "WZ") -> str:
    """Klucz licznika w tabeli `sequences` — osobny na serię i miesiąc."""
    return f"{'wz' if series == 'WZ' else 'wm'}_no:{year_month}"


def _alokuj_seq_cx(conn, year_month: str, series: str = "WZ") -> int:
    """Kolejny numer w miesiącu (serii WZ albo WM): najpierw ZWOLNIONY
    anulowaniem, potem licznik.

    Biuro czyta serię WZ jak rejestr faktur — numery aktywnych dokumentów mają
    iść po kolei. Do 21.08.2026 anulowanie zostawiało numer zajęty na zawsze
    (w sierpniu 12 z 34 numerów było dziurami po anulowanych).

    Licznik siedzi w `sequences`, nie w MAX(seq): MAX policzony przez dwa
    równoległe zapisy dałby ten sam numer dwóm dokumentom. Serie WZ i WM mają
    NIEZALEŻNE liczniki — WM/1 i WZ/1 mogą istnieć obok siebie.
    """
    klucz = _seq_key_wz(year_month, series)
    odzyskany = cx_query_one(
        conn,
        "DELETE FROM numery_zwolnione WHERE seria=%s AND seq = ("
        "  SELECT MIN(seq) FROM numery_zwolnione WHERE seria=%s) RETURNING seq",
        (klucz, klucz),
    )
    if odzyskany and odzyskany.get("seq"):
        return int(odzyskany["seq"])

    # Pierwszy dokument w miesiącu startuje PO istniejących numerach tej samej
    # serii: licznika nie było przed 21.08.2026, a seria bieżącego miesiąca
    # jest już w toku.
    start = cx_query_one(
        conn,
        "SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM wz_documents "
        "WHERE year_month=%s AND seq < %s AND COALESCE(doc_series,'WZ')=%s",
        (year_month, _POZA_SERIA, series))
    row = cx_query_one(
        conn,
        "INSERT INTO sequences (key, value) VALUES (%s, %s) "
        "ON CONFLICT (key) DO UPDATE SET value = sequences.value + 1 RETURNING value",
        (klucz, int(start["n"])),
    )
    return int(row["value"])


def next_wz_number(when: Optional[str] = None, series: str = "WZ") -> Dict[str, Any]:
    """Podpowiedź numeru dla NOWEGO WZ (albo WM) — bez rezerwacji.

    Kolejność ta sama co w `_alokuj_seq_cx`: najpierw numer zwolniony
    anulowaniem, potem licznik miesiąca. Inaczej formularz pokazuje jeden
    numer, a zapis nadaje drugi (przyjęcia, 21.08.2026). Serie WZ i WM mają
    niezależne liczniki, stąd `series` — inaczej podpowiedź dla WM pokazałaby
    numer i prefiks z rejestru WZ.

    Podgląd, nie pobranie: MIN bez DELETE.
    """
    day = (when or "")[:10] or date.today().isoformat()
    ym = f"{day[2:4]}{day[5:7]}"          # RRMM z ISO
    klucz = _seq_key_wz(ym, series)
    wolny = query_one("SELECT MIN(seq) AS seq FROM numery_zwolnione WHERE seria=%s", (klucz,))
    if wolny and wolny.get("seq"):
        seq = int(wolny["seq"])
    else:
        row = query_one("SELECT value FROM sequences WHERE key=%s", (klucz,))
        if row:
            seq = int(row["value"]) + 1
        else:
            # Licznika jeszcze nie ma w tym miesiącu — seria bieżącego miesiąca
            # może być już w toku (dokumenty sprzed 21.08.2026).
            istniejace = query_one(
                "SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM wz_documents "
                "WHERE year_month=%s AND seq < %s AND COALESCE(doc_series,'WZ')=%s",
                (ym, _POZA_SERIA, series))
            seq = int(istniejace["n"])
    return {"number": format_wz_number(seq, ym, series), "seq": seq, "yearMonth": ym,
            "note": "Numer zostanie potwierdzony przy zapisie"}


def wyprowadz_wz_poza_serie_cx(conn, wz_id: str) -> bool:
    """Anulowany WZ (albo WM) schodzi z serii i ODDAJE numer do puli TEJ
    SAMEJ serii — czyta `doc_series` z dokumentu, nie zakłada WZ na sztywno,
    inaczej anulowany WM oddawałby numer do rejestru WZ (albo, gorzej,
    kolejny WZ podebrałby ten numer i dostał UniqueViolation przy zapisie).

    Dokument zostaje w rejestrze ze znacznikiem „ANUL WZ/11/08/26" — znika
    tylko z serii numerów, nie z bazy. Idempotentne: dokument już wyprowadzony
    zwraca False.
    """
    row = cx_query_one(
        conn,
        "SELECT id, number, seq, year_month, COALESCE(doc_series,'WZ') AS doc_series "
        "FROM wz_documents WHERE id=%s FOR UPDATE",
        (wz_id,))
    if not row:
        return False
    seq = int(row["seq"] or 0)
    if seq >= _POZA_SERIA:
        return False
    ym = row["year_month"]
    series = row["doc_series"]
    # Miejsce poza serią bierzemy PO KOLEI, nie „numer + 9000": numer wraca do
    # puli, więc kolejny dokument może dostać ten sam i też bywa anulowany —
    # stałe przesunięcie dawało wtedy kolizję (przyjęcia, próba generalna 20.08).
    wolne = cx_query_one(
        conn,
        "SELECT COALESCE(MAX(seq), %s) + 1 AS n FROM wz_documents "
        "WHERE year_month=%s AND seq >= %s",
        (_POZA_SERIA, ym, _POZA_SERIA))
    cx_execute(
        conn, "UPDATE wz_documents SET seq=%s, number=%s WHERE id=%s",
        (int(wolne["n"]), f"ANUL {row['number']}", wz_id))
    cx_execute(
        conn,
        "INSERT INTO numery_zwolnione (seria, seq) VALUES (%s,%s) "
        "ON CONFLICT (seria, seq) DO NOTHING",
        (_seq_key_wz(ym, series), seq))
    logger.info("wz.left_series", extra={"wz_id": wz_id, "wz_number": row["number"],
                                          "doc_series": series})
    return True


def build_wz_lines(items: List[Dict[str, Any]], valued: bool) -> Tuple[List[Dict[str, Any]], float]:
    """Zbuduj pozycje WZ. valued=True → cena + wartość.

    Pozycje z kg_per_unit (wyroby gotowe) są wyceniane ZA KG:
    total_kg = qty * kg_per_unit, value = total_kg * price.
    Pozycje bez kg_per_unit liczą się po staremu: value = qty * price.
    """
    lines: List[Dict[str, Any]] = []
    total = 0.0
    for it in items or []:
        qty = float(it.get("qty") or 0)
        kg_per_unit = float(it.get("kg_per_unit") or 0)
        line: Dict[str, Any] = {
            "name": it.get("name") or "",
            "qty": round(qty, 3),
            "unit": it.get("unit") or "kg",
            "batch_no": it.get("batch_no"),
            "price": None,
            "value": None,
        }
        # Nazwa z faktury (WZ klienta z podziału) — po niej wydruk scala pozycje.
        if it.get("invoice_name"):
            line["invoice_name"] = it["invoice_name"]
        # Rodzaj i receptura — po nich wchodzi cena z cennika klienta.
        if it.get("rodzaj"):
            line["rodzaj"] = it["rodzaj"]
        if it.get("szczegoly"):
            line["szczegoly"] = it["szczegoly"]
        # `total_kg` podane WPROST wygrywa: pozycja zbiorcza WZ klienta scala
        # kilka gramatur, więc qty*kg_per_unit nie opisuje jej sumy
        # (10×15 kg + 9×30 kg = 420 kg przy qty 19 — żadna gramatura nie pasuje).
        jawne_kg = it.get("total_kg")
        if not kg_per_unit and jawne_kg is not None and float(jawne_kg) > 0:
            line["total_kg"] = round(float(jawne_kg), 3)
        elif kg_per_unit > 0:
            line["kg_per_unit"] = round(kg_per_unit, 3)
            line["total_kg"] = round(qty * kg_per_unit, 3)
        if valued:
            price = float(it.get("price") or 0)
            # Podstawa wyceny idzie po `total_kg` NA LINII, nie po gramaturze:
            # pozycja zbiorcza WZ klienta ma sumę kilogramów i NIE ma
            # `kg_per_unit`, więc warunek po gramaturze wyceniałby ją za
            # sztukę (19 × 12,50 zamiast 420 kg × 12,50). Ta sama reguła,
            # co w `apply_wz_prices` — dwie różne rozjechałyby się przy
            # pierwszej poprawce.
            kg_linii = float(line.get("total_kg") or 0)
            base = kg_linii if kg_linii > 0 else qty
            value = round(float(base) * price, 2)
            line["price"] = round(price, 2)
            line["value"] = value
            # Stawka VAT jest cechą POZYCJI, nie dokumentu: jedno auto potrafi
            # wieźć wyrób (5 %) i pozycję opodatkowaną inaczej. Domyślną
            # podpowiada formularz z NIP-u nabywcy; tu tylko ją przenosimy.
            try:
                line["vat_rate"] = round(float(it.get("vat_rate") or 0), 2)
            except (TypeError, ValueError):
                line["vat_rate"] = 0.0
            total += value
        lines.append(line)
    return lines, round(total, 2)


def nazwa_wyrobu_na_wz(
    fg: Dict[str, Any],
    mode: str = "type_recipe",
    recipe_names: Optional[Dict[str, str]] = None,
    doc_names: Optional[Dict[str, str]] = None,
) -> str:
    """Nazwa pozycji WZ dla wiersza wyrobu gotowego.

    JEDNO miejsce dla ekranu i dla dokumentu. Formularz WZ składał tę nazwę
    po swojemu w przeglądarce (`zlozNazweWyrobu`) i kartoteki odbiorcy nie
    znał, więc biuro widziało „KEBAB MIX FUDI KIRMIZI 30kg", a wystawiony
    dokument — „MIX UDO/FILET 30kg". Papier był dobry, ekran kłamał, a biuro
    nie miało jak sprawdzić dokumentu przed wystawieniem (12.09.2026).

    RODZAJ nazwą dokumentową (proporcji składu „95/5" klientowi nie
    pokazujemy), RECEPTURA własną nazwą odbiorcy, gdy ją ma, tryb
    z kartoteki. Waga małym „kg" — zapis WZ.
    """
    baza = nazwa_u_odbiorcy(fg, doc_names, recipe_names, mode) or "Wyrób"
    kg = float(fg.get("kg_per_unit") or 0)
    return f"{baza} {_fmt_kg(kg)}kg" if kg > 0 else baza


def _nazwa_pozycji_recznej(
    s: Dict[str, Any],
    mode: str,
    recipe_names: Optional[Dict[str, str]],
    fg_rows: Optional[Dict[str, Dict[str, Any]]],
    doc_names: Optional[Dict[str, str]] = None,
) -> Any:
    """Nazwa pozycji ręcznego WZ — składana TU, nie w przeglądarce.

    Ręczny WZ był jedyną ścieżką, w której nazwę składał front
    (`WzNewPage` → `zlozNazweWyrobu(product_type_name, recipe_name)`), więc
    kartoteki odbiorcy nie widział w ogóle. Na produkcji dawało to tego
    samego dnia (4.09.2026, MATEUSZ STYRNIK, tryb „sam rodzaj") HDI
    „KEBAB UDO 80KG" obok WZ „KEBAB UDO 100% WROCŁAW 80kg" — dwa papiery
    z różnymi nazwami tego samego wyrobu.

    Tożsamość bierzemy z wiersza `finished_goods`, który ta pozycja za
    chwilę rozchoduje — backend zna ją lepiej niż przysłany napis.

    RODZAJ bierzemy NAZWĄ DOKUMENTOWĄ (`product_types.document_name`), tak
    jak pozostałe trzy buildery WZ i jak HDI: „KEBAB MIX 95/5" schodzi na
    papier jako „KEBAB MIX UDO/FILET", bo proporcji składu klientowi nie
    pokazujemy. Pierwsza wersja tej funkcji brała nazwę wewnętrzną i przez
    to FUDI dostawało na WZ „KEBAB MIX", a na HDI „MIX UDO/FILET".

    Zapis WAGI zostaje dotychczasowy dla WZ (małe „kg").

    Surowiec, mięso i uboczne zachowują nazwę z ekranu — kartoteka
    nazewnictwa opisuje wyrób gotowy, a ich w `finished_goods` nie ma.
    """
    if (s.get("stock_type") or "") != "fg":
        return s.get("name")
    fg = (fg_rows or {}).get(s.get("stock_id") or "")
    if not fg:
        return s.get("name")
    # Waga z wiersza magazynu, a gdy jej tam nie ma — z wyboru z ekranu.
    wiersz = dict(fg)
    if not wiersz.get("kg_per_unit"):
        wiersz["kg_per_unit"] = s.get("kg_per_unit")
    return nazwa_wyrobu_na_wz(wiersz, mode, recipe_names, doc_names)


def build_manual_wz_lines(
    selections: List[Dict[str, Any]],
    valued: bool,
    mode: str = "type_recipe",
    recipe_names: Optional[Dict[str, str]] = None,
    fg_rows: Optional[Dict[str, Dict[str, Any]]] = None,
    doc_names: Optional[Dict[str, str]] = None,
) -> Tuple[List[Dict[str, Any]], float]:
    """Mapuje wybór magazynu na pozycje WZ (reużywa build_wz_lines) i dokleja
    ślad magazynowy (stock_type/stock_id) do każdej pozycji.

    `mode`/`recipe_names` z kartoteki odbiorcy (`naming_context`),
    `fg_rows` = wiersze `finished_goods` po `stock_id` — patrz
    `_nazwa_pozycji_recznej`.
    """
    items = [
        {"name": _nazwa_pozycji_recznej(s, mode, recipe_names, fg_rows, doc_names),
         "qty": s.get("qty"), "unit": s.get("unit"),
         "price": s.get("price"), "batch_no": s.get("batch_no"),
         "kg_per_unit": s.get("kg_per_unit"), "vat_rate": s.get("vat_rate")}
        for s in (selections or [])
    ]
    lines, total = build_wz_lines(items, valued)
    for line, s in zip(lines, selections or []):
        line["stock_type"] = s.get("stock_type")
        line["stock_id"] = s.get("stock_id")
        # Surowiec wydawany w kg: waga na wydruku i w sumie kg dokumentu (jak
        # pozycja dopisana do WM). Wartość bez zmian — baza i tak = qty.
        if s.get("stock_type") in SUROWIEC and (line.get("unit") or "kg") == "kg" and not line.get("total_kg"):
            line["total_kg"] = line["qty"]
        # Pojemniki (E2) — informacyjnie na dokumencie i do HDI surowca.
        try:
            cont = int(s.get("containers") or 0)
        except (TypeError, ValueError):
            cont = 0
        if cont > 0:
            line["containers"] = cont
        if s.get("production_date"):
            line["production_date"] = str(s["production_date"])[:10]
    return lines, total


def build_goods_wz_lines(
    goods_with_counts: List[Dict[str, Any]],
    mode: str = "type_recipe",
    recipe_names: Optional[Dict[str, str]] = None,
    doc_names: Optional[Dict[str, str]] = None,
) -> List[Dict[str, Any]]:
    """Pozycje WZ z wydania po twardym linku sztuka→wyrób: jedna linia per
    finished_goods. batch_no = pełna partia WYROBU (format "ddmmrr partia",
    jak na etykiecie i HDI). kg_per_unit/total_kg dołączone, żeby późniejsze
    uzupełnienie cen liczyło ZA KG (apply_wz_prices). Bez cen (WZ wstępny).

    `recipe_id` na linii jest OBOWIĄZKOWE, choć nazwa pozycji go nie
    potrzebuje: `loading_service.verify_wz_against_loaded` porównuje dokument
    z zawartością auta po kluczu (receptura, waga sztuki, partia), a klucz
    załadunku recepturę ZAWSZE niesie. Bez tego pola klucze nie mają jak się
    spotkać i KAŻDY poprawny załadunek wychodził jako „ROZJAZD z dokumentem
    WZ" — z pozycjami zdublowanymi na dwie (doc 10/loaded 0 obok doc
    0/loaded 10). Od podziału wysyłki dotyczy to każdej wysyłki z dokumentem
    WM (review końcowy, C1, 2026-09-11).

    goods_with_counts: [{"goods": wiersz finished_goods, "count": szt}]
    """
    lines: List[Dict[str, Any]] = []
    for g in goods_with_counts or []:
        fg = g.get("goods") or {}
        count = int(g.get("count") or 0)
        kgpu = float(fg.get("kg_per_unit") or 0)
        line: Dict[str, Any] = {
            "name": (nazwa_u_odbiorcy(fg, doc_names, recipe_names, mode) or "Kebab")
                + tuleja_suffix(fg.get("packaging_name")),
            "qty": count,
            "unit": "szt",
            "batch_no": fg.get("batch_no"),
            "price": None,
            "value": None,
            "stock_type": "fg",
            "stock_id": fg.get("id"),
            "recipe_id": fg.get("recipe_id"),
        }
        if kgpu > 0:
            line["kg_per_unit"] = round(kgpu, 3)
            line["total_kg"] = round(count * kgpu, 3)
        lines.append(line)
    lines.sort(key=lambda l: (l["name"], l["batch_no"] or ""))
    return lines


def _fmt_qty(v: float) -> str:
    """5.0 → '5', 2.5 → '2,5'. Bez zbędnych zer — to idzie na pasek."""
    return f"{float(v):.3f}".rstrip("0").rstrip(".").replace(".", ",") or "0"


def _fmt_price(v: float) -> str:
    """Kwoty całkowite bez groszy ('7 zł'), ułamkowe z dwoma ('11,20 zł')."""
    f = float(v)
    s = f"{f:.0f}" if abs(f - round(f)) < 0.005 else f"{f:.2f}"
    return s.replace(".", ",")


#: Ile pozycji zmieści się w opisie, zanim pasek zacznie się rozjeżdżać.
_DEDUCTION_DESC_MAX_LINES = 2


def deduction_description_from_lines(lines: List[Dict[str, Any]]) -> str:
    """Opis potrącenia dla pracownika: asortyment, ilość i cena.

    Numer WZ nic pracownikowi nie mówi — na pasku ma zobaczyć, za co
    potrącono („Ćwiartka z kurczaka 5 kg × 7 zł"). Podstawa ilości musi
    zgadzać się z tą, po której policzono kwotę: wyroby gotowe idą
    w sztukach, ale wyceniane są ZA KG (total_kg), więc pokazujemy kg.
    """
    parts: List[str] = []
    for l in lines or []:
        name = (l.get("name") or "").strip()
        if not name:
            continue
        total_kg = l.get("total_kg")
        if total_kg:
            qty, unit = float(total_kg), "kg"
        else:
            qty, unit = float(l.get("qty") or 0), (l.get("unit") or "szt")
        price = l.get("price")
        piece = f"{name} {_fmt_qty(qty)} {unit}"
        if price:
            piece += f" × {_fmt_price(price)} zł"
        parts.append(piece)

    if not parts:
        return ""
    if len(parts) > _DEDUCTION_DESC_MAX_LINES:
        shown = parts[:_DEDUCTION_DESC_MAX_LINES]
        return ", ".join(shown) + f" +{len(parts) - len(shown)} poz."
    return ", ".join(parts)


def is_foreign_nip(nip: Optional[str]) -> bool:
    """Klient zagraniczny, gdy NIP zaczyna się od dwóch liter różnych od 'PL'
    (np. DE, SK, AT). Czyste cyfry lub 'PL…' = krajowy. Puste = krajowy."""
    s = (nip or "").strip().upper()
    if len(s) < 2:
        return False
    prefix = s[:2]
    return prefix.isalpha() and prefix != "PL"


def should_reuse(existing: Optional[Dict], source_id: Optional[str]) -> bool:
    """WZ jest idempotentny per źródło: istniejący dokument dla danego
    (source_type, source_id) zwracamy ponownie. WZ ręczny (brak source_id)
    zawsze tworzy nowy dokument.

    ANULOWANY dokument kandydatem nie jest: wyszedł z serii („ANUL WZ/…"),
    oddał numer do puli i nic już nie wydaje. Po cofnięciu pomyłkowego wydania
    „Wystaw WZ" przerzucało biuro na ten trup zamiast wystawić nowy dokument,
    więc zamówienia nie dało się ani wydać, ani domknąć (ISSA, 28.08.2026)."""
    if (existing or {}).get("status") == "anulowany":
        return False
    return bool(existing) and bool((source_id or "").strip())


def _seller_block() -> Dict[str, Any]:
    co = get_company()
    addr = f"{co.get('address','')}, {co.get('postal_code','')} {co.get('city','')}".strip(", ")
    return {
        "name": co.get("name", ""),
        "address": addr,
        "nip": co.get("nip", ""),
        "email": co.get("email", ""),
    }


def _container_partner_for_buyer(conn, buyer: Dict[str, Any]) -> Optional[str]:
    """Partner pojemnikowy dla odbiorcy WZ: po kartotece klienta, gdy WZ
    wystawiono z listy, inaczej po NIP z nagłówka dokumentu (ręczne WZ
    podaje samego kupującego, bez id)."""
    cid = buyer.get("clientId") or buyer.get("client_id")
    if cid:
        return resolve_partner(conn, "client", str(cid))
    nip = normalize_nip(buyer.get("nip"))
    name = (buyer.get("name") or "").strip()
    if not nip and not name:
        return None
    return resolve_partner_by_nip(conn, nip, name, buyer.get("address") or "")


def _wz_container_targets(
    lines: List[Dict[str, Any]], pallets_h1, pallets_other,
    containers_total: Optional[int] = None,
    pallets_other_kind: Optional[str] = None,
) -> Dict[str, int]:
    """Nośniki wydane tym WZ-etem, ze znakiem UJEMNYM — jadą OD NAS.

    `containers_total` to liczba wpisana przez operatora na dokumencie i ma
    PIERWSZEŃSTWO przed sumą z pozycji — także gdy wynosi 0. Wcześniej pole
    sterowało tylko drukiem, a saldo brało sumę z pozycji: operator wpisywał
    0, a saldo i tak schodziło o 1741 (prod 2026-07-30).
    """
    if containers_total is not None:
        e2 = int(containers_total)
    else:
        e2 = 0
        for line in lines or []:
            try:
                e2 += int(line.get("containers") or 0)
            except (TypeError, ValueError):
                continue
    # Rodzaj z listy („siatka E1", „europaleta"…) ma własne saldo.
    other_asset = (pallets_other_kind if pallets_other_kind in ASSET_TYPES
                   else "pallet_other")
    return {"e2": -e2, "pallet_h1": -int(pallets_h1 or 0),
            other_asset: -int(pallets_other or 0)}


def _rebook_wz_containers(conn, wz_id: str, *, zero: bool = False) -> None:
    """Przelicza ruchy nośników dokumentu z jego AKTUALNYCH pozycji.
    zero=True → doprowadza wszystkie nośniki do 0 (anulowanie).

    Wołane po każdej zmianie pozycji, bo księgowanie jest różnicowe —
    ustawiamy stan docelowy, a book_assets dopisuje samą różnicę.

    TYLKO WZ ręczne: update_wz_lines i cancel_wz odrzucają dokumenty
    niereczne, więc ruch z WZ zamówieniowego nie dałby się ani skorygować,
    ani cofnąć.
    """
    row = cx_query_one(
        conn,
        "SELECT buyer_name, buyer_address, buyer_nip, lines, pallets_h1, pallets_other, "
        "       containers_total, pallets_other_kind, release_date, issued_date, number "
        "FROM wz_documents WHERE id=%s", (wz_id,))
    if not row:
        return
    partner_id = _container_partner_for_buyer(conn, {
        "name": row.get("buyer_name"), "address": row.get("buyer_address"),
        "nip": row.get("buyer_nip")})
    if not partner_id:
        return
    lines = row.get("lines")
    if not isinstance(lines, list):
        lines = json.loads(lines or "[]")
    targets = ({} if zero
               else _wz_container_targets(lines, row.get("pallets_h1"),
                                          row.get("pallets_other"),
                                          row.get("containers_total"),
                                          row.get("pallets_other_kind")))
    book_assets(
        conn, partner_id=partner_id, source_type="wz", source_id=wz_id, targets=targets,
        movement_date=str(row.get("release_date") or row.get("issued_date") or date.today())[:10],
        note=f"WZ {row.get('number') or ''}".strip())


def _nazwa_nabywcy_cx(conn, nazwa: Optional[str]) -> str:
    """Nazwa nabywcy na WZ: dokładnie jak w kartotece, a spoza niej — wielkimi literami.

    Saldo i pokrycie zamówień dopasowują WZ do klienta po nazwie, więc zapis
    nie może się różnić od kartoteki nawet wielkością liter."""
    row = cx_query_one(conn, "SELECT name FROM clients WHERE upper(name) = upper(%s) "
                             "ORDER BY (name = %s) DESC, id LIMIT 1", ((nazwa or "").strip(), nazwa or ""))
    return (row or {}).get("name") or nazwa_klienta(nazwa)


def _insert_wz(conn, *, source_type, source_id, seller, buyer, valued, lines,
               total, place, issued, released, notes,
               currency: str = "PLN", eur_rate: Optional[float] = None,
               pallets_h1: int = 0, pallets_other: int = 0,
               containers_total: Optional[int] = None,
               pallets_other_kind: Optional[str] = None,
               series: str = "WZ",
               split_scope: Optional[str] = None) -> str:
    """Wstaw dokument WZ w trwającej transakcji, nadaj numer WZ/NN/MM/RR
    (albo WM/NN/MM/RR, gdy series="WM"). Zwraca id.

    pallets_h1/pallets_other są na POZIOMIE DOKUMENTU — transport wiezie N palet
    łącznie, nie N palet na każdą pozycję (pojemniki zostają na pozycjach).

    series="WM" to WZ wewnętrzny na CAŁOŚĆ dostawy (zostaje w biurze, gdy
    klient bierze część na fakturę) — ma własny, niezależny licznik.

    split_scope znakuje dokument POCHODZĄCY Z PODZIAŁU wysyłki —
    "calosc" (WM) albo "wz_klienta" (WZ na część niefakturowaną).
    Domyślnie None: `doc_series` + `source_id` same NIE wystarczają do
    odróżnienia dokumentu podziału od zwykłego WZ — `create_wz_from_order`
    zapisuje DOKŁADNIE tę samą parę (doc_series='WZ', source_type='order',
    source_id=order_id). `split_documents_service._istniejacy()` filtruje
    właśnie po tej kolumnie, żeby nie pomylić jednego z drugim.
    """
    today = date.today()
    ym = today.strftime("%y%m")  # RRMM
    seq = _alokuj_seq_cx(conn, ym, series)
    number = format_wz_number(seq, ym, series)
    wid = cuid()
    cx_execute_returning(
        conn,
        """INSERT INTO wz_documents
           (id, number, seq, year_month, source_type, source_id, seller,
            buyer_name, buyer_address, buyer_nip, valued, lines, total_value,
            place, issued_date, release_date, status, notes, currency, eur_rate,
            pallets_h1, pallets_other, containers_total, pallets_other_kind,
            doc_series, split_scope, created_at)
           VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,'wstepny',%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
           RETURNING id""",
        (wid, number, seq, ym, source_type, source_id, json.dumps(seller),
         _nazwa_nabywcy_cx(conn, buyer.get("name")), buyer.get("address"), buyer.get("nip"), valued,
         json.dumps(lines), total, place, issued, released, notes,
         (currency or "PLN").upper(), eur_rate,
         int(pallets_h1 or 0), int(pallets_other or 0),
         None if containers_total is None else int(containers_total),
         pallets_other_kind or None, series, split_scope, now_iso()),
    )
    logger.info("wz.generated", extra={"wz_id": wid, "wz_number": number, "doc_series": series,
                                       "split_scope": split_scope})
    return wid


#: Wyjście z sytuacji — JEDNO zdanie dla wszystkich ścieżek, które blokuje
#: wystawiony podział: zwykły WZ (tutaj) oraz zmiana i czyszczenie podziału
#: (`order_split_service`). Biuro ma czytać wszędzie dokładnie to samo.
KOMUNIKAT_ANULUJ_PODZIAL = (
    "najpierw anuluj dokumenty podziału (przycisk „Anuluj podział” na zamówieniu)")

#: Jeden tekst dla wszystkich ścieżek odmowy — biuro ma czytać to samo
#: zdanie niezależnie od tego, którym przyciskiem trafiło na blokadę.
_KOMUNIKAT_PODZIAL = (
    "Zamówienie ma już dokumenty z podziału na fakturę ({numer}) — nie wystawiaj "
    "do niego zwykłego WZ, bo towar zszedłby ze stanu drugi raz. Komplet dokumentów "
    "wystawia się na ekranie podziału; żeby wrócić do zwykłego WZ, "
    + KOMUNIKAT_ANULUJ_PODZIAL + ".")


def _dokument_podzialu_cx(conn, order_id: str) -> Optional[Dict[str, Any]]:
    """Dokument z PODZIAŁU wysyłki (WM na całość albo WZ klienta) dla tego
    zamówienia — cokolwiek z ustawionym `split_scope` i nieanulowane."""
    return cx_query_one(
        conn,
        "SELECT id, number FROM wz_documents WHERE source_type='order' AND source_id=%s "
        "AND split_scope IS NOT NULL AND COALESCE(status,'')<>'anulowany' "
        "ORDER BY created_at LIMIT 1",
        (order_id,),
    )


_KOMUNIKAT_USLUGA = (
    "Zamówienie ma pozycje usługowe — towar usługobiorcy nie może wejść na zwykłą "
    "WZ. Dokumenty (WM, WZ na sprzedaż, HDI własne i HDI usługa) wystaw w Papierach "
    "kursu po załadunku.")


def _odmow_gdy_zamowienie_ma_usluge(order_id: Optional[str], conn=None) -> None:
    """Zwykła WZ z zamówienia (stara ścieżka i ręczna WZ z podpowiedzi) zna
    tylko „cały towar na jeden dokument" — wpisałaby kurczak usługobiorcy na
    WZ dla klienta. Zamówienie z usługą idzie wyłącznie kompletem z kursu."""
    if not (order_id or "").strip():
        return
    sql = "SELECT 1 FROM client_order_lines WHERE order_id=%s AND usluga LIMIT 1"
    jest = cx_query_one(conn, sql, (order_id,)) if conn is not None else query_one(sql, (order_id,))
    if jest:
        raise HTTPException(400, _KOMUNIKAT_USLUGA)


def _odmow_gdy_zamowienie_ma_podzial_bez_conn(order_id: Optional[str]) -> None:
    """Ten sam guard dla ścieżek, które jeszcze nie otworzyły transakcji —
    formularz WZ pyta o podpowiedzi (`picks_from_order`) ZANIM cokolwiek
    zapisze. Lepiej powiedzieć biuru „to zamówienie ma podział" przy
    otwieraniu ekranu niż po wypełnieniu całego dokumentu."""
    if not (order_id or "").strip():
        return
    _odmow_gdy_zamowienie_ma_usluge(order_id)
    podzial = query_one(
        "SELECT id, number FROM wz_documents WHERE source_type='order' AND source_id=%s "
        "AND split_scope IS NOT NULL AND COALESCE(status,'')<>'anulowany' "
        "ORDER BY created_at LIMIT 1",
        (order_id,))
    if podzial:
        raise HTTPException(400, _KOMUNIKAT_PODZIAL.format(numer=podzial["number"]))


def _odmow_gdy_zamowienie_ma_podzial(conn, order_id: Optional[str]) -> None:
    """Druga połowa guardu z `split_documents_service._odmow_jesli_koliduje`.

    Tamten broni jednej strony: zamówienie ze zwykłym WZ nie dostanie podziału.
    Bez tej — zamówienie po podziale nadal przyjmowało stare „Wystaw WZ".
    Zanim zapytania o „istniejący WZ" zawężono o `doc_series`/`split_scope`
    (fix round 3), stara ścieżka trafiała PRZYPADKIEM na dokument WM i kończyła
    się wcześnie, więc szkody nie robiła. Po zawężeniu nie znajduje już nic,
    wchodzi w pełne budowanie linii z `production_plan_lines.qty_done` (liczone
    bez wiedzy o tym, co WM już wysłał) i realnie zdejmuje stan DRUGI RAZ —
    z zapasu „na magazyn", jeśli partie ostemplowane zamówieniem są puste
    (re-review Task 4, fix round 3, 2026-09-10).

    Odmowa, nie ostrzeżenie z przepuszczeniem: drugi rozchód wymaga ręcznej
    korekty stanów, a odmowa jest w pełni odwracalna."""
    if not (order_id or "").strip():
        return
    _odmow_gdy_zamowienie_ma_usluge(order_id, conn)
    podzial = _dokument_podzialu_cx(conn, order_id)
    if podzial:
        raise HTTPException(400, _KOMUNIKAT_PODZIAL.format(numer=podzial["number"]))


def generate_wz(
    source_type: Optional[str],
    source_id: Optional[str],
    buyer: Dict[str, Any],
    items: List[Dict[str, Any]],
    valued: bool = True,
    place: Optional[str] = None,
    issued_date: Optional[str] = None,
    release_date: Optional[str] = None,
    notes: str = "",
) -> Dict[str, Any]:
    if not items:
        raise HTTPException(400, "WZ wymaga co najmniej jednej pozycji")

    lines, total = build_wz_lines(items, valued)
    co = get_company()
    today = date.today()
    issued = issued_date or today.isoformat()
    released = release_date or issued
    place_val = place or co.get("city") or ""
    seller = _seller_block()

    with transaction() as conn:
        if (source_type or "") == "order":
            _odmow_gdy_zamowienie_ma_podzial(conn, source_id)
        existing = None
        if (source_id or "").strip():
            # Samo zawężenie co w `create_wz_from_order`: dokument z podziału
            # wysyłki (WM/WZ klienta) nie jest kandydatem na zwykły WZ tego
            # źródła — inny source_type niż 'order' nigdy nie ma split_scope
            # ustawionego, więc filtr jest dla nich no-opem (review Task 4,
            # fix round 3, 2026-09-10).
            existing = cx_query_one(
                conn,
                "SELECT * FROM wz_documents WHERE source_type=%s AND source_id=%s "
                "AND COALESCE(doc_series,'WZ')='WZ' AND split_scope IS NULL "
                "ORDER BY created_at LIMIT 1",
                (source_type, source_id),
            )
        if should_reuse(existing, source_id):
            if source_type == "order":
                # Historical paper is immutable; arbitrary form rows must not
                # replace the quantities of an order shipment.
                return get_wz(existing["id"])
            if existing["status"] == "wstepny":
                cx_execute_returning(
                    conn,
                    """UPDATE wz_documents SET buyer_name=%s, buyer_address=%s,
                       buyer_nip=%s, valued=%s, lines=%s, total_value=%s, place=%s,
                       issued_date=%s, release_date=%s, notes=%s WHERE id=%s RETURNING id""",
                    (_nazwa_nabywcy_cx(conn, buyer.get("name")), buyer.get("address"), buyer.get("nip"),
                     valued, json.dumps(lines), total, place_val, issued, released,
                     notes, existing["id"]),
                )
            logger.info("wz.reused", extra={"wz_id": existing["id"], "number": existing["number"]})
            return get_wz(existing["id"])

        if source_type == "order":
            raise HTTPException(409, "Dokumenty zamówienia wystaw z potwierdzonego kursu — ręczne pozycje nie potwierdzają załadunku.")
        wid = _insert_wz(
            conn, source_type=source_type, source_id=source_id, seller=seller,
            buyer=buyer, valued=valued, lines=lines, total=total, place=place_val,
            issued=issued, released=released, notes=notes)
    return get_wz(wid)


def zdejmij_stempel_obcej_sprzedazy(conn, fg_id: str, stempel: str, nabywca: str) -> bool:
    """Sprzedaż wyrobu jednego klienta KOMUŚ INNEMU zdejmuje przypisanie
    do zamówienia.

    Wyrób ostemplowany zamówieniem jest dowodem „to pojechało na nie" — po nim
    dokumenty (HDI/CMR) wykazują sztuki, których nie ma już na stanie. Gdy
    towar poszedł innemu nabywcy, właściciel zamówienia go NIE dostał i nadal
    na niego czeka (TRUVA, 26.08.2026: 30 szt. 95/5 pojechało do innej firmy
    i weszłoby jej na HDI).

    Nabywcę rozpoznajemy w kartotece — nazwa pełna albo handlowa. Nabywcy
    spoza kartoteki nie umiemy przypisać, więc stempla nie ruszamy.
    """
    stempel = (stempel or "").strip()
    nabywca = (nabywca or "").strip()
    if not stempel or not nabywca:
        return False
    wiersz = cx_query_one(
        conn,
        """
        SELECT (SELECT c.id FROM clients c
                WHERE c.name = %s OR c.display_name = %s
                ORDER BY (c.name = %s) DESC LIMIT 1) AS kupujacy,
               (SELECT o.client_id FROM client_orders o WHERE o.order_no = %s
                ORDER BY o.created_at LIMIT 1) AS wlasciciel
        """,
        (nabywca, nabywca, nabywca, stempel),
    )
    kupujacy = (wiersz or {}).get("kupujacy")
    wlasciciel = (wiersz or {}).get("wlasciciel")
    if not kupujacy or not wlasciciel or kupujacy == wlasciciel:
        return False
    cx_execute(conn, "UPDATE finished_goods SET client_order_no=NULL WHERE id=%s", (fg_id,))
    logger.info("wz.stempel.zdjety", extra={"fg_id": fg_id, "order_no": stempel})
    return True


#: Magazyny surowca, z których WZ/WM może wydać pozycję (nie wyrób gotowy).
SUROWIEC = ("raw", "meat", "byproduct")


def linie_wyrobu(lines: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Linie wyrobu gotowego. Pozycje dodatkowe (z ręki, surowiec dopisany do
    yapraku) nie jadą na paletach i nie są w zamówieniu — załadunek, rozpis
    palet, pokrycie kursu i łańcuch ilości ich nie widzą. Stare linie bez
    `stock_type` to wyrób."""
    return [l for l in lines or [] if (l.get("stock_type") or "fg") == "fg"]


def stempluj_daty_surowca(lines: List[Dict[str, Any]]) -> None:
    """Daty uboju/ważności partii na liniach surowca — snapshot w chwili
    wystawienia (tabela HDI na dokumencie)."""
    nos = sorted({raw_batch_no_from_lot(str(l.get("batch_no") or "")) for l in lines
                  if l.get("batch_no") and l.get("stock_type") in ("raw", "meat", "byproduct")})
    if nos:
        dates = {r["internal_batch_no"]: r for r in query_all(
            "SELECT internal_batch_no, slaughter_date, expiry_date FROM raw_batches "
            "WHERE internal_batch_no = ANY(%s)", (nos,))}
        for l in lines:
            d = dates.get(raw_batch_no_from_lot(str(l.get("batch_no") or "")))
            if d and l.get("stock_type") in ("raw", "meat", "byproduct"):
                l["slaughter_date"] = str(d.get("slaughter_date") or "")[:10] or None
                l["expiry_date"] = str(d.get("expiry_date") or "")[:10] or None


def _uboczne_partii_cx(conn, sid: str) -> List[Dict[str, Any]]:
    """Wszystkie ważenia tej samej partii i rodzaju co lot `sid` (wskazany pierwszy).

    Hala waży kości i grzbiety pojedynczo, ale magazyn i dokumenty widzą
    partię: pozycja WZ wskazuje jeden lot, a rozchód idzie z całej partii.
    """
    lot = cx_query_one(conn, "SELECT raw_batch_id, raw_batch_no, kind FROM byproduct_lots WHERE id=%s", (sid,))
    if not lot:
        raise HTTPException(400, "Pozycja magazynowa nie istnieje")
    return cx_query_all(
        conn,
        "SELECT id, raw_batch_no, kind, kg, containers_available, status FROM byproduct_lots "
        "WHERE kind=%s AND raw_batch_id IS NOT DISTINCT FROM %s AND raw_batch_no IS NOT DISTINCT FROM %s "
        "ORDER BY (id=%s) DESC, created_at, id FOR UPDATE",
        (lot["kind"], lot["raw_batch_id"], lot["raw_batch_no"], sid))


def _pojemniki_ubocznych_cx(conn, sid: str, ile: int) -> None:
    """Żywy licznik pojemników partii: `ile` > 0 zabrane, < 0 oddane."""
    loty = [l for l in _uboczne_partii_cx(conn, sid) if l.get("containers_available") is not None]
    if ile < 0:
        cel = next((l for l in loty if l["status"] == "open"), loty[0] if loty else None)
        if cel:
            cx_execute(conn, "UPDATE byproduct_lots SET containers_available=containers_available+%s WHERE id=%s",
                       (-ile, cel["id"]))
        return
    # Najpierw z ważeń wydanych w całości, potem z tych, które zostają.
    for l in sorted(loty, key=lambda x: x["status"] == "open"):
        n = min(ile, int(l["containers_available"] or 0))
        if n > 0:
            cx_execute(conn, "UPDATE byproduct_lots SET containers_available=containers_available-%s WHERE id=%s",
                       (n, l["id"]))
            ile -= n


def _wydaj_uboczne_cx(conn, wz_id: str, sid: str, qty: float) -> Dict[str, Any]:
    """Rozchód kg z całej partii, ważenie po ważeniu. Zwraca wskazany lot."""
    loty = _uboczne_partii_cx(conn, sid)
    otwarte = [l for l in loty if l["status"] == "open" and float(l["kg"] or 0) > 0]
    avail = round(sum(float(l["kg"]) for l in otwarte), 3)
    if avail + 1e-6 < qty:
        what = "grzbietów" if loty[0]["kind"] == "backs" else "kości"
        raise HTTPException(
            400, f"Za mało {what} (partia {loty[0]['raw_batch_no']}): jest {avail:g} kg, potrzeba {qty:g}")
    zostalo = qty
    for l in otwarte:
        kg = round(min(zostalo, float(l["kg"])), 3)
        if kg <= 0:
            break
        # Lot wydany w całości → status 'shipped' (nie trafi do utylizacji).
        cx_execute(
            conn,
            "UPDATE byproduct_lots SET kg=GREATEST(0, kg-%s), "
            "status=CASE WHEN kg-%s <= 0.001 THEN 'shipped' ELSE status END WHERE id=%s",
            (kg, kg, l["id"]))
        create_stock_movement(
            conn, product_type="byproduct", batch_id=l["id"], qty=kg,
            movement_type="OUT", source_type="wz", source_id=wz_id)
        zostalo = round(zostalo - kg, 3)
    return loty[0]


def _zwroc_uboczne_cx(conn, wz_id: str, sid: str, qty: float) -> None:
    """Zwrot kg na te ważenia, z których zeszły na ten dokument (wg ruchów)."""
    loty = _uboczne_partii_cx(conn, sid)
    wydane = {r["batch_id"]: -float(r["qty"] or 0) for r in cx_query_all(
        conn,
        "SELECT batch_id, SUM(qty) AS qty FROM stock_movements WHERE product_type='byproduct' "
        "AND source_type='wz' AND source_id=%s AND batch_id = ANY(%s) GROUP BY batch_id",
        (wz_id, [l["id"] for l in loty]))}
    podzial: Dict[str, float] = {}
    for l in reversed(loty):
        kg = round(min(qty, max(0.0, wydane.get(l["id"], 0.0))), 3)
        if kg > 0:
            podzial[l["id"]] = kg
            qty = round(qty - kg, 3)
    if qty > 0.0005:        # dokument bez pełnego śladu w ruchach
        podzial[sid] = round(podzial.get(sid, 0.0) + qty, 3)
    for lid, kg in podzial.items():
        cx_execute(conn, "UPDATE byproduct_lots SET kg=kg+%s, status='open' WHERE id=%s", (kg, lid))
        create_stock_movement(
            conn, product_type="byproduct", batch_id=lid, qty=kg,
            movement_type="CANCEL", source_type="wz", source_id=wz_id)


def wydaj_surowiec(conn, wz_id: str, sel: Dict[str, Any]) -> Dict[str, Any]:
    """Rozchód jednej pozycji surowca na dokument `wz_id` (raw/meat/byproduct):
    kontrola wolnego stanu, zdjęcie stanu i ruch OUT. Zwraca pola do linii.
    Wspólne dla ręcznej WZ i pozycji dopisywanych do WZ/WM z kursu."""
    stype = sel.get("stock_type")
    sid = sel.get("stock_id")
    qty = float(sel.get("qty") or 0)
    if qty <= 0:
        raise HTTPException(400, "Ilość pozycji musi być > 0")
    if stype == "raw":
        row = cx_query_one(
            conn,
            "SELECT id, internal_batch_no, kg_available FROM raw_batches WHERE id=%s FOR UPDATE",
            (sid,))
        if not row:
            raise HTTPException(400, "Pozycja magazynowa nie istnieje")
        avail = float(row.get("kg_available") or 0)
        if avail + 1e-6 < qty:
            raise HTTPException(
                400, f"Za mało surowca (partia {row.get('internal_batch_no')}): jest {avail} kg, potrzeba {qty}")
        cx_execute(
            conn,
            "UPDATE raw_batches SET kg_available=GREATEST(0, kg_available-%s) WHERE id=%s",
            (qty, sid))
        create_stock_movement(
            conn, product_type="raw", batch_id=sid, qty=qty,
            movement_type="OUT", source_type="wz", source_id=wz_id)
    elif stype == "meat":
        row = cx_query_one(
            conn,
            "SELECT id, lot_no, kg_available FROM meat_stock WHERE id=%s FOR UPDATE",
            (sid,))
        if not row:
            raise HTTPException(400, "Pozycja magazynowa nie istnieje")
        avail = float(row.get("kg_available") or 0)
        # Mięso przygotowane do masowania nie jest towarem: albo leży
        # zważone na palecie, albo stoi w masownicy. Patrz
        # `kg_zablokowane_dla_masowni`.
        zablokowane = kg_zablokowane_dla_masowni(sid, conn)
        na_sprzedaz = max(0.0, avail - zablokowane)
        if na_sprzedaz + 1e-6 < qty:
            powod = (f" ({zablokowane:.0f} kg jest w masowni — na paletach "
                     f"albo w masownicy)") if zablokowane > 0 else ""
            raise HTTPException(
                400,
                f"Za mało mięsa (partia {row.get('lot_no')}): do wydania "
                f"{na_sprzedaz:.0f} kg, potrzeba {qty}{powod}")
        # Ruch PRZED zdjęciem stanu — walidacja OUT w create_stock_movement
        # czyta kg_available z bazy; po dekremencie widziałaby stan już
        # pomniejszony i odrzucała wydania > połowy lotu ("przekracza 0.0").
        create_stock_movement(
            conn, product_type="meat", batch_id=sid, qty=qty,
            movement_type="OUT", source_type="wz", source_id=wz_id)
        cx_execute(
            conn,
            "UPDATE meat_stock SET kg_available=GREATEST(0, kg_available-%s) WHERE id=%s",
            (qty, sid))

    elif stype == "byproduct":
        row = _wydaj_uboczne_cx(conn, wz_id, sid, qty)
        # Pojemniki fizycznie zabrane przez kierowcę — licznik na
        # magazynie schodzi RAZEM z kg (kierowca bierze 1 pojemnik
        # z partii 408 → 59 → 58), nie tylko kosmetycznie na WZ.
        try:
            cont_taken = int(sel.get("containers") or 0)
        except (TypeError, ValueError):
            cont_taken = 0
        if cont_taken > 0:
            _pojemniki_ubocznych_cx(conn, sid, cont_taken)

    else:
        raise HTTPException(400, f"Nieznany typ magazynu: {stype}")
    partia = row.get("internal_batch_no") or row.get("lot_no") or row.get("raw_batch_no")
    return {"stock_type": stype, "stock_id": sid, "batch_no": partia}


def zwroc_surowiec(conn, wz_id: str, line: Dict[str, Any], qty: Optional[float] = None) -> None:
    """Zwrot pozycji surowca z dokumentu `wz_id` na stan (ruch CANCEL);
    `qty` domyślnie cała ilość linii. Lot ubocznych wraca do 'open'."""
    stype, sid = line.get("stock_type"), line.get("stock_id")
    qty = float(line.get("qty") or 0) if qty is None else float(qty)
    if stype not in SUROWIEC or not sid or qty <= 0:
        return
    if stype == "raw":
        cx_execute(conn, "UPDATE raw_batches SET kg_available=kg_available+%s WHERE id=%s", (qty, sid))
        create_stock_movement(
            conn, product_type="raw", batch_id=sid, qty=qty,
            movement_type="CANCEL", source_type="wz", source_id=wz_id)
    elif stype == "meat":
        cx_execute(conn, "UPDATE meat_stock SET kg_available=kg_available+%s WHERE id=%s", (qty, sid))
        create_stock_movement(
            conn, product_type="meat", batch_id=sid, qty=qty,
            movement_type="CANCEL", source_type="wz", source_id=wz_id)
    elif stype == "byproduct":
        _zwroc_uboczne_cx(conn, wz_id, sid, qty)
        cont = int(line.get("containers") or 0)
        if cont > 0:
            _pojemniki_ubocznych_cx(conn, sid, -cont)


def _odmow_wz_na_pracownika(buyer: Dict[str, Any]) -> None:
    """WZ bez potrącenia na nazwisko pracownika wpadłby do Rozrachunków jako dług odbiorcy."""
    from app.services.workers_service import match_worker_by_name
    nazwa = (buyer.get("name") or "").strip()
    if not nazwa or not match_worker_by_name(nazwa, buyer.get("nip") or ""):
        return
    if query_one("SELECT 1 AS x FROM clients WHERE upper(btrim(name))=upper(%s) OR upper(btrim(display_name))=upper(%s)", (nazwa, nazwa)):
        return
    raise HTTPException(409, f"{nazwa} to pracownik. Zakup pracownika wychodzi na WM i schodzi z wypłaty. "
                             "Wystaw go w PROTRIMIE: Wypłaty → Zakup pracownika, albo wpisz ceny do potrącenia.")


NARZUT_PRACOWNICZY = 1.0


def ceny_pracownicze() -> Dict[str, Any]:
    """Domyślna cena dla pracownika: zakup TEJ partii + 1 zł za kg (właściciel 28.12.2026).

    Mięso z rozbioru nie ma ceny zakupu, więc liczy się koszt mięsa z tej partii. Kości, grzbiety
    i wyrób gotowy nie mają żadnej z nich: podpowiadamy ostatnią cenę pracowniczą (`ostatnie`)."""
    from app.services.stan_surowca_service import ceny_zakupu
    partie = {k: {"zakup": round(c, 2), "cena": round(c + NARZUT_PRACOWNICZY, 2)}
              for k, c in ceny_zakupu().items()}
    ostatnie = {r["name"]: float(r["price"]) for r in query_all(
        "SELECT DISTINCT ON (l->>'name') l->>'name' AS name, (l->>'price')::numeric AS price "
        "FROM worker_deductions d JOIN wz_documents w ON d.source_type='wz' AND w.id=d.source_id "
        "CROSS JOIN LATERAL jsonb_array_elements(w.lines::jsonb) l "
        "WHERE w.currency='PLN' AND (l->>'price')::numeric > 0 "
        "AND l->>'stock_type' IN ('byproduct','fg') "
        "ORDER BY l->>'name', w.created_at DESC")}
    return {"partie": partie, "ostatnie": ostatnie}


def create_manual_wz(
    buyer: Dict[str, Any],
    selections: List[Dict[str, Any]],
    valued: bool = True,
    place: Optional[str] = None,
    issued_date: Optional[str] = None,
    release_date: Optional[str] = None,
    notes: str = "",
    currency: str = "PLN",
    eur_rate: Optional[float] = None,
    pallets_h1: int = 0,
    pallets_other: int = 0,
    containers_total: Optional[int] = None,
    order_id: Optional[str] = None,
    pallets_other_kind: Optional[str] = None,
    payroll_deduction: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Ręczny WZ ze sprzedaży z magazynu. Atomowo: dokument WZ + rozchód
    (FG: szt, surowiec: kg). Brak stanu → 400 + rollback całości.

    currency: 'PLN' lub 'EUR'; przy EUR eur_rate = kurs średni NBP użyty
    do wyceny (zapisywany na dokumencie dla rozliczeń).

    payroll_deduction: {"workerId", "amount"} — zakup pracownika na własny
    użytek. Potrącenie powstaje W TEJ SAMEJ transakcji co rozchód, więc
    nieudany WZ nie zostawia po sobie długu na pasku. Taki dokument to WM, nie
    WZ (właściciel 28.12.2026): zdejmuje stan, nie zajmuje numeru WZ i nie
    trafia do Rozrachunków, a kwota schodzi z wypłaty."""
    if not selections:
        raise HTTPException(400, "WZ wymaga co najmniej jednej pozycji")
    pracownik_id = (payroll_deduction or {}).get("workerId")
    if pracownik_id:
        if order_id:
            raise HTTPException(400, "Zakup pracownika nie może być z zamówienia klienta")
        payroll_amount = round(float((payroll_deduction or {}).get("amount") or 0), 2)
        if payroll_amount <= 0:
            raise HTTPException(400, "Wpisz ceny. Bez kwoty nie ma czego odjąć z wypłaty")
    elif not order_id:
        _odmow_wz_na_pracownika(buyer or {})

    # Tożsamość wyrobu bierzemy z wierszy magazynu, które ten dokument za
    # chwilę rozchoduje — nazwę pozycji składa backend, nie przeglądarka
    # (patrz `_nazwa_pozycji_recznej`).
    fg_ids = [s.get("stock_id") for s in selections
              if (s.get("stock_type") or "") == "fg" and s.get("stock_id")]
    fg_rows = {r["id"]: r for r in query_all(
        "SELECT id, recipe_id, recipe_name, product_type_id, product_type_name, "
        "       kg_per_unit "
        "FROM finished_goods WHERE id = ANY(%s)", (fg_ids,))} if fg_ids else {}
    mode, recipe_names, doc_names = naming_context(
        client_name=(buyer or {}).get("name") or "")
    # Pozycje z ręki (towar spoza stanów, np. jogurt) budujemy osobno i wstawiamy
    # na ich miejsce — reszta idzie zwykłą drogą magazynu.
    from app.services.wz_pozycje_dodatkowe import linia_reczna
    magazynowe = [s for s in selections if (s.get("stock_type") or "") != "reczna"]
    lines_mag, _ = build_manual_wz_lines(
        magazynowe, valued, mode, recipe_names, fg_rows, doc_names)
    it_mag = iter(lines_mag)
    lines = [linia_reczna({**s, "lineId": s.get("line_id"), "vatRate": s.get("vat_rate")}, valued)
             if (s.get("stock_type") or "") == "reczna" else next(it_mag)
             for s in selections]
    total = round(sum(float(l.get("value") or 0) for l in lines), 2)
    # Tabela HDI na dokumencie (tylko surowiec): daty uboju/ważności partii
    # stemplowane na liniach W CHWILI wystawienia — dokument to snapshot.
    # Numer LOTU mięsa b/s ma sufiks rodzaju („440-BS"), a partia ćwiartki
    # nazywa się „440" — bez normalizacji dokument wychodził bez daty uboju
    # i ważności (prod 2026-07-28, WZ/38 z mięsem b/s).
    stempluj_daty_surowca(lines)
    co = get_company()
    today = date.today()
    issued = issued_date or today.isoformat()
    released = release_date or issued
    place_val = place or co.get("city") or ""
    seller = _seller_block()

    with transaction() as conn:
        # TA ścieżka jest jedyną, której biuro faktycznie używa od 30.08.2026:
        # żółty przycisk „WZ" na liście zamówień prowadzi do zwykłego formularza
        # WZ, a ten zapisuje przez `createManual`. Guard postawiony wyłącznie
        # przy `create_wz_from_order`/`generate_wz` (fix round 3) omijał więc
        # dokładnie to miejsce, w którym szkoda powstaje: `picks_for_order`
        # podpowiada PEŁNĄ ilość zamówienia, bo wiersze wyzerowane przez WM
        # wypadają z zapytania (`qty_available > 0`), a rozchód niżej zdejmuje
        # ją z INNYCH, wolnych partii (re-review Task 4, fix round 4).
        _odmow_gdy_zamowienie_ma_podzial(conn, order_id)
        if order_id:
            raise HTTPException(409, "WZ zamówienia wystaw z podziału potwierdzonego kursu — ręczny formularz nie może doliczać niezaładowanego towaru.")
        # Dokument wystawiony z zamówienia ZOSTAJE z nim związany, choć idzie
        # ręczną ścieżką: bez tego stempla zamówienie pokazywałoby „brak WZ",
        # a przy ponownym wejściu nikt by nie ostrzegł, że dokument już jest.
        wid = _insert_wz(
            conn,
            source_type="order" if order_id else "manual",
            source_id=order_id or None, seller=seller,
            buyer=buyer, valued=valued, lines=lines, total=total, place=place_val,
            issued=issued, released=released, notes=notes,
            currency=currency, eur_rate=eur_rate,
            pallets_h1=pallets_h1, pallets_other=pallets_other,
            containers_total=containers_total,
            pallets_other_kind=pallets_other_kind,
            series="WM" if pracownik_id else "WZ")

        numery_zamowien: List[str] = []
        for sel in selections:
            stype = sel.get("stock_type")
            if stype == "reczna":
                continue          # pozycja z ręki nie rusza magazynu
            sid = sel.get("stock_id")
            qty = float(sel.get("qty") or 0)
            if qty <= 0:
                raise HTTPException(400, "Ilość pozycji musi być > 0")

            if stype == "fg":
                row = cx_query_one(
                    conn,
                    "SELECT id, batch_no, qty_available, kg_per_unit, client_order_no "
                    "FROM finished_goods WHERE id=%s FOR UPDATE",
                    (sid,))
                if not row:
                    raise HTTPException(400, "Pozycja magazynowa nie istnieje")
                numery_zamowien.append(row.get("client_order_no") or "")
                # Sprzedaż komuś innemu zabiera sztuki właścicielowi
                # zamówienia — razem z przypisaniem.
                zdejmij_stempel_obcej_sprzedazy(
                    conn, sid, row.get("client_order_no") or "",
                    (buyer or {}).get("name") or "")
                need = int(qty)
                avail = int(row.get("qty_available") or 0)
                if avail < need:
                    raise HTTPException(
                        400, f"Za mało wyrobu (partia {row.get('batch_no')}): jest {avail} szt, potrzeba {need}")
                cx_execute(
                    conn,
                    "UPDATE finished_goods SET qty_available=qty_available-%s, qty_shipped=qty_shipped+%s WHERE id=%s",
                    (need, need, sid))
                create_stock_movement(
                    conn, product_type="finished_goods", batch_id=sid,
                    qty=need * float(row.get("kg_per_unit") or 0),
                    movement_type="OUT", source_type="wz", source_id=wid)

            elif stype in SUROWIEC:
                wydaj_surowiec(conn, wid, sel)

            else:
                raise HTTPException(400, f"Nieznany typ magazynu: {stype}")

        # Saldo pojemników: nośniki jadą OD NAS (znak ujemny).
        _rebook_wz_containers(conn, wid)

        # Zakup pracownika na własny użytek: potrącenie powstaje W TEJ SAMEJ
        # transakcji co rozchód, więc nieudany WZ nie zostawia po sobie długu
        # na pasku wypłaty.
        if pracownik_id:
            worker = cx_query_one(
                conn,
                "SELECT id, name FROM workers WHERE id=%s AND active=true",
                (pracownik_id,))
            if not worker:
                raise HTTPException(400, "Pracownik do potrącenia nie istnieje")
            number = cx_query_one(
                conn, "SELECT number FROM wz_documents WHERE id=%s", (wid,)
            )["number"]
            # Na pasku ma stać asortyment, nie numer dokumentu —
            # pracownik czyta pasek, nie ewidencję WZ.
            descr = deduction_description_from_lines(lines) or f"Zakup — {number}"
            cx_execute(
                conn,
                """
                INSERT INTO worker_deductions
                    (id, worker_id, deduction_date, description, amount,
                     source_type, source_id, status, created_at)
                VALUES (%s,%s,%s,%s,%s,'wz',%s,'pending',%s)
                """,
                (cuid(), worker["id"], issued, descr,
                 payroll_amount, wid, now_iso()))

    # Poza transakcją: zamówienie, z którego wszystko już wyjechało, samo
    # przechodzi na „zrealizowane". Sprawdzamy zamówienia ostemplowane na
    # zdjętych sztukach ORAZ wszystkie otwarte zamówienia nabywcy — wydanie
    # rozpoznaje się po nabywcy, a sztuki bywają niczyje.
    zamknij_wyslane_zamowienia(
        numery_zamowien + numery_zamowien_klienta((buyer or {}).get("name") or ""))

    logger.info("wz.manual.created", extra={"wz_id": wid, "items": len(selections)})
    return get_wz(wid)


def apply_wz_prices(lines: List[Dict[str, Any]], prices: List[Dict[str, Any]]) -> Tuple[List[Dict[str, Any]], float]:
    """Nałóż ceny [{index, price}] na kopię pozycji; przelicz wartość i sumę.
    Pozycje z total_kg wyceniane za kg (value=total_kg*price), pozostałe
    za jednostkę (value=qty*price). Indeksy spoza zakresu pomijane.
    Nie mutuje wejścia."""
    out = [dict(l) for l in (lines or [])]
    for p in prices or []:
        try:
            i = int(p.get("index"))
        except (TypeError, ValueError):
            continue
        if 0 <= i < len(out):
            price = round(float(p.get("price") or 0), 2)
            total_kg = float(out[i].get("total_kg") or 0)
            base = total_kg if total_kg > 0 else float(out[i].get("qty") or 0)
            out[i]["price"] = price
            out[i]["value"] = round(base * price, 2)
    total = round(sum(float(l.get("value") or 0) for l in out), 2)
    return out, total


def update_wz_prices(wz_id: str, prices: List[Dict[str, Any]],
                     currency: Optional[str] = None,
                     eur_rate: Optional[float] = None, operator: str = "") -> Dict[str, Any]:
    """Uzupełnij ceny na WZ wstępnym: nadpisuje wskazane pozycje, valued=True,
    przelicza total_value. WZ potwierdzony → 409.

    `currency` (22.09.2026, zgłoszenie właściciela „nie mam możliwości zmienić
    już wtedy na euro"): waluta była parametrem WYŁĄCZNIE przy tworzeniu
    dokumentu, więc WZ wystawiony z kursu rodził się z PLN i zostawał z nim na
    zawsze. Podana tutaj nadpisuje ją razem z cenami; pominięta — zostawia,
    co było (zgodność wstecz dla wołających, którzy o niej nie wiedzą).

    NIE PRZELICZAMY wpisanych cen. Biuro wpisuje je w walucie docelowej;
    automatyczne przeliczanie ceny kontrahenta byłoby zgadywaniem.
    """
    if not prices:
        raise HTTPException(400, "Brak cen do uzupełnienia")
    waluta = (currency or "").strip().upper() or None
    if waluta and waluta not in ("PLN", "EUR"):
        raise HTTPException(400, f"Nieznana waluta: {waluta}")
    if waluta == "EUR" and not eur_rate:
        # Bez kursu wartości w euro nie da się przeliczyć na pasek płacowy
        # (patrz niżej) — lepiej odmówić, niż zapisać liczbę nie do obronienia.
        raise HTTPException(400, "Przy EUR wymagany kurs")

    with transaction() as conn:
        row = cx_query_one(
            conn,
            "SELECT id, status, lines, currency, eur_rate, split_scope, source_id FROM wz_documents "
            "WHERE id=%s FOR UPDATE", (wz_id,))
        if not row:
            raise HTTPException(404, "Dokument WZ nie istnieje")
        if row.get("status") != "wstepny":
            raise HTTPException(409, "Ceny można uzupełnić tylko na WZ wstępnym")
        # Ceny wpisane na WM nigdy nie docierały do klienta (28.12.2026).
        if row.get("split_scope") == "calosc":
            raise HTTPException(409, "WM ma tylko ilości i zdejmuje stan. Ceny wpisz na WZ dla klienta.")
        lines = row.get("lines")
        if not isinstance(lines, list):
            lines = json.loads(lines or "[]")
        new_lines, total = apply_wz_prices(lines, prices)
        docelowa = waluta or (row.get("currency") or "PLN")
        kurs = eur_rate if waluta else row.get("eur_rate")
        cx_execute(conn,
                   "UPDATE wz_documents SET lines=%s, total_value=%s, valued=TRUE, "
                   "currency=%s, eur_rate=%s WHERE id=%s",
                   (json.dumps(new_lines), total, docelowa, kurs, wz_id))
        # Potrącenie pracownika idzie za wartością dokumentu, dopóki jest
        # oczekujące — ceny bywają dopisywane po wystawieniu. Rozliczonego
        # nie ruszamy, bo jego kwota jest już na pasku.
        # Opis idzie za cenami razem z kwotą — inaczej pasek pokazywałby
        # starą cenę przy nowej kwocie i pracownik słusznie by to zakwestionował.
        #
        # PASEK PŁACOWY JEST W ZŁOTÓWKACH i nie ma pola na walutę. Wartość
        # dokumentu w EUR wylądowałaby tam jako złotówki — potrącenie zaniżone
        # o cały kurs (~4,3×), przy kwocie, która sama w sobie wygląda
        # sensownie, więc nikt by tego nie zauważył. Przeliczamy kursem.
        kwota = (round(float(total) * float(kurs or 0), 2) if docelowa == "EUR"
                 else round(float(total), 2))
        cx_execute(
            conn,
            "UPDATE worker_deductions SET amount=%s, description=%s "
            "WHERE source_type='wz' AND source_id=%s AND status='pending'",
            (kwota, deduction_description_from_lines(new_lines), wz_id))
    if row.get("split_scope") == "wz_klienta":
        # Następnym razem cena podpowie się sama. Zapis nie może cofnąć cen na dokumencie.
        from app.services import ceny_wz_service
        ceny = {l["rodzaj"]: l["price"] for l in new_lines if l.get("rodzaj") and 0 < float(l.get("price") or 0) <= 1000}
        klient = query_one("SELECT client_id FROM client_orders WHERE id=%s", (row["source_id"],)) or {}
        ceny_wz_service.zapamietaj(klient.get("client_id"), docelowa, ceny, operator)
    logger.info("wz.prices_updated", extra={"wz_id": wz_id, "total": total,
                                            "waluta": docelowa})
    return get_wz(wz_id)


def _ruch_korekty(conn, product_type: str, batch_id: str, delta: float, wz_id: str) -> None:
    """Korekta ilości pozycji WZ jako osobny ruch: +delta = wydano więcej (OUT),
    −delta = zwrot różnicy (CANCEL). Historia partii zostaje prawdziwa."""
    if abs(delta) < 1e-9:
        return
    create_stock_movement(conn, product_type=product_type, batch_id=batch_id, qty=abs(delta),
                          movement_type="OUT" if delta > 0 else "CANCEL",
                          source_type="wz", source_id=wz_id)


def update_wz_lines(wz_id: str, edits: List[Dict[str, Any]]) -> Dict[str, Any]:
    """Edycja pozycji ręcznego WZ: cena/pojemniki swobodnie, ILOŚĆ z korektą
    stanów magazynowych (różnica wraca/schodzi ze stanu + korekta ruchu OUT).

    UWAGA (świadoma decyzja produktowa): edycja ilości po wystawieniu może
    zaburzyć spójność z wydrukowanymi dokumentami/HDI — frontend ostrzega,
    ale nie blokuje. Tylko WZ ręczne (source_type='manual'); WZ z zamówień
    edytowałyby łańcuch zamówienie→produkcja→załadunek."""
    if not edits:
        raise HTTPException(400, "Brak zmian do zapisania")
    with transaction() as conn:
        row = cx_query_one(
            conn, "SELECT id, status, source_type, valued, lines FROM wz_documents WHERE id=%s FOR UPDATE",
            (wz_id,))
        if not row:
            raise HTTPException(404, "Dokument WZ nie istnieje")
        if (row.get("source_type") or "") != "manual":
            raise HTTPException(409, "Edytować można tylko ręczne WZ (sprzedaż z magazynu)")
        lines = row.get("lines")
        if not isinstance(lines, list):
            lines = json.loads(lines or "[]")
        valued = bool(row.get("valued"))

        for e in edits:
            try:
                i = int(e.get("index"))
            except (TypeError, ValueError):
                continue
            if not (0 <= i < len(lines)):
                continue
            line = lines[i]
            stype, sid = line.get("stock_type"), line.get("stock_id")

            # ── Cena ──
            if e.get("price") is not None:
                line["price"] = round(float(e["price"]), 2)
                valued = True

            # ── Pojemniki (dla grzbietów/kości: żywy licznik na magazynie,
            # nie tylko wartość kosmetyczna na dokumencie) ──
            if "containers" in e:
                try:
                    cont = int(e.get("containers") or 0)
                except (TypeError, ValueError):
                    cont = 0
                old_cont = int(line.get("containers") or 0)
                cont_diff = cont - old_cont  # dodatnie = bierzemy WIĘCEJ pojemników
                if stype == "byproduct" and sid and cont_diff != 0:
                    _pojemniki_ubocznych_cx(conn, sid, cont_diff)
                if cont > 0:
                    line["containers"] = cont
                else:
                    line.pop("containers", None)

            # ── Ilość (korekta stanu magazynowego o różnicę) ──
            if e.get("qty") is not None:
                new_qty = float(e["qty"])
                if new_qty <= 0:
                    raise HTTPException(400, "Ilość pozycji musi być > 0")
                old_qty = float(line.get("qty") or 0)
                diff = new_qty - old_qty  # dodatnia = wydajemy WIĘCEJ
                if abs(diff) > 1e-9:
                    if not stype or not sid:
                        raise HTTPException(
                            400, f"Pozycja „{line.get('name')}” nie ma śladu magazynowego — ilości nie można zmienić")
                    if stype == "fg":
                        need = int(round(diff))
                        fg = cx_query_one(conn, "SELECT qty_available, kg_per_unit, batch_no FROM finished_goods WHERE id=%s FOR UPDATE", (sid,))
                        if not fg:
                            raise HTTPException(400, "Pozycja magazynowa nie istnieje")
                        if need > 0 and int(fg.get("qty_available") or 0) < need:
                            raise HTTPException(400, f"Za mało wyrobu (partia {fg.get('batch_no')}) na zwiększenie o {need} szt")
                        cx_execute(conn,
                            "UPDATE finished_goods SET qty_available=qty_available-%s, qty_shipped=qty_shipped+%s WHERE id=%s",
                            (need, need, sid))
                        kgpu = float(fg.get("kg_per_unit") or 0)
                        # Ruch o RÓŻNICĘ, nie nadpisanie: ta sama partia może mieć na
                        # dokumencie kilka ruchów (np. pozycja dopisana) — UPDATE po
                        # batch_id ustawiał każdy z nich na nową ilość linii.
                        _ruch_korekty(conn, "finished_goods", sid, need * kgpu, wz_id)
                        line["qty"] = int(round(new_qty))
                        if kgpu > 0:
                            line["total_kg"] = round(new_qty * kgpu, 3)
                    elif stype == "byproduct":
                        if diff > 0:
                            _wydaj_uboczne_cx(conn, wz_id, sid, diff)
                        else:
                            _zwroc_uboczne_cx(conn, wz_id, sid, -diff)
                        line["qty"] = new_qty
                        if line.get("total_kg") is not None:
                            line["total_kg"] = round(new_qty, 3)
                    elif stype in ("raw", "meat"):
                        table, col = {
                            "raw": ("raw_batches", "kg_available"),
                            "meat": ("meat_stock", "kg_available"),
                        }[stype]
                        st = cx_query_one(conn, f"SELECT {col} AS avail FROM {table} WHERE id=%s FOR UPDATE", (sid,))
                        if not st:
                            raise HTTPException(400, "Pozycja magazynowa nie istnieje")
                        if diff > 0 and float(st.get("avail") or 0) + 1e-6 < diff:
                            raise HTTPException(
                                400, f"Za mało na stanie (partia {line.get('batch_no')}): jest {float(st.get('avail') or 0)} kg, potrzeba +{round(diff, 2)} kg")
                        # Ruch PRZED zmianą stanu (walidacja OUT mięsa czyta kg_available).
                        _ruch_korekty(conn, stype, sid, diff, wz_id)
                        cx_execute(conn, f"UPDATE {table} SET {col}=GREATEST(0, {col}-%s) WHERE id=%s", (diff, sid))
                        line["qty"] = new_qty
                        if line.get("total_kg") is not None:
                            line["total_kg"] = round(new_qty, 3)
                    else:
                        raise HTTPException(400, f"Nieznany typ magazynu: {stype}")
                else:
                    line["qty"] = new_qty if line.get("unit") == "kg" else int(round(new_qty))

            # ── Przelicz wartość pozycji ──
            if valued and line.get("price") is not None:
                base = float(line.get("total_kg") or 0) or float(line.get("qty") or 0)
                line["value"] = round(base * float(line["price"]), 2)

        total = round(sum(float(l.get("value") or 0) for l in lines), 2) if valued else None
        cx_execute(conn,
                   "UPDATE wz_documents SET lines=%s, total_value=%s, valued=%s WHERE id=%s",
                   (json.dumps(lines), total, valued, wz_id))
        # Pozycje zmienione → przelicz nośniki z NOWEGO stanu dokumentu.
        _rebook_wz_containers(conn, wz_id)
    logger.info("wz.lines_updated", extra={"wz_id": wz_id, "edits": len(edits)})
    return get_wz(wz_id)


def _odmow_anulowania_z_zamowienia(conn, row: Dict[str, Any],
                                   lines: List[Dict[str, Any]]) -> None:
    """Czy WZ z zamówienia da się anulować UCZCIWIE — jeśli nie, 409.

    25.09.2026: biuro wystawiło dla SAS ISSA najpierw WZ/91/09/26 i nie
    mogło potem wystawić HDI, a przycisk „Anuluj" był tylko przy ręcznych
    WZ. Cofanie szło ręcznie w bazie — drugi raz (ANUL WZ/68/08/26).

    Cztery warunki, każdy z konkretnego powodu:
    * nie z podziału — te anuluje się kompletem, bo WM i WZ klienta
      opisują jedną dostawę;
    * nie załadowany — po załadunku towar jest na naczepie, zwrot opisałby
      magazyn, którego nie ma;
    * każda pozycja ma `stock_id` — bez niego pętla zwrotu ją pominie,
      a status i tak zmieni się na „anulowany" (towar znika z księgi);
    * brak HDI z tego WZ — papier klienta zostałby bez źródła.
    Sprawdzane na wierszu zablokowanym `FOR UPDATE`, w tej samej transakcji
    co zwrot: równoległy załadunek nie wejdzie między odczyt a zwroty.
    """
    if row.get("split_scope"):
        raise HTTPException(
            409, "To dokument podziału — anuluj komplet dokumentów z zamówienia")
    if row.get("loaded_at") or row.get("loading_status"):
        raise HTTPException(
            409, "WZ jest już załadowany na auto — po załadunku nie da się go anulować")
    for line in lines:
        if line.get("stock_type") == "reczna":
            continue          # pozycja z ręki nie zeszła z żadnego stanu — nie ma czego zwracać
        if float(line.get("qty") or 0) > 0 and not line.get("stock_id"):
            raise HTTPException(
                409, "Ten WZ nie wie, z której partii zeszedł towar — "
                     "anulowanie nie zwróciłoby go na magazyn. Zawołaj serwis.")
    hdi = cx_query_one(
        conn,
        "SELECT number FROM hdi_documents WHERE wz_id=%s "
        "AND COALESCE(status,'')<>'anulowany' LIMIT 1",
        (row["id"],))
    if hdi:
        raise HTTPException(
            409, f"Do tego WZ jest już HDI {hdi['number']} — najpierw usuń HDI")


def _otworz_zamowienie_po_anulowaniu(conn, order_id: str) -> None:
    """Zamówienie zamknięte wydaniem wraca do „potwierdzonych".

    `close_shipped_orders` stawia `done` po wystawieniu WZ, a `generate_hdi`
    dla zamkniętego zamówienia oddaje dokument zamrożony. Bez tego kroku
    biuro po anulowaniu WZ dalej nie mogło wystawić HDI (SAS ISSA,
    25.09.2026). Tylko `done` — anulowanego zamówienia nie wskrzeszamy —
    i tylko gdy żaden INNY aktywny dokument wydania go nie trzyma.
    """
    cx_execute(
        conn,
        "UPDATE client_orders SET status='confirmed' WHERE id=%s AND status='done' "
        "AND NOT EXISTS (SELECT 1 FROM wz_documents w WHERE w.source_type='order' "
        "  AND w.source_id=%s AND COALESCE(w.status,'')<>'anulowany')",
        (order_id, order_id))


def cancel_wz(wz_id: str) -> Dict[str, Any]:
    """Anuluj WZ: zwraca WSZYSTKIE pozycje na magazyn w całości (kg/szt +
    pojemniki grzbietów/kości) i oznacza dokument jako 'anulowany' —
    dokument NIE jest usuwany, zostaje ślad w dokumentacji.

    Ręczne WZ i — od 25.09.2026 — WZ z zamówienia BEZ podziału, pod
    warunkami z `_odmow_anulowania_z_zamowienia`. Dokumenty podziału
    anuluje się kompletem (`anuluj_dokumenty_podzialu`)."""
    with transaction() as conn:
        row = cx_query_one(
            conn,
            "SELECT id, status, source_type, source_id, split_scope, loaded_at, "
            "loading_status, lines FROM wz_documents WHERE id=%s FOR UPDATE",
            (wz_id,))
        if not row:
            raise HTTPException(404, "Dokument WZ nie istnieje")
        if row.get("status") == "anulowany":
            raise HTTPException(409, "WZ jest już anulowany")
        lines = row.get("lines")
        if not isinstance(lines, list):
            lines = json.loads(lines or "[]")
        zrodlo = row.get("source_type") or ""
        if zrodlo == "order":
            _odmow_anulowania_z_zamowienia(conn, row, lines)
        elif zrodlo != "manual":
            raise HTTPException(409, "Anulować można tylko ręczne WZ albo WZ z zamówienia")

        for line in lines:
            stype, sid = line.get("stock_type"), line.get("stock_id")
            qty = float(line.get("qty") or 0)
            if not stype or not sid or qty <= 0:
                continue

            if stype == "fg":
                qty_i = int(round(qty))
                fg = cx_query_one(conn, "SELECT kg_per_unit FROM finished_goods WHERE id=%s FOR UPDATE", (sid,))
                if not fg:
                    continue
                cx_execute(
                    conn,
                    "UPDATE finished_goods SET qty_available=qty_available+%s, "
                    "qty_shipped=GREATEST(0, qty_shipped-%s) WHERE id=%s",
                    (qty_i, qty_i, sid))
                create_stock_movement(
                    conn, product_type="finished_goods", batch_id=sid,
                    qty=qty_i * float(fg.get("kg_per_unit") or 0),
                    movement_type="CANCEL", source_type="wz", source_id=wz_id)
            elif stype in SUROWIEC:
                zwroc_surowiec(conn, wz_id, line)

        cx_execute(conn, "UPDATE wz_documents SET status='anulowany' WHERE id=%s", (wz_id,))
        # Numer WRACA DO PULI, a dokument schodzi z serii jako „ANUL WZ/…":
        # anulowanie to korekta pomyłki przy wystawianiu, a nie wydanie towaru,
        # więc nie może zostawiać dziury w serii, którą biuro czyta jak rejestr.
        wyprowadz_wz_poza_serie_cx(conn, wz_id)
        # Nośniki wracają na saldo odbiorcy — dokument już nic nie wydaje.
        _rebook_wz_containers(conn, wz_id, zero=True)
        if zrodlo == "order" and row.get("source_id"):
            _otworz_zamowienie_po_anulowaniu(conn, row["source_id"])

        # Potrącenie z tego WZ: oczekujące anulujemy razem z dokumentem,
        # ROZLICZONEGO nie ruszamy — pieniądze są już na pasku, więc cicha
        # zmiana zostawiłaby rozjazd między paskiem a magazynem.
        deduction_warning = None
        ded = cx_query_one(
            conn,
            "SELECT id, status, amount FROM worker_deductions "
            "WHERE source_type='wz' AND source_id=%s FOR UPDATE",
            (wz_id,))
        if ded:
            if ded["status"] == "pending":
                cx_execute(
                    conn,
                    "UPDATE worker_deductions SET status='cancelled' WHERE id=%s",
                    (ded["id"],))
            elif ded["status"] == "settled":
                deduction_warning = (
                    f"Potrącenie {float(ded['amount']):.2f} zł jest już rozliczone "
                    f"na pasku — skoryguj ręcznie.")
    # Druk pojemnikowy tego WZ nie ma już czego dotyczyć — poza transakcją,
    # bo cancel_doc otwiera własną (import lokalny: unika cyklu przy starcie).
    from app.services.container_docs_service import cancel_docs_for_source
    cancel_docs_for_source("wz", wz_id)
    logger.info("wz.cancelled", extra={"wz_id": wz_id})
    doc = get_wz(wz_id)
    doc["deductionWarning"] = deduction_warning
    return doc


def wz_order_incomplete(produced: int, ordered: int) -> bool:
    """Flaga „może brakować": zamówiono więcej, niż wyprodukowano."""
    return ordered > 0 and produced < ordered


def _fmt_kg(v: float) -> str:
    return str(int(v)) if float(v).is_integer() else f"{v:g}"


def naming_context(client_id: str = "", client_name: str = "") -> tuple:
    """(tryb, własne nazwy receptur, nazwy rodzajów) dla odbiorcy.

    Wspólne dla WSZYSTKICH ścieżek wystawiania WZ — z zamówienia, z wydania
    i z załadunku. Bez tego WZ z jednej ścieżki nazywałby wyrób inaczej niż
    z drugiej, a odbiorca dostawałby dokumenty, których nie da się zestawić.
    """
    client = None
    if client_id:
        client = query_one(
            "SELECT id, hdi_name_mode, wz_uses_hdi_names FROM clients WHERE id=%s",
            (client_id,))
    if not client and client_name:
        client = query_one(
            "SELECT id, hdi_name_mode, wz_uses_hdi_names FROM clients WHERE name=%s",
            (client_name,))
    client = client or {}
    # Ptaszek „własne nazewnictwo także na WZ" (kartoteka odbiorcy). Odznaczony
    # → WZ wraca do nazwy ogólnej, HDI zostaje przy swojej. Bramka siedzi TU,
    # bo `naming_context` obsługuje wyłącznie ścieżki WZ — HDI woła
    # `client_naming` wprost i ptaszek go nie dotyczy.
    # Brak kolumny (None) = true, jak przy `dest_for_hdi`.
    if client.get("wz_uses_hdi_names") is False:
        return "type_recipe", {}, document_type_names()
    mode, recipe_names = client_naming(client)
    return mode, recipe_names, document_type_names()


def build_order_wz_lines(
    plan_lines: List[Dict[str, Any]],
    mode: str = "type_recipe",
    recipe_names: Optional[Dict[str, str]] = None,
    doc_names: Optional[Dict[str, str]] = None,
) -> Tuple[List[Dict[str, Any]], int]:
    """Linie WZ z linii planu produkcji: pozycja per (receptura, waga, partia)
    wg batch_allocation (fallback: seasoned_batch_no, jak w HDI).
    Jak w WZ ręcznym: nazwa z wagą ("Gold2 40kg"), kg_per_unit/total_kg na
    linii (wycena ZA KG). Zwraca (linie, suma wyprodukowanych szt)."""
    agg: Dict[Tuple, int] = {}
    produced = 0
    for line in plan_lines or []:
        qty_done = int(line.get("qty_done") or 0)
        if qty_done <= 0:
            continue
        produced += qty_done
        # Nazwa wg kartoteki ODBIORCY — ta sama reguła co HDI, żeby oba
        # dokumenty pokazywały ten sam wyrób tak samo. Tuleja niestandardowa
        # wchodzi do nazwy, więc 80 cm dostaje własną pozycję (nazwa jest
        # częścią klucza grupowania niżej).
        name = nazwa_u_odbiorcy(line, doc_names, recipe_names, mode) or "Kebab"
        # Dopisek tulei idzie na SAM KONIEC, za wagą: „KEBAB MIX 30kg (80cm)".
        # Wchodzi do klucza grupowania, więc 80 cm dostaje własną pozycję.
        tul = tuleja_suffix(line.get("packaging_name"))
        rid = line.get("recipe_id")
        kgpu = float(line.get("kg_per_unit") or 0)
        ba = line.get("batch_allocation") or {}
        alloc = ({bno: int((info or {}).get("pieces") or 0) for bno, info in ba.items()}
                 if isinstance(ba, dict) else {})
        if alloc and sum(alloc.values()) == qty_done:
            buckets = list(alloc.items())
        else:
            sbn = line.get("seasoned_batch_no")
            if not sbn:
                lst = line.get("seasoned_batch_nos") or []
                sbn = lst[0] if lst else ""
            buckets = [(sbn or "", qty_done)]
        for bno, pieces in buckets:
            if int(pieces) <= 0:
                continue
            key = (rid, name, bno, kgpu, tul)
            agg[key] = agg.get(key, 0) + int(pieces)
    lines: List[Dict[str, Any]] = []
    for (rid, name, bno, kgpu, tul), qty in sorted(
        agg.items(), key=lambda kv: (kv[0][1], kv[0][4], -kv[0][3], kv[0][2] or "")
    ):
        ln: Dict[str, Any] = {
            "name": (f"{name} {_fmt_kg(kgpu)}kg" if kgpu > 0 else name) + tul,
            "qty": qty, "unit": "szt", "batch_no": bno,
            "price": None, "value": None, "stock_type": "fg", "recipe_id": rid,
        }
        if kgpu > 0:
            ln["kg_per_unit"] = round(kgpu, 3)
            ln["total_kg"] = round(qty * kgpu, 3)
        lines.append(ln)
    return lines, produced


def build_stock_wz_lines(
    portions: List[Dict[str, Any]],
    mode: str = "type_recipe",
    recipe_names: Optional[Dict[str, str]] = None,
    doc_names: Optional[Dict[str, str]] = None,
) -> List[Dict[str, Any]]:
    """Linie WZ z porcji magazynowych (pokrycie zamówienia zapasem zrobionym
    "na magazyn"). batch_no = pełna partia WYROBU (jak w WZ ręcznym), stock_id
    wskazuje konkretny wiersz finished_goods do rozchodu."""
    lines: List[Dict[str, Any]] = []
    for p in portions or []:
        fg = p.get("fg") or {}
        take = int(p.get("take") or 0)
        if take <= 0:
            continue
        name = nazwa_u_odbiorcy(fg, doc_names, recipe_names, mode) or "Kebab"
        tul = tuleja_suffix(fg.get("packaging_name"))
        kgpu = float(fg.get("kg_per_unit") or 0)
        ln: Dict[str, Any] = {
            "name": (f"{name} {_fmt_kg(kgpu)}kg" if kgpu > 0 else name) + tul,
            "qty": take, "unit": "szt", "batch_no": fg.get("batch_no"),
            "price": None, "value": None, "stock_type": "fg",
            "stock_id": fg.get("id"), "recipe_id": fg.get("recipe_id"),
        }
        if kgpu > 0:
            ln["kg_per_unit"] = round(kgpu, 3)
            ln["total_kg"] = round(take * kgpu, 3)
        lines.append(ln)
    return lines


def _consume_fg_for_order(conn, row: Dict[str, Any], take: int,
                          order: Dict[str, Any], wid: str) -> None:
    """Rozchód ``take`` szt z wiersza finished_goods pod zamówienie + TRWAŁA
    atrybucja (stempel client_order_no). Bez stempla postęp zamówienia
    (done_map w _hydrate_order) znikał po wyzerowaniu qty_available i kolejne
    zamówienia widziały fantomowe pokrycie z już wydanego zapasu.

    * wiersz już przypisany temu zamówieniu → zwykły rozchód,
    * cały nietknięty wiersz bez zamówienia → stempel na wierszu + rozchód,
    * częściowy rozchód → split: klon z ``take`` przypisany zamówieniu
      (qty_available=0, qty_shipped=take), oryginał pomniejszony o ``take``.

    Ruch magazynowy OUT zawsze na ORYGINALNYM wierszu (tam zaksięgowano IN).
    """
    order_no = (order.get("order_no") or "").strip()
    kgpu = float(row.get("kg_per_unit") or 0)
    row_order = (row.get("client_order_no") or "").strip()
    if order_no and row_order == order_no:
        cx_execute(
            conn,
            "UPDATE finished_goods SET qty_available=qty_available-%s, qty_shipped=qty_shipped+%s WHERE id=%s",
            (take, take, row["id"]))
    elif (not row_order and take == int(row.get("qty") or 0)
          and int(row.get("qty_shipped") or 0) == 0):
        cx_execute(
            conn,
            """UPDATE finished_goods
               SET qty_available=qty_available-%s, qty_shipped=qty_shipped+%s,
                   client_order_no=%s,
                   client_name=COALESCE(NULLIF(client_name,''), %s)
               WHERE id=%s""",
            (take, take, order_no or None, order.get("client_name") or None, row["id"]))
    else:
        cx_execute(
            conn,
            """UPDATE finished_goods
               SET qty=qty-%s, qty_available=qty_available-%s,
                   total_kg=GREATEST(0, total_kg-%s)
               WHERE id=%s""",
            (take, take, round(take * kgpu, 3), row["id"]))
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
                      COALESCE(NULLIF(%s,''), client_name), client_id, %s, %s, kg_per_unit,
                      %s, 0, %s, produced_date, produced_by,
                      seasoned_batch_nos, source_production_id, source_mixing_ids,
                      source_seasoned_ids, source_deboning_ids, now()
               FROM finished_goods WHERE id=%s""",
            (cuid(), order.get("client_name") or "", order_no or None,
             take, round(take * kgpu, 3), take, row["id"]))
    create_stock_movement(
        conn, product_type="finished_goods", batch_id=row["id"],
        qty=take * kgpu, movement_type="OUT", source_type="wz", source_id=wid)


def _order_wz_payload(order_id: str) -> Dict[str, Any]:
    """Wspólne dane WZ z zamówienia: zamówienie, linie (z wagą), produkcja,
    flaga incomplete, dane odbiorcy. Używane przez podgląd i wystawienie."""
    order = query_one("SELECT * FROM client_orders WHERE id=%s", (order_id,))
    if not order:
        raise HTTPException(404, "Zamówienie nie znalezione")

    # Plany anulowane nie liczą się do wydania (qty_done mógł zostać
    # wpisany na tablecie przed anulowaniem).
    plan_lines = query_all(
        """SELECT pl.qty_done, pl.recipe_id, pl.recipe_name, pl.product_type_name,
                  pl.product_type_id, pl.packaging_name,
                  pl.kg_per_unit, pl.batch_allocation, pl.seasoned_batch_no,
                  pl.seasoned_batch_nos
           FROM production_plan_lines pl
           JOIN production_plans pp ON pp.id = pl.plan_id
           WHERE pl.client_order_id=%s AND COALESCE(pl.qty_done,0) > 0
             AND pp.status <> 'cancelled'""",
        (order_id,))
    # Odbiorca MUSI być rozwiązany PRZED budowaniem pozycji: nazwa pozycji
    # zależy od jego kartoteki (tryb „rodzaj + receptura" / „sam rodzaj" /
    # „sama receptura" + własne nazwy receptur), dokładnie jak na HDI.
    # Bez tego WZ i HDI pokazywały odbiorcy dwie różne nazwy tego samego
    # wyrobu i nie dawały się zestawić.
    client = None
    if order.get("client_id"):
        client = query_one(
            "SELECT id, name, address, city, nip, hdi_name_mode FROM clients WHERE id=%s",
            (order.get("client_id"),))
    if not client:
        client = query_one(
            "SELECT id, name, address, city, nip, hdi_name_mode FROM clients WHERE name=%s",
            (order.get("client_name"),))
    client = client or {}
    mode, recipe_names = client_naming(client)
    doc_names = document_type_names()

    lines, produced = build_order_wz_lines(plan_lines, mode, recipe_names, doc_names)

    order_lines = query_all(
        "SELECT recipe_id, kg_per_unit, product_type_id, packaging_id, qty "
        "FROM client_order_lines WHERE order_id=%s",
        (order_id,))
    ordered_qty = sum(int(ln.get("qty") or 0) for ln in order_lines)

    # Braki względem zamówienia pokryj zapasem magazynowym (produkcja "na
    # magazyn" zrobiona przed zamówieniem nie ma linku w liniach planu).
    portions = stock_portions_for_order(
        order_id, order.get("order_no") or "", order_lines,
        produced_by_key_from_plan_lines(plan_lines))
    stock_lines = build_stock_wz_lines(portions, mode, recipe_names, doc_names)
    lines = lines + stock_lines
    produced += sum(int(ln.get("qty") or 0) for ln in stock_lines)

    incomplete = wz_order_incomplete(produced, ordered_qty)

    buyer = {"name": client.get("name") or order.get("client_name") or "",
             "address": f"{client.get('address') or ''} {client.get('city') or ''}".strip(),
             "nip": client.get("nip") or ""}

    return {"order": order, "lines": lines, "produced": produced,
            "ordered": ordered_qty, "incomplete": incomplete, "buyer": buyer}


def preview_order_wz(order_id: str) -> Dict[str, Any]:
    """Podgląd pozycji WZ z zamówienia (do okna cen) — bez tworzenia dokumentu."""
    p = _order_wz_payload(order_id)
    existing = query_one(
        "SELECT id, number, valued FROM wz_documents WHERE source_type='order' AND source_id=%s "
        "AND COALESCE(status,'') <> 'anulowany' ORDER BY created_at LIMIT 1", (order_id,))
    return {
        "order_id": order_id,
        "order_no": p["order"].get("order_no"),
        "buyer_name": p["buyer"].get("name"),
        "buyer_nip": p["buyer"].get("nip"),
        "produced": p["produced"],
        "ordered": p["ordered"],
        "incomplete": p["incomplete"],
        "lines": p["lines"],
        "existing": ({"id": existing["id"], "number": existing["number"],
                      "valued": existing["valued"]} if existing else None),
    }


def picks_from_order(order_id: str) -> Dict[str, Any]:
    """Nabywca + wiersze magazynu pokrywające zamówienie (do formularza WZ)."""
    _odmow_gdy_zamowienie_ma_podzial_bez_conn(order_id)
    p = _order_wz_payload(order_id)
    picks = picks_for_order(order_id)
    # Nazwę składa TU backend, żeby formularz pokazywał dokładnie to, co
    # wystawi dokument — patrz `nazwa_wyrobu_na_wz`.
    mode, recipe_names, doc_names = naming_context(
        client_id=p["order"].get("client_id") or "",
        client_name=p["order"].get("client_name") or "")
    return {
        "order_id": order_id,
        "order_no": p["order"].get("order_no"),
        "client_id": p["order"].get("client_id") or "",
        "buyer": p["buyer"],
        "ordered": p["ordered"],
        "picks": [
            {
                "stock_id": (poz["fg"] or {}).get("id"),
                "qty": int(poz.get("take") or 0),
                "batch_no": (poz["fg"] or {}).get("batch_no"),
                "name": nazwa_wyrobu_na_wz(poz["fg"] or {}, mode, recipe_names, doc_names),
                "product_type_name": (poz["fg"] or {}).get("product_type_name") or "",
                "recipe_name": (poz["fg"] or {}).get("recipe_name") or "",
                "kg_per_unit": float((poz["fg"] or {}).get("kg_per_unit") or 0),
                "qty_available": int(float((poz["fg"] or {}).get("qty_available") or 0)),
            }
            for poz in picks
        ],
    }


from app.services import shipment_documents as shipment


@shipment.shipment_operation
def create_wz_from_order(
    order_id: str,
    valued: bool = False,
    currency: str = "PLN",
    eur_rate: Optional[float] = None,
    prices: Optional[List[Dict[str, Any]]] = None,
) -> Dict[str, Any]:
    """WZ z zamówienia: pozycje z qty_done linii planu, rozchód FG, flaga
    incomplete. Idempotentny per (source_type='order', source_id=order_id).

    valued + prices = [{index, price}] → wycena ZA KG (apply_wz_prices liczy
    po total_kg linii) w walucie currency (przy EUR eur_rate = kurs NBP)."""
    _odmow_gdy_zamowienie_ma_usluge(order_id)
    p = _order_wz_payload(order_id)
    order, buyer, incomplete = p["order"], p["buyer"], p["incomplete"]
    lines = p["lines"]
    actual = shipment.current(order_id)
    if actual:
        lines = build_goods_wz_lines(
            [{"goods": p["fg"], "count": p["take"]} for p in actual["portions"]],
            *naming_context(str(order.get("client_id") or ""), order.get("client_name") or ""))
        incomplete = not actual["coverage"]["complete"]
    if not lines:
        raise HTTPException(400, "Brak wyprodukowanych pozycji do WZ")

    total = 0.0
    if valued and prices:
        lines, total = apply_wz_prices(lines, prices)

    issued = date.today().isoformat()
    notes = "UWAGA: zamówienie zrealizowane częściowo — może brakować sztuk." if incomplete else ""

    with transaction() as conn:
        # Zamówienie z PODZIAŁEM ma własną ścieżkę (komplet). Pytamy wprost
        # o WZ KLIENTA, bo to on znaczy „część poszła osobnym dokumentem";
        # pytanie o `split_scope IS NOT NULL` trafiałoby też we własny WM
        # tej ścieżki (ma `split_scope='calosc'`) i odbijało drugie kliknięcie
        # od papieru, który sama wystawiła.
        klienta = cx_query_one(
            conn, "SELECT number FROM wz_documents WHERE source_type='order' "
                  "AND source_id=%s AND split_scope='wz_klienta' "
                  "AND COALESCE(status,'')<>'anulowany' AND loading_id IS NOT DISTINCT FROM %s LIMIT 1", (order_id, shipment.scope_id()))
        if klienta:
            raise HTTPException(400, _KOMUNIKAT_PODZIAL.format(numer=klienta["number"]))
        # TYLKO WZ klienta blokuje. Od 24.09.2026 ta ścieżka i komplet tworzą
        # TEN SAM dokument wewnętrzny (WM/calosc), więc oddanie istniejącego
        # WM jest poprawne, a nie pomyłką — dawna obawa („biuro dostaje papier
        # z napisem NIE WYDAWAĆ KLIENTOWI") dotyczyła czasów, gdy ten przycisk
        # miał wystawiać papier DLA KLIENTA. Dziś wystawia wewnętrzny.

        # Dokument tej wysyłki, który RUSZA STAN — od 24.09.2026 seria WM
        # (`split_scope='calosc'`), wcześniej zwykły WZ (`split_scope IS NULL`,
        # 177 historycznych). Oba warianty muszą tu pasować: wejście na stare
        # zamówienie ma oddać TAMTEN dokument, a nie dorobić do niego WM.
        existing = cx_query_one(
            conn, "SELECT id FROM wz_documents WHERE source_type='order' AND source_id=%s "
                  "AND COALESCE(status,'') <> 'anulowany' "
                  "AND ((doc_series='WM' AND split_scope='calosc') "
                  "     OR (COALESCE(doc_series,'WZ')='WZ' AND split_scope IS NULL)) "
                  "AND loading_id IS NOT DISTINCT FROM %s ORDER BY created_at LIMIT 1", (order_id, shipment.scope_id()))
        if existing:
            doc = get_wz(existing["id"])
            doc["incomplete"] = incomplete
            logger.info("wz.order.reused", extra={"wz_id": existing["id"]})
            return doc

        # Strażnik zostaje jako obrona w głąb: docieramy tu tylko wtedy, gdy
        # żadnego dokumentu tej wysyłki jeszcze nie ma.
        shipment.require_current(order_id)

        # SERIA WM, nie WZ. Decyzja właściciela 24.09.2026: „powinni dostać
        # sam WM, nie WZ — WM po to, aby ściągnąć ze stanu, a WZ wtedy, jak
        # dzielimy FV i WZ". Papierem dla klienta jest tu HDI (plus faktura),
        # a ten dokument zostaje w biurze i rusza magazyn.
        #
        # To nie jest kosmetyka: rozrachunki z odbiorcami liczą obciążenia
        # z WZ i z faktur, więc zamówienie fakturowane w całości, rodzące WZ,
        # policzyłoby ten sam towar DWA RAZY.
        wid = _insert_wz(
            conn, source_type="order", source_id=order_id, seller=_seller_block(),
            buyer=buyer, valued=valued, lines=lines, total=total,
            place=get_company().get("city") or "", issued=issued, released=issued,
            notes=notes, currency=currency, eur_rate=eur_rate,
            series="WM", split_scope="calosc")
        shipment.bind_wm(conn, wid)

        fg_cols = ("id, qty, qty_available, qty_shipped, kg_per_unit, "
                   "client_order_no, client_name")
        for ln in lines:
            need = int(ln["qty"])
            if need <= 0:
                continue
            # Linia magazynowa (pokrycie zapasem) wskazuje konkretny wiersz
            # finished_goods — rozchód dokładnie z niego.
            if ln.get("stock_id"):
                row = cx_query_one(
                    conn,
                    f"SELECT {fg_cols} FROM finished_goods WHERE id=%s FOR UPDATE",
                    (ln["stock_id"],))
                avail = int((row or {}).get("qty_available") or 0)
                if not row or avail < need:
                    raise HTTPException(
                        400, f"Za mało na stanie wyrobów (partia {ln.get('batch_no')}): "
                             f"jest {avail} szt, potrzeba {need}")
                _consume_fg_for_order(conn, row, need, order, wid)
                continue
            # Linia z planu nosi partię MIĘSA ("353"); finished_goods.batch_no to
            # partia WYROBU ("ddmmrr 353") — równość nigdy nie zachodzi. Dopasowanie
            # po seasoned_batch_nos (tablica partii mięsa wyrobu). Pierwszeństwo:
            # wyroby wyprodukowane pod TO zamówienie → magazynowe → pozostałe.
            line_batch = (ln.get("batch_no") or "").strip()
            sql = f"SELECT {fg_cols} FROM finished_goods WHERE COALESCE(qty_available,0) > 0"
            params: List[Any] = []
            if line_batch:
                sql += " AND %s = ANY(seasoned_batch_nos)"
                params.append(line_batch)
            if ln.get("recipe_id"):
                sql += " AND recipe_id=%s"
                params.append(ln["recipe_id"])
            if not params:
                raise HTTPException(400, "Pozycja WZ bez partii i receptury — nie można dopasować stanu")
            sql += (" ORDER BY (client_order_no=%s) DESC,"
                    " (COALESCE(client_name,'')='') DESC, qty_available DESC FOR UPDATE")
            params.append(order.get("order_no") or "")
            rows = cx_query_all(conn, sql, tuple(params))
            for row in rows:
                take = min(need, max(0, int(row.get("qty_available") or 0)))
                if take > 0:
                    _consume_fg_for_order(conn, row, take, order, wid)
                    need -= take
                if need == 0:
                    break
            if need > 0:
                raise HTTPException(
                    400, f"Za mało na stanie wyrobów dla partii {ln.get('batch_no')} (brakuje {need} szt)")

    zamknij_wyslane_zamowienia([order.get("order_no") or ""])

    logger.info("wz.order.created", extra={"wz_id": wid, "order_id": order_id, "wz_incomplete": incomplete})
    doc = get_wz(wid)
    doc["incomplete"] = incomplete
    return doc


def get_wz(wz_id: str) -> Dict[str, Any]:
    row = query_one("SELECT * FROM wz_documents WHERE id=%s", (wz_id,))
    if not row:
        raise HTTPException(404, "Dokument WZ nie istnieje")
    row["ukrywa_czesc_poza_faktura"] = _ukrywa_czesc_poza_faktura(row)
    if (row.get("doc_series") or "") == "WM" and row.get("source_type") == "order":
        # Wydruk WM podaje zamówienie i auto (wzór 1, właściciel 25.12.2026).
        row["order_no"] = (query_one("SELECT order_no FROM client_orders WHERE id=%s", (row.get("source_id"),)) or {}).get("order_no")
    from app.services.wz_wydruk import uzupelnij_do_wydruku
    uzupelnij_do_wydruku(row)
    return row


def _ukrywa_czesc_poza_faktura(doc: Dict[str, Any]) -> bool:
    """Czy ten WM pokazuje WIĘCEJ, niż pójdzie na fakturę?

    Ostrzeżenie „nie wydawać klientowi" na wydruku WM istnieje z jednego
    powodu: WM niesie CAŁĄ przesyłkę, więc przy wysyłce z podziałem ujawniłby
    klientowi ilości spoza faktury. Gdy CAŁOŚĆ idzie na fakturę, nie ukrywa
    niczego — a właściciel (22.09.2026) chce móc dać klientowi papier od ręki,
    bo fakturę wystawiacie czasem kilka dni później.

    Sygnałem podziału jest ISTNIENIE WZ dla klienta: `wystaw_wz_klienta`
    tworzy go WYŁĄCZNIE wtedy, gdy jest część niefakturowana. Liczymy to tutaj
    zamiast trzymać w kolumnie, bo wtedy działa też dla dokumentów sprzed tej
    zmiany — bez migracji i bez backfillu.

    Anulowany WZ klienta nie liczy się: skoro go nie ma, nie ma też części,
    którą miałby opisywać.
    """
    if (doc.get("doc_series") or "") != "WM" or not doc.get("source_id"):
        return False
    rodzenstwo = query_one(
        "SELECT 1 AS x FROM wz_documents "
        "WHERE source_type='order' AND source_id=%s AND doc_series='WZ' "
        "AND COALESCE(status,'')<>'anulowany' LIMIT 1",
        (doc.get("source_id"),))
    return bool(rodzenstwo)


def list_wz() -> List[Dict[str, Any]]:
    """Lista dokumentów WZ. Bez pozycji — te ekran dociąga dla wybranego WZ.

    `has_fg` mówi, czy dokument wydaje WYRÓB GOTOWY. Steruje przyciskiem „HDI":
    handlowy dokument identyfikacyjny wystawiamy tylko do kebabu, bo uboczne
    (grzbiety, kości, mięso z/s) niosą identyfikację partii w sekcji HDI
    drukowanej na samym WZ i osobnego dokumentu nie potrzebują.
    """
    return query_all(
        # `doc_series` i `split_scope` NIE SĄ ozdobnikami: na nich stoi podział
        # rejestru na zakładki Zewnętrzne/Magazynowe i pasek „nie wydawać
        # klientowi". Bez nich ekran czyta każdy dokument jako WZ — zakładka
        # Magazynowe stała pusta, a WM-y wisiały w cudzej (zgłoszenie
        # właściciela 24.09.2026). COALESCE, bo dokumenty sprzed podziału
        # wysyłki serii nie mają i z definicji są zewnętrzne.
        # `order_*`, `release_date`, `eur_rate`, `loading_id` — kolumny i filtry
        # modułu PROTRIMA „Dokumenty” (14.11.2026).
        "SELECT w.id, w.number, w.buyer_name, w.total_value, w.valued, w.status, w.issued_date, "
        "w.release_date, w.currency, w.eur_rate, w.source_type, w.source_id, w.loading_status, "
        "w.loading_diff, w.loading_id, w.vehicle_plate, w.loaded_at, w.created_at, "
        "COALESCE(w.doc_series, 'WZ') AS doc_series, w.split_scope, "
        "o.id AS order_id, o.order_no, o.rodzaj AS order_rodzaj, "
        "EXISTS (SELECT 1 FROM jsonb_array_elements("
        "          COALESCE(w.lines, '[]'::jsonb)) li "
        "        WHERE li->>'stock_type' = 'fg') AS has_fg "
        "FROM wz_documents w "
        "LEFT JOIN client_orders o ON w.source_type = 'order' AND o.id = w.source_id "
        "ORDER BY w.created_at DESC"
    )


def stock_finished_goods(client_id: str = "",
                         client_name: str = "") -> List[Dict[str, Any]]:
    """Wiersze magazynu wyrobu gotowego do formularza WZ.

    `name` składa backend — ten sam napis, który wystawi dokument. Bez tego
    formularz nazywał wyrób po swojemu i jeden ekran pokazywał dwie
    konwencje: pozycje z zamówienia wg kartoteki, a dobrane ręcznie z
    magazynu — surowymi nazwami. Odbiorca nieznany = nazwa ogólna.
    """
    rows = query_all(
        """SELECT id, batch_no, recipe_id, recipe_name,
                  product_type_id, product_type_name,
                  qty_available, kg_per_unit, client_name, client_order_no
           FROM finished_goods WHERE COALESCE(qty_available,0) > 0
           ORDER BY produced_date DESC NULLS LAST, batch_no""")
    mode, recipe_names, doc_names = naming_context(
        client_id=client_id, client_name=client_name)
    for r in rows:
        r["name"] = nazwa_wyrobu_na_wz(r, mode, recipe_names, doc_names)
    return rows


def stock_raw() -> List[Dict[str, Any]]:
    """Pozycje surowcowe do ręcznego WZ — wszystko wydawalne w kg:
    ćwiartka (raw_batches), mięso z/s (meat_stock), grzbiety/kości
    (byproduct_lots — loty otwarte). stock_type steruje rozchodem.

    containers = pojemniki ZAPAMIĘTANE z ważenia na HMI (palety kreatora
    dla ubocznych, e2_count wpisów dla mięsa; ćwiartka: kg/15). Trafiają
    jako podpowiedź do formularza WZ (operator może poprawić).
    Daty uboju/ważności partii — do tabeli HDI na dokumencie.

    Z tego samego endpointu czyta też Magazyn surowca (biuro) — stąd
    material_type_id (rozdział mięso z/s ≠ filet), supplier_name przy
    mięsie/ubocznych i kg_reserved/kg_initial przy mięsie."""
    out: List[Dict[str, Any]] = []
    for r in query_all(
        """SELECT id, internal_batch_no, supplier_name, kg_available, material_name,
                  material_type_id, storage_state, slaughter_date, expiry_date,
                  received_date, container_kg, containers_count, kg_received
           FROM raw_batches WHERE COALESCE(kg_available,0) > 0
             AND COALESCE(status,'active') <> 'cancelled'
           ORDER BY received_date DESC NULLS LAST, internal_batch_no"""):
        kg = float(r["kg_available"] or 0)
        # Pojemniki z KALIBRU partii (15/20 kg), nie z twardych 15 kg. Partia
        # niekalibrowana nie ma wzoru — skalujemy policzoną sumę proporcjonalnie
        # do wydawanej masy.
        ck = r.get("container_kg")
        cont = containers_for_kg(kg, float(ck) if ck is not None else None)
        if cont is None:
            cont = prorate_containers(r.get("containers_count"), kg,
                                      float(r.get("kg_received") or 0))
        out.append({
            "id": r["id"], "stock_type": "raw",
            "internal_batch_no": r["internal_batch_no"],
            "supplier_name": r["supplier_name"],
            "name": r.get("material_name") or "Ćwiartka z kurczaka",
            "material_type_id": r.get("material_type_id") or "mat-cwiartka",
            # Stan mówi, w którym magazynie lot fizycznie leży (pom. 3 / pom. 6).
            "storage_state": r.get("storage_state") or "chlodzony",
            "kg_available": r["kg_available"],
            "containers": cont,
            "slaughter_date": str(r.get("slaughter_date") or "")[:10] or None,
            "expiry_date": str(r.get("expiry_date") or "")[:10] or None,
            "production_date": str(r.get("received_date") or "")[:10] or None,
        })
    for m in query_all(
        """SELECT m.id, m.lot_no, m.raw_batch_no, m.kg_available, m.material_name,
                  m.material_type_id, m.storage_state, m.kg_reserved, m.kg_initial,
                  m.production_date,
                  b.slaughter_date, b.expiry_date, b.supplier_name,
                  (SELECT COALESCE(SUM(de.e2_count), 0) FROM deboning_entries de
                   WHERE de.raw_batch_id = m.raw_batch_id
                     AND COALESCE(de.status,'complete')='complete') AS e2
           FROM meat_stock m
           LEFT JOIN raw_batches b ON b.id = m.raw_batch_id
           WHERE m.status='AVAILABLE' AND COALESCE(m.kg_available,0) > 0
           ORDER BY m.created_at DESC"""):
        e2 = int(m.get("e2") or 0)
        out.append({
            "id": m["id"], "stock_type": "meat",
            "internal_batch_no": m.get("lot_no") or m.get("raw_batch_no"),
            "supplier_name": m.get("supplier_name"),
            "name": m.get("material_name") or "Mięso z/s",
            "material_type_id": m.get("material_type_id") or "mat-mieso-zs",
            "storage_state": m.get("storage_state") or "chlodzony",
            "kg_available": m["kg_available"],
            "kg_reserved": m.get("kg_reserved") or 0,
            "kg_initial": m.get("kg_initial"),
            "containers": e2 or None,
            "slaughter_date": str(m.get("slaughter_date") or "")[:10] or None,
            "expiry_date": str(m.get("expiry_date") or "")[:10] or None,
            "production_date": str(m.get("production_date") or "")[:10] or None,
        })
    lots = query_all(
        """SELECT l.id, l.raw_batch_id, l.raw_batch_no, l.kind, l.kg, l.created_at,
                  l.containers_available,
                  b.slaughter_date, b.expiry_date, b.supplier_name,
                  bb.backs_pallets, bb.bones_pallets, bb.backs_at, bb.bones_at
           FROM byproduct_lots l
           LEFT JOIN raw_batches b ON b.id = l.raw_batch_id
           LEFT JOIN batch_byproducts bb ON bb.raw_batch_id = l.raw_batch_id
           WHERE l.status='open' AND COALESCE(l.kg,0) > 0 AND l.kind IN ('backs','bones')
           ORDER BY l.created_at DESC""")
    # Hala waży kości i grzbiety pojedynczo — magazyn i WZ widzą partię razem.
    partie: Dict[tuple, List[Dict[str, Any]]] = {}
    for b in lots:
        partie.setdefault((b.get("raw_batch_id"), b.get("raw_batch_no"), b["kind"]), []).append(b)
    for grupa in partie.values():
        # Pozycję reprezentuje największe ważenie; rozchód i tak idzie z całej partii.
        b = max(grupa, key=lambda x: float(x["kg"]))
        # containers_available = ŻYWY licznik (maleje przy WZ, rośnie przy
        # dodaniu kolejnych palet na wadze) — fallback na sumę z palet TYLKO
        # dla lotów sprzed tej kolumny (nie powinno się zdarzać po migracji).
        pallets_list = b.get("backs_pallets") if b["kind"] == "backs" else b.get("bones_pallets")
        liczniki = [int(x["containers_available"]) for x in grupa if x.get("containers_available") is not None]
        cont = sum(liczniki) if liczniki else pallet_containers(pallets_list)
        weighed_at = b.get("backs_at") if b["kind"] == "backs" else b.get("bones_at")
        prod_date = str(weighed_at or min(str(x.get("created_at") or "") for x in grupa))[:10] or None
        out.append({
            "id": b["id"], "stock_type": "byproduct",
            "internal_batch_no": b.get("raw_batch_no"),
            "supplier_name": b.get("supplier_name"),
            # Krótka nazwa do HMI/MES; pełna (doc_name) idzie na WZ i HDI.
            "name": "Grzbiety" if b["kind"] == "backs" else "Kości",
            "doc_name": "Grzbiety z kurczaka" if b["kind"] == "backs" else "Kości z kurczaka",
            "kg_available": round(sum(float(x["kg"]) for x in grupa), 3),
            "containers": cont or None,
            # Jedna pozycja kreatora HMI = jedna paleta. Podpowiedź palet
            # dokumentu, żeby operator nie liczył ich drugi raz.
            "pallets": len(pallets_list or []) or None,
            "slaughter_date": str(b.get("slaughter_date") or "")[:10] or None,
            "expiry_date": str(b.get("expiry_date") or "")[:10] or None,
            "production_date": prod_date,
        })
    return out
