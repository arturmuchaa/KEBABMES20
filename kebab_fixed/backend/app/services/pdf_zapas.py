"""Zapas gotowych PDF-ów dokumentów (HDI, WZ/WM, CMR, druki palet).

Każdy PDF to osobne uruchomienie Chrome (2–9 s), więc druk zbiorczy 20 HDI
kazał biuru czekać blisko minutę (właściciel 22.12.2026). Dokument prawie nigdy
się nie zmienia po wystawieniu — robimy PDF raz, w tle, i oddajemy gotowy.

Papier nie może być nieaktualny ani niepełny, dlatego:
- kluczem jest skrót DOKŁADNIE tych danych, z których strona wydruku rysuje
  dokument, plus wersja ekranów (index.html) — każda zmiana daje nowy klucz;
- dane sprawdzamy przed i po rysowaniu — zmiana w trakcie = nie zapisujemy;
- strona wpisuje numer dokumentu w tytuł dopiero, gdy jest gotowa. Bez tego
  tytułu w PDF (błąd, „Ładowanie…”) plik oddajemy jak dotąd, ale nie zapisujemy.
"""
import fcntl
import hashlib
import json
import os
import tempfile
import threading
import time
from pathlib import Path
from typing import Any, Callable, Dict, Tuple

from app.config import settings
from app.db import query_all
from app.logging_config import get_logger
from app.services import pdf_render

logger = get_logger(__name__)

DNI_W_ZAPASIE = 14
#: Ile ostatnich dokumentów każdego rodzaju trzymamy gotowych z wyprzedzeniem.
GODZIN_WSTECZ, NAJWIECEJ = 48, 60
CO_ILE_S = 5


def _dane_hdi(i: str) -> Any:
    from app.services.hdi_service import get_hdi
    return get_hdi(i)


def _dane_wz(i: str) -> Any:
    from app.services.wz_service import get_wz
    return get_wz(i)


def _dane_cmr(i: str) -> Any:
    from app.services.cmr_service import get_cmr, get_cmr_layout
    return {**get_cmr(i), "_uklad": get_cmr_layout()}


def _dane_palet(i: str) -> Any:
    from app.services.container_docs_service import get_doc
    return get_doc(i)


#: rodzaj → (dane strony, ścieżka strony wydruku, tabela)
RODZAJE: Dict[str, Tuple[Callable[[str], Any], str, str]] = {
    "hdi": (_dane_hdi, "/office/hdi/{}/druk?pdf=1", "hdi_documents"),
    "wz": (_dane_wz, "/office/wz/{}/druk?pdf=1", "wz_documents"),
    "cmr": (_dane_cmr, "/office/cmr/{}/druk?pdf=1", "cmr_documents"),
    "palety": (_dane_palet, "/office/pojemniki/{}/druk?pdf=1", "container_docs"),
}


def _katalog() -> Path:
    k = Path(os.environ.get("PDF_ZAPAS_DIR") or Path(tempfile.gettempdir()) / f"kebab-pdf-zapas-{os.getuid()}")
    k.mkdir(mode=0o700, parents=True, exist_ok=True)
    if k.stat().st_uid != os.getuid():
        raise OSError(f"Katalog zapasu PDF należy do kogoś innego: {k}")
    return k


def _wersja_ekranow() -> str:
    try:
        return hashlib.sha256((Path(settings.dist_dir) / "index.html").read_bytes()).hexdigest()
    except OSError:
        return ""


def _klucz(rodzaj: str, doc_id: str, dane: Any) -> str:
    tresc = json.dumps([rodzaj, doc_id, _wersja_ekranow(), dane], sort_keys=True, default=str, ensure_ascii=False)
    return f"{rodzaj}-{hashlib.sha256(tresc.encode()).hexdigest()}.pdf"


def _gotowy(pdf: bytes, numer: str) -> bool:
    return bool(numer) and f"/Title ({numer})".encode() in pdf


