"""Podpisy elektroniczne: wzór, akt podpisania, unieważnianie.

Trzy zasady, na których stoi wiarygodność:

  * `png` i `signer_name` są KOPIĄ, nie referencją — przerysowanie wzoru
    albo odejście pracownika nie może zmienić dokumentu sprzed roku;
  * `content_hash` wiąże podpis z treścią — zmiana danych po podpisaniu
    unieważnia podpis, zamiast po cichu podmienić to, pod czym ktoś się
    podpisał;
  * akt podpisania wymaga PIN-u, nie samej sesji — zalogowana przeglądarka
    znaczy tylko tyle, że ktoś ją zostawił otwartą.

Podpisującym jest ZAWSZE pracownik z kartoteki (`workers`), nigdy konto
biura: wzór powstaje na HMI rozbioru, które zna wyłącznie tę tożsamość,
a w kolumnie „Wykonał" karty HACCP ma stać człowiek, nie login systemowy.
"""
import hashlib
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from fastapi import HTTPException

from app.auth.lockout import is_locked
from app.db import execute, query_all, query_one
from app.services.auth_service import _record_failure, _reset_failures
from app.services.signature_hash import canonical_ddfip, canonical_payload
from app.utils.ids import cuid, now_iso
from app.utils.passwords import verify_secret

#: Rola na karcie → kolumna uprawnienia. Dwie, bo kolumny l i m karty 1.1.1
#: znaczą co innego: „wykonał" to magazynier, „sprawdził" — kierownik.
ROLE_KOLUMNA = {"wykonal": "can_sign_performed", "sprawdzil": "can_sign_checked"}

#: Wzór 600x200 px waży kilkanaście kB. Większy plik to nie podpis,
#: tylko czyjaś fotografia wysłana pomyłkowo albo złośliwie.
MAX_PNG_BYTES = 200_000

#: Kontrola przyjęcia surowca (1.1.1) i przyjęcie opakowań i przypraw (1.3.1). Mechanizm jest ogólny
#: (doc_type, doc_id) — raport rozbioru 2.1.1 i zalecenie 2.5.1 dopisują się
#: tutaj, gdy przyjdzie na nie czas.
OBSLUGIWANE_DOKUMENTY = ("reception_check", "ingredient_reception")


def _pracownik(worker_id: str) -> Dict[str, Any]:
    w = query_one("SELECT * FROM workers WHERE id=%s", (worker_id,))
    if not w or not w["active"]:
        raise HTTPException(404, "Pracownik nie istnieje lub jest nieaktywny")
    return w


def _sprawdz_pin(w: Dict[str, Any], pin: str) -> None:
    """Ta sama ścieżka co logowanie PIN-em: blokada po serii pomyłek.

    ZŁY PIN TO 403, NIE 401. Klient API traktuje każde 401 jako wygaśnięcie
    sesji: czyści token i przeładowuje kiosk (`location.reload()`
    w `lib/api.ts`). Tutaj sesja operatora jest w porządku — odrzucone jest
    jedno poświadczenie podane w formularzu. Z 401 pomyłka w PIN-ie
    wyrzucała operatora na ekran logowania i gubiła narysowany wzór
    (zgłoszenie z hali 02.09.2026: „daję zapis i kiosk się restartuje").
    """
    if is_locked(w.get("locked_until"), datetime.now(tz=timezone.utc)):
        raise HTTPException(423, "Konto tymczasowo zablokowane")
    if not w.get("pin_hash") or not verify_secret(pin, w["pin_hash"]):
        _record_failure("workers", w["id"], w.get("failed_attempts") or 0)
        raise HTTPException(403, "Nieprawidłowy PIN")
    _reset_failures("workers", w["id"])


def _rola_na_kolumne(role: str) -> str:
    kolumna = ROLE_KOLUMNA.get(role)
    if not kolumna:
        raise HTTPException(422, "Nieznana rola podpisu")
    return kolumna


# ── Wzór podpisu ────────────────────────────────────────────────────
def save_sample(worker_id: str, png: str, pin: str) -> Dict[str, Any]:
    """Zapis wzoru. PIN, nie sam kod serwisowy: 0099 otwiera menu, ale nie
    upoważnia kierownika do narysowania cudzego podpisu."""
    if len(png.encode("utf-8")) > MAX_PNG_BYTES:
        raise HTTPException(413, "Wzór podpisu jest za duży")
    w = _pracownik(worker_id)
    _sprawdz_pin(w, pin)
    execute(
        """INSERT INTO signature_samples (worker_id, png, created_at)
           VALUES (%s,%s,%s)
           ON CONFLICT (worker_id) DO UPDATE
             SET png=EXCLUDED.png, created_at=EXCLUDED.created_at""",
        (worker_id, png, now_iso()),
    )
    return {"workerId": worker_id, "png": png}


