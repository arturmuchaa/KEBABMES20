"""Wyprodukowano, na faktury, na WZ — kilogramy i sztuki wyrobu gotowego (właściciel 25.12.2026).

Tylko czyta. Produkcja = to, co przybyło w Wyrobie gotowym w dniu produkcji: dziś wpis ręczny biura,
a po włączeniu skanów także zeskanowane sztuki (skan księguje je w tej samej tabeli). Spis z natury to nie produkcja.
Wydania = wysyłki po załadunku. Podział na fakturę i WZ jest zamrożony przy kursie, więc WM i WZ klienta
nigdy nie liczą się dwa razy.
"""
from datetime import date
from typing import Any, Dict, List

from fastapi import HTTPException

from app.db import query_all, query_one

MIARY = ("produkcja", "faktury", "wz", "usluga", "bezPodzialu", "bezDokumentow")
MAX_DNI = 400
# Faktury z Subiekta spinamy z wysyłkami od Nowego Roku; wcześniejsze robiono poza programem.
FAKTURY_OD = "2027-01-01"

_PRODUKCJA = """
SELECT fg.produced_date AS dzien, COALESCE(NULLIF(btrim(fg.product_type_name),''),'Bez rodzaju') AS rodzaj,
       SUM(fg.qty - COALESCE(s.szt,0)) AS szt, SUM((fg.qty - COALESCE(s.szt,0)) * COALESCE(fg.kg_per_unit,0)) AS kg
  FROM finished_goods fg
  LEFT JOIN (SELECT batch_id, SUM(CASE WHEN movement_type='OUT' THEN -abs(qty) ELSE abs(qty) END) AS szt
               FROM stock_movements WHERE product_type='finished_goods' AND source_type='inwentaryzacja'
              GROUP BY batch_id) s ON s.batch_id=fg.id
 WHERE fg.produced_date BETWEEN %s AND %s
 GROUP BY 1, 2"""

# Jeden wiersz na WM: dokument mógł powstać przed kursem, więc łączymy przez `wz_id`.
_WYSYLKI = """
SELECT DISTINCT ON (w.id) w.id, left(COALESCE(NULLIF(w.release_date,''), w.issued_date),10) AS dzien, w.lines,
       lo.loading_id, lo.order_id, lo.document_snapshot->'lines' AS podzial
  FROM wz_documents w LEFT JOIN loading_orders lo ON lo.wz_id=w.id
 WHERE w.doc_series='WM' AND w.source_type<>'manual' AND COALESCE(w.status,'')<>'anulowany'
   AND left(COALESCE(NULLIF(w.release_date,''), w.issued_date),10) BETWEEN %s AND %s
 ORDER BY w.id, lo.loading_id"""

# Zakup pracownika to ręczne WM: liczy się jak samodzielne WZ, nie jak wysyłka z kursu.
# WZ klienta z podziału jest częścią WM powyżej; tu tylko samodzielne WZ (ręczne, sprzed podziałów).
_WZ_OSOBNE = """
SELECT left(COALESCE(NULLIF(release_date,''), issued_date),10) AS dzien, lines FROM wz_documents
 WHERE (COALESCE(doc_series,'WZ')<>'WM' OR source_type='manual') AND split_scope IS NULL AND COALESCE(status,'')<>'anulowany'
   AND left(COALESCE(NULLIF(release_date,''), issued_date),10) BETWEEN %s AND %s"""

_BEZ_DOKUMENTOW = """
SELECT to_char(l.finished_at AT TIME ZONE 'Europe/Warsaw','YYYY-MM-DD') AS dzien, lo.pozycje
  FROM loading_orders lo JOIN loadings l ON l.id=lo.loading_id
 WHERE lo.wz_id IS NULL AND lo.wz_status='do_wystawienia'
   AND (l.finished_at AT TIME ZONE 'Europe/Warsaw')::date BETWEEN %s AND %s"""

_MA_FAKTURE = """
SELECT loading_id, order_id FROM faktury_subiekt WHERE status='wystawiona' AND loading_id = ANY(%s)
UNION SELECT x.loading_id, x.order_id FROM faktury_dostawy x JOIN faktury_subiekt f ON f.id=x.faktura_id
       WHERE f.status='wystawiona' AND x.loading_id = ANY(%s)
UNION SELECT d.source_id, k.order_id FROM rozl_dokumenty d
        CROSS JOIN LATERAL jsonb_object_keys(COALESCE(d.kurs_zamowienia,'{}'::jsonb)) AS k(order_id)
       WHERE d.ksiega='fv' AND d.zrodlo='kurs' AND d.usuniety_at IS NULL AND d.source_id = ANY(%s)"""


def _zero() -> Dict[str, Dict[str, float]]:
    return {m: {"kg": 0.0, "szt": 0} for m in MIARY}