def pdf_dokumentu(rodzaj: str, doc_id: str) -> bytes:
    """PDF z zapasu albo narysowany teraz (i odłożony). Błąd zapasu nie blokuje druku."""
    pobierz, sciezka, _ = RODZAJE[rodzaj]
    dane = pobierz(doc_id)
    plik = None
    try:
        plik = _katalog() / _klucz(rodzaj, doc_id, dane)
        pdf = plik.read_bytes()
        os.utime(plik)
        return pdf
    except FileNotFoundError:
        pass
    except OSError as exc:
        logger.warning("pdf.zapas.odczyt", extra={"powod": str(exc)})
    pdf = pdf_render.render_url_to_pdf(settings.self_base_url + sciezka.format(doc_id))
    try:
        if plik is not None and _gotowy(pdf, str(dane.get("number") or "")) \
                and _katalog() / _klucz(rodzaj, doc_id, pobierz(doc_id)) == plik:
            tmp = plik.with_suffix(f".{os.getpid()}-{threading.get_ident()}.tmp")
            tmp.write_bytes(pdf)
            os.replace(tmp, plik)
    except Exception as exc:  # noqa: BLE001 — zapas jest dodatkiem, papier już mamy
        logger.warning("pdf.zapas.zapis", extra={"powod": str(exc)})
    return pdf


def przygotuj_ostatnie(widziane: Dict[Tuple[str, str], int]) -> int:
    """Jeden obieg w tle: narysuj świeże dokumenty, których nie ma w zapasie.

    `widziane` liczy próby — dokument, którego nie da się odłożyć, próbujemy
    dwa razy i zostawiamy; na żądanie biura i tak narysuje się normalnie."""
    zrobione = 0
    for rodzaj, (pobierz, _, tabela) in RODZAJE.items():
        for r in query_all(f"SELECT id FROM {tabela} WHERE created_at > now() - make_interval(hours => %s) "
                           "AND COALESCE(status,'') <> 'anulowany' ORDER BY created_at DESC LIMIT %s",
                           (GODZIN_WSTECZ, NAJWIECEJ)):
            klucz = _klucz(rodzaj, r["id"], pobierz(r["id"]))
            if widziane.get((rodzaj, klucz), 0) >= 2:
                continue
            if (_katalog() / klucz).exists():
                widziane[(rodzaj, klucz)] = 2
                continue
            widziane[(rodzaj, klucz)] = widziane.get((rodzaj, klucz), 0) + 1
            pdf_dokumentu(rodzaj, r["id"])
            zrobione += 1
    return zrobione


def posprzataj() -> None:
    granica = time.time() - DNI_W_ZAPASIE * 86400
    for p in _katalog().iterdir():
        if p.suffix in (".pdf", ".tmp") and p.stat().st_mtime < granica:
            p.unlink(missing_ok=True)


def _slad() -> tuple:
    """Tani znak „coś się zmieniło”: doszedł dokument albo wydanie podmieniło ekrany
    (serwer startuje przed nimi — 22.12.2026 pierwsze HDI rysowały się ze starych)."""
    return (_wersja_ekranow(),) + tuple(tuple(query_all(f"SELECT count(*) AS n, max(created_at) AS m FROM {t} "
                                 "WHERE created_at > now() - interval '48 hours'")[0].values())
                 for _, _, t in RODZAJE.values())


def _petla(stop: threading.Event) -> None:
    widziane: Dict[Tuple[str, str], int] = {}
    slad, ostatnio, zamek = None, 0.0, None
    while not stop.wait(CO_ILE_S):
        try:
            if zamek is None:  # jeden proces na serwer; reszta czeka, aż ten zniknie
                f = open(_katalog() / "zamek", "w")
                try:
                    fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
                except OSError:
                    f.close()
                    continue
                zamek = f
                posprzataj()
            teraz = _slad()
            if teraz != slad or time.time() - ostatnio > 300:
                przygotuj_ostatnie(widziane)
                slad, ostatnio = teraz, time.time()
        except Exception as exc:  # noqa: BLE001 — tło nie może się wywrócić
            logger.warning("pdf.zapas.tlo", extra={"powod": str(exc)})
            stop.wait(30)


def uruchom() -> threading.Event:
    """Start tła (raz na proces). Bez Chrome albo bez zbudowanych ekranów — nic."""
    stop = threading.Event()
    if os.environ.get("PDF_ZAPAS", "1") != "0" and pdf_render.find_chrome() and _wersja_ekranow():
        threading.Thread(target=_petla, args=(stop,), name="pdf-zapas", daemon=True).start()
    return stop
