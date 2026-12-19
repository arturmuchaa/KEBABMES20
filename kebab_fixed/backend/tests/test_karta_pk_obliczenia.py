"""Karta PK — czyste obliczenia (bez bazy): udział mięsa, wsady, FIFO."""
from datetime import date

from app.services.karta_pk.obliczenia import Pula, fifo, podzial_po_rowno, udzial_miesa, wsady_z_partii


def _pula(ref, dzien, zostalo, seq=None, expiry=None):
    return Pula(kind="ingredient_stock", ref=ref, df_no=f"DF/{ref}", received_date=dzien,
                seq=seq or (dzien.month, dzien.day), expiry=expiry, supplier_batch_no=None, zostalo=zostalo)


def test_udzial_miesa_kirmizi():
    assert round(udzial_miesa([1.5, 1.75, 2.5, 1.5, 0.5, 0.1, 18, 1, 0.1]), 4) == 0.7877


def test_udzial_miesa_bez_skladnikow():
    assert udzial_miesa([]) == 1.0
    assert udzial_miesa([0, 0]) == 1.0


def test_wsady():
    assert wsady_z_partii("201126 723/728") == ["723", "728"]
    assert wsady_z_partii("271126 743") == ["743"]
    assert wsady_z_partii("743") == ["743"]
    assert wsady_z_partii("") == []


def test_podzial_po_rowno():
    assert podzial_po_rowno(2375.0, ["723", "728"]) == {"723": 1187.5, "728": 1187.5}
    trzy = podzial_po_rowno(100.0, ["a", "b", "c"])
    assert round(sum(trzy.values()), 3) == 100.0
    assert trzy["a"] == 33.3


def test_fifo_dzieli_na_dwie_dostawy():
    a = _pula("A", date(2026, 11, 1), 2.0)
    b = _pula("B", date(2026, 11, 7), 5.0)
    rozpis, brak = fifo(3.2, [b, a])
    assert [(p.ref, q) for p, q in rozpis] == [("A", 2.0), ("B", 1.2)]
    assert brak == 0


def test_fifo_niedobor():
    a = _pula("A", date(2026, 11, 1), 2.0)
    rozpis, brak = fifo(10, [a])
    assert [(p.ref, q) for p, q in rozpis] == [("A", 2.0)]
    assert brak == 8.0


def test_fifo_ten_sam_dzien_po_numerze():
    d = date(2026, 11, 3)
    p3 = _pula("3", d, 5.0, seq=(11, 3))
    p1 = _pula("1", d, 5.0, seq=(11, 1))
    rozpis, _ = fifo(1, [p3, p1])
    assert rozpis[0][0].ref == "1"


def test_fifo_pomija_puste_pule():
    a = _pula("A", date(2026, 11, 1), 0)
    b = _pula("B", date(2026, 11, 2), 3.0)
    rozpis, brak = fifo(1, [a, b])
    assert [(p.ref, q) for p, q in rozpis] == [("B", 1.0)]
