"""Palety zwrotne księgują się klientowi po zakończeniu załadunku (spec 2026-12-19)."""
import pytest
from fastapi import HTTPException

from app.db import execute, query_all, query_one, transaction
from app.services import loading_service as loading
from app.services.container_ledger_service import partner_balance_cx
from app.utils.ids import cuid
from tests.test_finalize_loading_db import _firma, _klient, _paleta, _pojazd, _receptura, _wyrob, _zamowienie

pytestmark = pytest.mark.usefixtures("db")


def _waz(pid, typ="euro", invalid=False, kind="order"):
    zwrotna = typ == "euro"
    execute("""INSERT INTO cold_storage_weighings (id, container_kind, container_id, pallet_type_id, pallet_type_name,
               gross_kg, net_kg, ok, pallet_returnable, pallet_asset_type, invalid_at)
               VALUES (%s,%s,%s,%s,%s,100,60,true,%s,%s,%s)""",
            (cuid(), kind, pid, typ, typ, zwrotna, "pallet_euro" if zwrotna else "",
             "2026-12-19" if invalid else None))


def _kurs(palety, oid="o1", order_no="YALCIN/Z/4/09/26", cid="c1", gid="f1", start=1):
    """Zamówienie z tyloma paletami (po 1 szt), ile typów w `palety`; None = bez ważenia."""
    _zamowienie(oid=oid, order_no=order_no, cid=cid, qty=len(palety))
    _wyrob(gid=gid, qty=len(palety), cid=cid)
    for i, typ in enumerate(palety):
        pid = f"{oid}-p{i}"
        _paleta(pid=pid, oid=oid, nr=start + i)
        execute("INSERT INTO order_pallet_items(id,pallet_id,order_line_id,qty) VALUES (%s,%s,%s,1)",
                (f"{pid}-i", pid, f"{oid}-l1"))
        if typ:
            _waz(pid, typ)


def _baza():
    _firma(); _pojazd(); _klient(); _receptura()


def _saldo(cid="c1"):
    link = query_one("SELECT partner_id FROM container_partner_links WHERE ref_type='client' AND ref_id=%s", (cid,))
    if not link:
        return 0
    with transaction() as conn:
        return partner_balance_cx(conn, link["partner_id"])["pallet_euro"]


def _docs():
    return query_all("SELECT * FROM container_docs WHERE kind='palety_kursu' AND status<>'anulowany'")


def test_kurs_ksieguje_palety_klienta():
    _baza(); _kurs(["euro", "euro", "euro", "jednorazowa"])
    out = loading.finalize_loading("v1", ["o1"])
    assert _saldo() == -3
    docs = _docs()
    assert len(docs) == 1 and docs[0]["lines"][0]["in_qty"] == 3
    assert out["orders"][0]["palety"] == {"doc_id": docs[0]["id"], "number": docs[0]["number"]}


def test_dwa_zamowienia_jednego_klienta_jeden_druk():
    _baza()
    _kurs(["euro", "euro"], oid="o1")
    _kurs(["euro", "euro", "euro"], oid="o2", order_no="YALCIN/Z/5/09/26", gid="f2", start=1)
    loading.finalize_loading("v1", ["o1", "o2"])
    docs = _docs()
    assert len(docs) == 1 and docs[0]["lines"][0]["in_qty"] == 5
    assert _saldo() == -5


def test_ponowienie_tego_samego_zapisu_bez_podwojenia():
    _baza(); _kurs(["euro", "euro", "euro"])
    loading.finalize_loading("v1", ["o1"], request_id="r1")
    loading.finalize_loading("v1", ["o1"], request_id="r1")
    assert _saldo() == -3 and len(_docs()) == 1


def test_kolejny_kurs_osobny_druk_saldo_laczne():
    _baza(); _kurs(["euro", "euro", "euro"])
    loading.finalize_loading("v1", ["o1"])
    _kurs(["euro"], oid="o2", order_no="YALCIN/Z/5/09/26", gid="f2")
    loading.finalize_loading("v1", ["o2"])
    docs = sorted(_docs(), key=lambda d: d["created_at"])
    assert len(docs) == 2 and _saldo() == -4
    assert docs[1]["balance_after"]["pallet_euro"] == -4 and docs[1]["lines"][0]["in_qty"] == 1


