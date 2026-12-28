"""Endpointy WZ (Wydanie Zewnętrzne)."""
from urllib.parse import quote

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import Response

from app.auth.audit import _subject_label
from app.db import query_one
from app.services import ceny_wz_service
from app.services import wz_service as svc
from app.services.pdf_zapas import pdf_dokumentu
from app.utils.doc_pdf import doc_pdf_filename, krotka_nazwa_klienta

router = APIRouter(prefix="/api/wz", tags=["wz"])


@router.post("")
def generate(body: dict):
    return svc.generate_wz(
        source_type=body.get("sourceType"),
        source_id=body.get("sourceId"),
        buyer=body.get("buyer") or {},
        items=body.get("items") or [],
        valued=bool(body.get("valued", True)),
        place=body.get("place"),
        issued_date=body.get("issuedDate"),
        release_date=body.get("releaseDate"),
        notes=body.get("notes", ""),
    )


@router.get("")
def list_docs():
    return svc.list_wz()


# UWAGA: /next-number musi stać PRZED /{wz_id}
@router.get("/next-number")
def next_number(when: str = ""):
    """Numer, który dostanie NASTĘPNY wystawiony WZ (bez rezerwacji).

    Formularz pokazuje go od razu w nagłówku — jak w programach do
    fakturowania. Po anulowaniu numer wraca do puli, więc podpowiedź musi
    czytać tę samą kolejkę co zapis.
    """
    return svc.next_wz_number(when)


@router.get("/{wz_id}/pdf")
def pdf(wz_id: str):
    doc = svc.get_wz(wz_id)  # 404, gdy nie istnieje
    try:
        data = pdf_dokumentu("wz", wz_id)
    except RuntimeError as exc:
        raise HTTPException(500, str(exc))
    order_id = doc.get("source_id") if (doc.get("source_type") or "") == "order" else None
    filename = doc_pdf_filename("WM" if doc.get("doc_series") == "WM" else "WZ",
                                krotka_nazwa_klienta(order_id, doc.get("buyer_name") or ""), doc.get("number") or wz_id)
    return Response(
        content=data,
        media_type="application/pdf",
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(filename)}"},
    )


@router.get("/podglad/{rodzaj}/{doc_id}")
def podglad_druku(rodzaj: str, doc_id: str):
    """Adres strony wydruku z tokenem tylko do odczytu (2 min) — podgląd w PROTRIMA
    otwiera ją w ramce zamiast czekać, aż serwer złoży PDF. To ta sama strona,
    z której `render_url_to_pdf` robi PDF, więc podgląd = wydruk."""
    import re
    from app.auth.render_token import make_render_token
    if rodzaj not in ("wz", "cmr", "hdi", "pojemniki") or not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", doc_id or ""):
        raise HTTPException(400, "Nieprawidłowy dokument")
    return {"sciezka": f"/office/{rodzaj}/{doc_id}/druk?pdf=1&render_token={make_render_token(ttl=120)}"}


@router.get("/stock/finished-goods")
def stock_fg(client_id: str = ""):
    """`client_id` — po to, by nazwa pozycji na ekranie była TĄ, którą
    wystawi dokument dla tego odbiorcy (kartoteka nazw)."""
    return svc.stock_finished_goods(client_id=client_id)


@router.get("/stock/raw")
def stock_raw():
    return svc.stock_raw()


@router.get("/ceny-pracownicze")
def ceny_pracownicze():
    """Podpowiedź do okna „Zakup pracownika”: zakup partii + 1 zł za kg."""
    return svc.ceny_pracownicze()


@router.get("/stock/stan-surowca")
def stan_surowca(zuzyte: bool = False):
    """Magazyn surowca PROTRIMA: towary, partie, przychód, stan, termin, cena."""
    from app.services.stan_surowca_service import stan_surowca as pobierz
    return pobierz(zuzyte=zuzyte)


@router.get("/stock/raw/card")
def stock_raw_card(stock_type: str, stock_id: str):
    """Kartoteka partii dla wiersza Magazynu surowca (klik wiersza)."""
    from app.services import stock_card_service
    return stock_card_service.stock_card(stock_type, stock_id)


@router.post("/manual")
def manual(body: dict):
    items = [
        {"stock_type": it.get("stockType"), "stock_id": it.get("stockId"),
         "name": it.get("name"), "unit": it.get("unit"), "qty": it.get("qty"),
         "price": it.get("price"), "batch_no": it.get("batchNo"),
         "kg_per_unit": it.get("kgPerUnit"), "containers": it.get("containers"),
         "production_date": it.get("productionDate"),
         "vat_rate": it.get("vatRate"), "line_id": it.get("lineId")}
        for it in (body.get("items") or [])
    ]
    return svc.create_manual_wz(
        buyer=body.get("buyer") or {},
        selections=items,
        order_id=(body.get("orderId") or "").strip() or None,
        valued=bool(body.get("valued", True)),
        place=body.get("place"),
        issued_date=body.get("issuedDate"),
        release_date=body.get("releaseDate"),
        currency=(body.get("currency") or "PLN"),
        eur_rate=body.get("eurRate"),
        notes=body.get("notes", ""),
        # Palety na poziomie dokumentu — bez tego przepisania nigdy nie
        # docierały do bazy i saldo pojemników nie widziało palet (prod
        # 2026-07-29: serwis i front je miały, route je gubił).
        pallets_h1=int(body.get("palletsH1") or 0),
        pallets_other=int(body.get("palletsOther") or 0),
        # None = brak wpisu (weź sumę z pozycji); 0 to ŚWIADOME zero.
        containers_total=(None if body.get("containersTotal") is None
                          else int(body["containersTotal"])),
        pallets_other_kind=body.get("palletsOtherKind") or None,
        # Zakup pracownika: {"workerId", "amount"} — WZ używa camelCase
        # w body (bez toSnake), więc czytamy klucz tak, jak przyszedł.
        payroll_deduction=body.get("payrollDeduction") or None,
    )


