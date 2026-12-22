"""Nazwa klienta wielkimi literami w całej bazie (właściciel 22.12.2026). Dane fikcyjne."""
from app.db import execute, query_one, transaction
from app.migrations import _nazwy_klientow_wielkimi
from app.models.clients import ClientCreate
from app.services import clients_service, label_templates_service
from app.services.wz_service import _nazwa_nabywcy_cx
from app.utils.nazwy import nazwa_klienta


def test_regula_jak_w_migracji(db):
    for i, n in enumerate(("Testowy Döner GmbH", "Groß s. r. o.", "ŻÓŁTA łódź")):
        execute("INSERT INTO clients (id, code, name) VALUES (%s,%s,%s)", (f"c{i}", f"T{i}", n))
        _nazwy_klientow_wielkimi()
        assert query_one("SELECT name FROM clients WHERE id=%s", (f"c{i}",))["name"] == nazwa_klienta(n)
    assert nazwa_klienta(None) == "" and nazwa_klienta("  a ") == "A"


def test_kartoteka_zapisuje_wielkimi(db):
    k = clients_service.create_client(ClientCreate(name="Testowy Döner GmbH", display_name="testowy", dest_name="Magazyn Süd"))
    assert (k["name"], k["display_name"], k["dest_name"]) == ("TESTOWY DÖNER GMBH", "TESTOWY", "MAGAZYN SÜD")
    k = clients_service.update_client(k["id"], ClientCreate(name="Inny s. r. o."))
    assert k["name"] == "INNY S. R. O." and not k["display_name"]


def test_migracja_zmienia_wszystkie_kopie_naraz(db):
    n = "Testowy Döner GmbH"
    execute("INSERT INTO clients (id, code, name, dest_name) VALUES ('c1','T',%s,%s)", (n, n))
    execute("INSERT INTO client_orders (id, order_no, client_id, client_name) VALUES ('o1','T/Z/1/12/26','c1',%s)", (n,))
    execute("INSERT INTO finished_goods (id, batch_no, client_name) VALUES ('f1','1',%s)", (n,))
    execute("INSERT INTO wz_documents (id, number, source_type, source_id, buyer_name) VALUES ('w1','WZ/1','order','o1',%s)", (n,))
    execute("INSERT INTO container_partners (id, name) VALUES ('p1',%s)", (n,))
    execute("INSERT INTO label_templates (id, client_id, recipe_id) VALUES ('l1',%s,'r1'), ('l2','aBc123','r1')", (n,))
    _nazwy_klientow_wielkimi()
    _nazwy_klientow_wielkimi()          # chodzi przy każdym starcie
    N = "TESTOWY DÖNER GMBH"
    assert query_one("SELECT name, dest_name FROM clients") == {"name": N, "dest_name": N}
    assert query_one("SELECT client_name FROM client_orders")["client_name"] == N
    assert query_one("SELECT client_name FROM finished_goods")["client_name"] == N
    assert query_one("SELECT buyer_name FROM wz_documents")["buyer_name"] == N
    assert query_one("SELECT name FROM container_partners")["name"] == N
    # Szablon etykiety przypięty po nazwie idzie za klientem, identyfikator zostaje.
    assert query_one("SELECT client_id FROM label_templates WHERE id='l1'")["client_id"] == N
    assert query_one("SELECT client_id FROM label_templates WHERE id='l2'")["client_id"] == "aBc123"
    assert label_templates_service.get_template(N, "r1")


def test_wz_bierze_nazwe_dokladnie_z_kartoteki(db):
    """Saldo dopasowuje WZ po nazwie — zapis w WZ nie może się różnić od kartoteki."""
    execute("INSERT INTO clients (id, code, name) VALUES ('c1','T','Testowy Döner GmbH')")
    with transaction() as conn:
        assert _nazwa_nabywcy_cx(conn, "Testowy Döner GmbH") == "Testowy Döner GmbH"
        assert _nazwa_nabywcy_cx(conn, "TESTOWY DÖNER GMBH") == "Testowy Döner GmbH"
        assert _nazwa_nabywcy_cx(conn, "Jan spoza kartoteki") == "JAN SPOZA KARTOTEKI"