def test_karton_bez_wazenia_nie_liczy_sie():
    _baza(); _kurs(["euro", "euro", None])
    loading.finalize_loading("v1", ["o1"])
    assert _saldo() == -2
    assert "1 kart. bez ważenia" in _docs()[0]["notes"]


def test_uniewaznione_wazenie_nie_liczy_sie():
    _baza(); _kurs(["euro", "euro"])
    execute("UPDATE cold_storage_weighings SET invalid_at=now() WHERE container_id='o1-p1'")
    loading.finalize_loading("v1", ["o1"])
    assert _saldo() == -1


def test_ostatnie_wazenie_decyduje():
    _baza(); _kurs(["jednorazowa"])
    execute("UPDATE cold_storage_weighings SET weighed_at=now()-interval '1 hour'")
    _waz("o1-p0", "euro")
    loading.finalize_loading("v1", ["o1"])
    assert _saldo() == -1


def test_dwa_rekordy_klienta_z_jednym_nip_jeden_druk_suma():
    """Dwa punkty dostaw jednej firmy (ten sam NIP) = jeden partner salda: druk z sumą, nic nie ginie."""
    _baza()
    execute("UPDATE clients SET nip='9999999999' WHERE id='c1'")
    execute("INSERT INTO clients (id, code, name, display_name, nip) VALUES ('c2','YA2','YBM Gastro GmbH Filiale','YALCIN 2','9999999999')")
    _kurs(["euro", "euro"], oid="o1")
    _kurs(["euro"], oid="o2", order_no="YALCIN2/Z/1/12/26", cid="c2", gid="f2")
    loading.finalize_loading("v1", ["o1", "o2"])
    docs = _docs()
    assert len(docs) == 1 and docs[0]["lines"][0]["in_qty"] == 3
    assert _saldo("c1") == -3 and _saldo("c2") == -3


def test_klient_bez_palet_zwrotnych_nie_trafia_do_salda():
    _baza(); _kurs(["jednorazowa"])
    loading.finalize_loading("v1", ["o1"])
    assert query_one("SELECT count(*) AS n FROM container_partner_links WHERE ref_id='c1'")["n"] == 0


def test_blad_palet_nie_blokuje_kursu(monkeypatch):
    _baza(); _kurs(["euro"])
    from app.services import palety_kursu_service

    def boom(*a, **k):
        raise HTTPException(500, "awaria")
    monkeypatch.setattr(palety_kursu_service, "wystaw_palety_kursu", boom)
    out = loading.finalize_loading("v1", ["o1"])
    assert out["loading_id"]
    assert query_one("SELECT count(*) AS n FROM loadings")["n"] == 1
    assert "Palety zwrotne nie zaksięgowane" in query_one("SELECT notes FROM client_orders WHERE id='o1'")["notes"]
    assert _docs() == [] and out["orders"][0]["paletyUwaga"]


def test_zamowienie_bez_client_id():
    """Bez kontrahenta wydanie towaru nie przechodzi doboru stanu, więc gałąź
    sprawdzamy na samej funkcji księgującej (wołanej przez finalize_loading)."""
    from app.services.palety_kursu_service import ksieguj_palety_kursu_cx
    _baza(); _kurs(["euro"])
    with transaction() as conn:
        out = ksieguj_palety_kursu_cx(conn, "k1", "KR 12345", "", [("o1", None, ["o1-p0"])])
    assert _docs() == [] and out["o1"]["palety"] is None
    assert "Palety zwrotne: zamówienie bez kontrahenta" in query_one("SELECT notes FROM client_orders WHERE id='o1'")["notes"]


def test_druk_ma_pelna_nazwe_adres_nip_i_jezyk_klienta():
    _baza()
    execute("UPDATE clients SET nip='DE999999999', address='Teststr. 1', postal_code='10115', city='Berlin', language='' WHERE id='c1'")
    _kurs(["euro"])
    out = loading.finalize_loading("v1", ["o1"])
    from app.services.container_docs_service import get_doc
    p = get_doc(out["orders"][0]["palety"]["doc_id"])["partner"]
    assert p["name"] == "YBM Gastro GmbH"
    assert p["nip"] == "DE999999999" and "Berlin" in p["address"] and "Teststr. 1" in p["address"]
    assert p["jezyk"] == ""