class _Suma:
    def __init__(self) -> None:
        self.razem, self.dni, self.rodzaje = _zero(), {}, {}

    def dodaj(self, dzien: Any, rodzaj: Any, miara: str, szt: float, kg: float) -> None:
        if not szt and not kg:
            return
        nazwa = (rodzaj or "").strip() or "Bez rodzaju"
        for m in (self.razem, self.dni.setdefault(str(dzien), _zero()), self.rodzaje.setdefault(nazwa, _zero())):
            m[miara]["kg"] += float(kg)
            m[miara]["szt"] += int(szt)


def _gotowe(m: Dict[str, Dict[str, float]]) -> Dict[str, Dict[str, float]]:
    return {k: {"kg": round(v["kg"], 3), "szt": int(v["szt"])} for k, v in m.items()}


def _z_dokumentu(suma: _Suma, dzien: str, linie: List[Dict[str, Any]], miara: str) -> None:
    """Linie dokumentu znają partię magazynu, a nie rodzaj — rodzaj bierzemy z partii."""
    wyrob = [l for l in linie or [] if l.get("stock_type") == "fg"]
    ids = [l["stock_id"] for l in wyrob if l.get("stock_id")]
    rodzaje = {r["id"]: r["product_type_name"] for r in
               query_all("SELECT id, product_type_name FROM finished_goods WHERE id = ANY(%s)", (ids,))} if ids else {}
    for l in wyrob:
        szt = float(l.get("qty") or 0)
        kg = l.get("total_kg")
        suma.dodaj(dzien, rodzaje.get(l.get("stock_id")), miara, szt,
                   float(kg) if kg is not None else szt * float(l.get("kg_per_unit") or 0))


def _bez_faktury(kursy: Dict[tuple, float]) -> Dict[str, Any]:
    ids = sorted({k[0] for k in kursy})
    maja = {(r["loading_id"], r["order_id"]) for r in query_all(_MA_FAKTURE, (ids, ids, ids))} if ids else set()
    brak = [kg for k, kg in kursy.items() if k not in maja]
    return {"kg": round(sum(brak), 3), "wysylki": len(brak)}


def ruch(od: date, do: date) -> Dict[str, Any]:
    if od > do:
        raise HTTPException(400, "Data „od” jest późniejsza niż „do”")
    if (do - od).days > MAX_DNI:
        raise HTTPException(400, "Okres może mieć najwyżej 400 dni")
    okres, suma, na_fakture = (od.isoformat(), do.isoformat()), _Suma(), {}

    for r in query_all(_PRODUKCJA, okres):
        suma.dodaj(r["dzien"], r["rodzaj"], "produkcja", r["szt"] or 0, r["kg"] or 0)

    for w in query_all(_WYSYLKI, okres):
        if not w["podzial"]:
            _z_dokumentu(suma, w["dzien"], w["lines"], "bezPodzialu")
            continue
        fv_kg = 0.0
        for l in w["podzial"]:
            szt, waga = int(l.get("qty") or 0), float(l.get("kg_per_unit") or 0)
            def dodaj(miara: str, n: int) -> None:
                suma.dodaj(w["dzien"], l.get("product_type_name"), miara, n, n * waga)
            if l.get("usluga"):
                dodaj("usluga", szt)
            elif l.get("qty_invoice") is None:
                dodaj("bezPodzialu", szt)
            else:
                fv = min(szt, int(l["qty_invoice"]))
                dodaj("faktury", fv)
                dodaj("wz", szt - fv)
                fv_kg += fv * waga
        if fv_kg > 0 and w["dzien"] >= FAKTURY_OD:
            na_fakture[(w["loading_id"], w["order_id"])] = fv_kg

    for w in query_all(_WZ_OSOBNE, okres):
        _z_dokumentu(suma, w["dzien"], w["lines"], "wz")

    for w in query_all(_BEZ_DOKUMENTOW, okres):
        _z_dokumentu(suma, w["dzien"], [{"stock_type": "fg", "stock_id": p.get("stock_id"), "qty": p.get("szt"),
                                         "kg_per_unit": p.get("kg_per_unit")} for p in w["pozycje"] or []], "bezDokumentow")

    stan = query_one("SELECT COALESCE(SUM(qty_available),0) AS szt, COALESCE(SUM(qty_available*COALESCE(kg_per_unit,0)),0) AS kg "
                     "FROM finished_goods WHERE qty_available>0")
    return {"od": okres[0], "do": okres[1], "razem": _gotowe(suma.razem),
            "stan": {"kg": round(float(stan["kg"]), 3), "szt": int(stan["szt"])},
            "bezFaktury": _bez_faktury(na_fakture),
            "dni": [{"data": d, **_gotowe(m)} for d, m in sorted(suma.dni.items(), reverse=True)],
            "rodzaje": [{"nazwa": n, **_gotowe(m)} for n, m in
                        sorted(suma.rodzaje.items(), key=lambda x: (-x[1]["produkcja"]["kg"], x[0]))]}