@router.patch("/{wz_id}/prices")
def update_prices(wz_id: str, body: dict, request: Request):
    """Uzupełnienie cen; `currency`/`eur_rate` opcjonalnie przestawiają walutę."""
    return svc.update_wz_prices(
        wz_id,
        body.get("prices") or [],
        currency=body.get("currency"),
        eur_rate=body.get("eur_rate"),
        operator=_subject_label(getattr(request.state, "subject", None)) or "",
    )


@router.patch("/{wz_id}/wydruk")
def ustaw_wydruk(wz_id: str, body: dict):
    """Co pokazać na wydruku: zbiorczo wg mięsa albo wszystkie pozycje, z własnymi nazwami."""
    from app.services.wz_wydruk import ustaw_wydruk as ustaw
    return ustaw(wz_id, body.get("tryb"), body.get("nazwy") or [])


@router.patch("/{wz_id}/lines")
def update_lines(wz_id: str, body: dict):
    return svc.update_wz_lines(wz_id, body.get("edits") or [])


@router.get("/{wz_id}/pozycje")
def opis_pozycji(wz_id: str):
    """Okno „Dopisz pozycję”: waluta, para WM/WZ klienta, czy wolno dopisać z ręki."""
    from app.services.wz_pozycje_dodatkowe import opis_dokumentu
    return opis_dokumentu(wz_id)


@router.post("/{wz_id}/pozycje")
def dopisz_pozycje(wz_id: str, body: dict):
    """Dopisz pozycję z ręki albo z magazynu surowca do wystawionej WZ/WM
    (także z kursu) — reguły WM/WZ w `wz_pozycje_dodatkowe`."""
    from app.services.wz_pozycje_dodatkowe import dopisz_pozycje as dopisz
    return dopisz(wz_id, body or {})


@router.delete("/{wz_id}/pozycje/{line_id}")
def usun_pozycje(wz_id: str, line_id: str):
    from app.services.wz_pozycje_dodatkowe import usun_pozycje as usun
    return usun(wz_id, line_id)


@router.patch("/{wz_id}/cancel")
def cancel(wz_id: str):
    """Anuluj WZ: pełny zwrot wszystkich pozycji na magazyn, dokument
    zostaje (status 'anulowany'), nie jest usuwany."""
    return svc.cancel_wz(wz_id)


@router.get("/from-order/{order_id}/preview")
def from_order_preview(order_id: str):
    """Pozycje przyszłego WZ z zamówienia (do okna cen) — bez tworzenia dokumentu."""
    return svc.preview_order_wz(order_id)


@router.get("/from-order/{order_id}/picks")
def from_order_picks(order_id: str):
    """Wiersze magazynu pod „Wystaw WZ" na zamówieniu.

    Zamówienie przenosi się do ZWYKŁEGO formularza WZ, więc oddajemy to,
    czym ten formularz operuje: wiersze magazynu wyrobu gotowego z sugerowaną
    ilością, plus dane nabywcy.
    """
    return svc.picks_from_order(order_id)


@router.post("/from-order")
def from_order(body: dict):
    order_id = (body.get("orderId") or "").strip()
    if not order_id:
        raise HTTPException(400, "orderId wymagany")
    return svc.create_wz_from_order(
        order_id,
        valued=bool(body.get("valued", False)),
        currency=(body.get("currency") or "PLN"),
        eur_rate=body.get("eurRate"),
        prices=body.get("prices") or None,
    )


@router.get("/{wz_id}")
def get(wz_id: str):
    doc = svc.get_wz(wz_id)
    # Zakup pracownika schodzi z wypłaty — na wydruku nie ma ramki „do zapłaty gotówką”.
    doc["z_wyplaty"] = bool(query_one(
        "SELECT 1 FROM worker_deductions WHERE source_type='wz' AND source_id=%s AND status<>'cancelled'", (wz_id,)))
    if doc.get("split_scope") == "wz_klienta":
        # Zapamiętane ceny klienta — podpowiedź w oknie cen (komputer i telefon).
        o = query_one("SELECT client_id FROM client_orders WHERE id=%s", (doc.get("source_id"),)) or {}
        doc["cennik"] = ceny_wz_service.do_papierow(o.get("client_id"))
    return doc