def get_sample(worker_id: str) -> Optional[Dict[str, Any]]:
    row = query_one(
        "SELECT worker_id, png FROM signature_samples WHERE worker_id=%s", (worker_id,))
    return None if not row else {"workerId": row["worker_id"], "png": row["png"]}


def eligible(role: str) -> List[Dict[str, Any]]:
    """Pracownicy uprawnieni do TEJ roli i mający wzór.

    Bez wzoru nie ma czego nałożyć na kartę, więc taka osoba nie pojawia się
    na liście — dialog tłumaczy wtedy, gdzie wzór narysować.
    """
    kolumna = _rola_na_kolumne(role)
    # Nazwa kolumny pochodzi ze słownika ROLE_KOLUMNA, nie od użytkownika —
    # `_rola_na_kolumne` odrzuca wszystko spoza niego, więc interpolacja
    # nie otwiera wstrzyknięcia.
    rows = query_all(
        f"""SELECT w.id, w.name, w.full_name, s.png
              FROM workers w
              JOIN signature_samples s ON s.worker_id = w.id
             WHERE w.active = true AND w.{kolumna} = true
             ORDER BY w.name""")
    # Dialog pokazuje nazwę roboczą (biuro rozpoznaje po niej osobę), ale
    # na dokument pójdzie `documentName` — i to on ma być widoczny przed
    # kliknięciem, żeby nikt nie odkrył pustego nazwiska dopiero na wydruku.
    return [{"id": r["id"], "name": r["name"],
             "documentName": nazwa_na_dokument(r), "png": r["png"]}
            for r in rows]


# ── Treść podpisywana ───────────────────────────────────────────────
def _tresc_dokumentu(reception_id: str) -> Dict[str, Any]:
    """Wiersz, z którego liczy się odcisk treści.

    Kilogramy liczymy z żywych numerów porządkowych, nie z zapamiętanej
    sumy: korekta wagi po podpisaniu też ma unieważnić podpis.
    """
    row = query_one(
        """SELECT r.reception_no, r.supplier_name, r.received_date,
                  COALESCE((SELECT sum(kg_received) FROM raw_batches
                             WHERE reception_id = r.id
                               AND COALESCE(status,'') <> 'cancelled'), 0) AS kg_total,
                  c.visual, c.temp_chamber, c.temp_meat, c.kg_match, c.notes,
                  c.verdict, c.nc_description, c.nc_action, c.nc_at
             FROM receptions r
             LEFT JOIN reception_checks c ON c.reception_id = r.id
            WHERE r.id = %s""",
        (reception_id,),
    )
    if not row:
        raise HTTPException(404, "Przyjęcie nie istnieje")
    return row


def _tresc_ddfip(reception_id: str) -> tuple[Dict[str, Any], str]:
    rec = query_one("SELECT * FROM ingredient_receptions WHERE id=%s", (reception_id,))
    if not rec:
        raise HTTPException(404, "Przyjęcie nie istnieje")
    if rec.get("cancelled_at"):
        raise HTTPException(409, "Ta dostawa jest cofnięta, nie ma czego podpisać")
    linie = query_all(
        """SELECT COALESCE(s.ingredient_name, i.name) AS name, s.qty_initial AS qty, i.unit,
                  s.batch_no, s.expiry_date::text AS expiry_date, s.id
             FROM ingredient_stock s LEFT JOIN ingredients i ON i.id = s.ingredient_id
            WHERE s.reception_id=%s
           UNION ALL
           SELECT packaging_name, qty::numeric, unit, batch_no, expiry_date, id
             FROM ingredient_reception_packaging WHERE reception_id=%s
            ORDER BY id""", (reception_id, reception_id))
    # Odmowa nie ma wierszy magazynu — jej pozycje siedzą na dokumencie.
    linie = linie or [{**p, "name": p.get("ingredient_name")} for p in rec.get("lines_snapshot") or []]
    return rec, canonical_ddfip(rec, linie)


def _tresc_i_wiersz(doc_type: str, doc_id: str) -> tuple[Dict[str, Any], str]:
    if doc_type == "ingredient_reception":
        return _tresc_ddfip(doc_id)
    row = _tresc_dokumentu(doc_id)
    # Ten sam wiersz jako dostawa i jako kontrola: `signature_hash` wybiera
    # pola po nazwie, a nazwy z obu zestawów nie kolidują.
    return row, canonical_payload(row, row)


