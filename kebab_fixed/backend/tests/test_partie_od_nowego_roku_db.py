"""Numery partii od 1 stycznia 2027 zaczynają się od 1 (właściciel 25.12.2026). Dane fikcyjne."""
from app.db import execute, query_one
from app.models.raw_batches import RawBatchCreate
from app.services.mixing_service import seasoned_batch_no_from_raw
from app.services.raw_batches_service import cancel_batch, create_batch, next_batch_number
from tests.test_numeracja_ciagla_db import _dostawca


def _partia(dzien, numer="", **kw):
    return create_batch(RawBatchCreate(supplierId="sup-ciag", kgReceived=500, pricePerKg=5,
                                       receivedDate=dzien, internalBatchNo=numer, **kw))


def _start(db):
    _dostawca()
    execute("INSERT INTO sequences (key,value) VALUES ('batch_seq',801) ON CONFLICT (key) DO UPDATE SET value=801")
    execute("INSERT INTO sequences (key,value) VALUES ('service_batch_seq',56) ON CONFLICT (key) DO UPDATE SET value=56")


def test_nowy_rok_od_jedynki_a_grudzien_liczy_dalej(db):
    _start(db)
    assert next_batch_number(dzien="2027-01-02")["suggestedBatchNo"] == "1"
    assert _partia("2027-01-02")["internal_batch_no"] == "1"
    # dostawa z grudnia wpisana już po Nowym Roku zostaje w starej serii
    assert next_batch_number(dzien="2026-12-31")["suggestedBatchNo"] == "802"
    assert _partia("2026-12-31")["internal_batch_no"] == "802"
    assert _partia("2027-01-03")["internal_batch_no"] == "2"


def test_usluga_bierze_numer_ze_wspolnej_kolejki(db):
    """Od 2027 towar na usługę ma zwykły numer partii, bez osobnej serii „U” (właściciel 2.01.2027)."""
    _start(db)
    assert _partia("2027-01-02", isService=True, materialTypeId="mat-mieso-zs")["internal_batch_no"] == "1"
    assert _partia("2027-01-02")["internal_batch_no"] == "2"


def test_zwolniony_numer_wraca_do_swojego_roku(db):
    _start(db)
    stara, nowa = _partia("2026-12-31"), _partia("2027-01-02")
    cancel_batch(stara["id"]); cancel_batch(nowa["id"])
    assert _partia("2027-01-02")["internal_batch_no"] == "1"
    assert _partia("2026-12-31")["internal_batch_no"] == "802"


def test_zajety_numer_nie_zatrzymuje_przyjecia(db):
    _start(db)
    _partia("2026-07-01", "404")
    execute("INSERT INTO sequences (key,value) VALUES ('batch_seq:2027',403)")
    assert next_batch_number(dzien="2027-06-20")["suggestedBatchNo"] == "405"
    assert _partia("2027-06-20")["internal_batch_no"] == "405"


def test_stary_numer_wpisany_z_przyzwyczajenia_nie_przestawia_licznika(db):
    _start(db)
    _partia("2027-01-02"); _partia("2027-01-02", "803")
    assert _partia("2027-01-02")["internal_batch_no"] == "2"
    _partia("2027-01-02", "5")
    assert _partia("2027-01-02")["internal_batch_no"] == "6"


def test_partia_48_i_uslugowa_48u_to_dwie_rozne_partie():
    zwykla, usluga = ({"internal_batch_seq": 48, "internal_batch_no": n} for n in ("48", "48U"))
    assert seasoned_batch_no_from_raw([zwykla, usluga]) is None
    assert seasoned_batch_no_from_raw([usluga]) == "48U"