def _odcisk(tresc: str) -> str:
    return hashlib.sha256(tresc.encode("utf-8")).hexdigest()


def current_hash(doc_id: str, doc_type: str = "reception_check") -> str:
    """Hash AKTUALNEJ treści dokumentu (dostawa razem z wpisem kontroli)."""
    return _odcisk(_tresc_i_wiersz(doc_type, doc_id)[1])


def nazwa_na_dokument(w: Dict[str, Any]) -> str:
    """Nazwisko, które ma stanąć pod podpisem na dokumencie.

    Kartoteka używa krótkich nazw roboczych („ABY") — dobrych na przyciski
    HMI, bezużytecznych dla kontroli. `full_name` jest pełnym imieniem
    i nazwiskiem, wpisywanym w panelu Pracownicy WYŁĄCZNIE na dokumenty.
    Puste pole spada na nazwę roboczą: brak nazwiska nie może zablokować
    podpisu, bo dostawa nie poczeka na uzupełnienie kartoteki.
    """
    return (w.get("full_name") or "").strip() or w["name"]


# ── Akt podpisania ──────────────────────────────────────────────────
def podpisujacy(role: str, worker_id: str, pin: str) -> tuple[Dict[str, Any], Dict[str, Any]]:
    """Pracownik i jego wzór, gdy WOLNO mu podpisać w tej roli i podał swój PIN."""
    kolumna = _rola_na_kolumne(role)
    w = _pracownik(worker_id)
    # Uprawnienie sprawdzamy PRZED PIN-em: filtr listy w interfejsie nie jest
    # kontrolą dostępu, a odmowa nie może zależeć od tego, czy ktoś zna PIN.
    if not w.get(kolumna):
        raise HTTPException(403, "Pracownik nie ma uprawnienia do tego podpisu")
    wzor = get_sample(worker_id)
    if not wzor:
        raise HTTPException(400, "Pracownik nie ma wzoru podpisu")
    _sprawdz_pin(w, pin)
    return w, wzor


def sign(doc_type: str, doc_id: str, role: str,
         worker_id: str, pin: str) -> Dict[str, Any]:
    _rola_na_kolumne(role)
    if doc_type not in OBSLUGIWANE_DOKUMENTY:
        raise HTTPException(422, "Nieobsługiwany typ dokumentu")
    return zloz(doc_type, doc_id, role, *podpisujacy(role, worker_id, pin))


def zloz(doc_type: str, doc_id: str, role: str,
         w: Dict[str, Any], wzor: Dict[str, Any]) -> Dict[str, Any]:
    """Zapis podpisu osoby sprawdzonej przez `podpisujacy`."""
    h = current_hash(doc_id, doc_type)
    # Podpis pod NIEAKTUALNĄ treścią nie ma sensu — najpierw sprzątamy,
    # inaczej indeks częściowy odrzuciłby drugi aktywny podpis tej roli.
    supersede_if_changed(doc_type, doc_id, h)
    execute(
        """INSERT INTO document_signatures
             (id, doc_type, doc_id, role, worker_id, signer_name, png,
              content_hash, signed_at)
           VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
        (cuid(), doc_type, doc_id, role, w["id"], nazwa_na_dokument(w),
         wzor["png"], h, now_iso()),
    )
    return {"docType": doc_type, "docId": doc_id, "role": role,
            "signerName": nazwa_na_dokument(w), "png": wzor["png"]}


def signatures_for(doc_type: str, doc_id: str) -> List[Dict[str, Any]]:
    """Podpisy do pokazania na EKRANIE: aktywne, a gdzie ich brak — ślad po
    ostatnim unieważnionym.

    BŁĄD Z PRODUKCJI (02.09.2026): biuro podpisało obie kolumny, poprawiło
    temperaturę i podpisy zniknęły bez słowa — kratka wróciła do gołego
    przycisku „Podpisz". Wyglądało to na zgubienie podpisów przez system,
    a nie na skutek własnej poprawki. Unieważnienie jest słuszne, ale
    milczące unieważnienie podkopuje zaufanie do całego mechanizmu.

    Ślad niesie NAZWISKO i DATĘ — dowód, kto podpisywał — ale nigdy
    obrazka: nieważny podpis nie ma prawa wyglądać jak ważny.

    Karta 1.1.1 do druku chodzi osobnym zapytaniem i bierze wyłącznie
    aktywne. Wydrukowany podpis znaczy „podpisano tę treść", więc po
    zmianie danych kratka ma zostać pusta.
    """
    rows = query_all(
        """SELECT role, worker_id, signer_name, png, signed_at, superseded_at
             FROM document_signatures
            WHERE doc_type=%s AND doc_id=%s
            ORDER BY signed_at""",
        (doc_type, doc_id),
    )
    # ORDER BY signed_at → w każdej roli zostaje wpis NAJNOWSZY. Trzy
    # podejścia do jednej kolumny to nie trzy kratki na ekranie.
    aktywne: Dict[str, Any] = {}
    slady: Dict[str, Any] = {}
    for r in rows:
        (aktywne if r["superseded_at"] is None else slady)[r["role"]] = r

    wybrane = [(r, True) for r in aktywne.values()]
    wybrane += [(r, False) for rola, r in slady.items() if rola not in aktywne]
    wybrane.sort(key=lambda x: x[0]["signed_at"] or "")

    # `workerId` jest potrzebny ekranowi, żeby ostrzec „ta sama osoba
    # podpisze obie role" — bez niego ostrzeżenie nigdy by się nie pokazało.
    return [{"role": r["role"], "workerId": r["worker_id"],
             "signerName": r["signer_name"],
             "png": r["png"] if czynny else None,
             "active": czynny,
             "signedAt": r["signed_at"].isoformat() if r["signed_at"] else None}
            for r, czynny in wybrane]


def supersede_if_changed(doc_type: str, doc_id: str, new_hash: str) -> int:
    """Unieważnia aktywne podpisy, których treść się rozjechała.

    Nie kasujemy wierszy: ślad, że ktoś podpisał POPRZEDNIĄ wersję, jest
    częścią historii dokumentu i przy sporze bywa najważniejszy. Zapis bez
    zmiany treści nie rusza niczego — biuro klika „Zapisz" także wtedy,
    gdy tylko obejrzało wpis.
    """
    rows = query_all(
        "SELECT id FROM document_signatures WHERE doc_type=%s AND doc_id=%s "
        "AND superseded_at IS NULL AND content_hash <> %s",
        (doc_type, doc_id, new_hash),
    )
    for r in rows:
        execute("UPDATE document_signatures SET superseded_at=%s WHERE id=%s",
                (now_iso(), r["id"]))
    return len(rows)

# ── Weryfikacja dla kontroli ────────────────────────────────────────
def weryfikacja(doc_type: str, doc_id: str) -> Dict[str, Any]:
    """Komplet dowodowy dla jednego dokumentu — pod kontrolę weterynaryjną.

    Odpowiada na pytanie „jak udowodnisz, kto to podpisał": oddaje KAŻDY
    podpis, także unieważniony, z nazwiskiem, sekundą złożenia i odciskiem
    treści, pod którą powstał.

    Kluczowa jest `tresc` — dokładnie ten tekst, z którego liczony jest
    SHA-256. Kontroler nie musi nam wierzyć: może wziąć ten tekst,
    policzyć sha256 dowolnym narzędziem i porównać z `contentHash`
    podpisu. To jedyny sposób, żeby dowód nie opierał się na naszym
    słowie honoru.

    `zgodny` mówi, czy podpis dotyczy treści AKTUALNEJ. Niezgodny podpis
    nie jest fałszywy — dotyczy wcześniejszej wersji zapisu i właśnie
    dlatego został unieważniony.
    """
    if doc_type not in OBSLUGIWANE_DOKUMENTY:
        raise HTTPException(422, "Nieobsługiwany typ dokumentu")
    row, tresc = _tresc_i_wiersz(doc_type, doc_id)
    teraz = _odcisk(tresc)

    rows = query_all(
        """SELECT role, worker_id, signer_name, content_hash,
                  signed_at, superseded_at
             FROM document_signatures
            WHERE doc_type=%s AND doc_id=%s
            ORDER BY signed_at""",
        (doc_type, doc_id),
    )
    podpisy = [{
        "role": r["role"],
        "signerName": r["signer_name"],
        "workerId": r["worker_id"],
        "signedAt": r["signed_at"].isoformat() if r["signed_at"] else None,
        "contentHash": r["content_hash"],
        "zgodny": r["content_hash"] == teraz,
        "active": r["superseded_at"] is None,
        "supersededAt": (r["superseded_at"].isoformat()
                         if r["superseded_at"] else None),
    } for r in rows]

    return {
        "docType": doc_type,
        "docId": doc_id,
        "receptionNo": row.get("reception_no"),
        "supplierName": row.get("supplier_name"),
        "receivedDate": (row["received_date"].isoformat()
                         if row.get("received_date") else None),
        "tresc": tresc,
        "currentHash": teraz,
        "algorytm": "SHA-256",
        "signatures": podpisy,
    }
