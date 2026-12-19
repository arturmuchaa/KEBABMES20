"""Karta realizacji produkcji PK (29.11.2026): schemat ewidencji dostaw.

Migracja chodzi przy każdym starcie workera, więc musi być powtarzalna,
a rozpis z ilością 0 nie ma sensu (nic nie zużyto) — baza go odrzuca.
"""
import psycopg2
import pytest

from app.db import execute, query_all


def _kolumny(tabela):
    return {r["column_name"] for r in query_all(
        "SELECT column_name FROM information_schema.columns WHERE table_name=%s", (tabela,))}


def test_tabele_karty_istnieja_i_migracja_powtarzalna(db):
    from app.migrations import run_migrations
    run_migrations()
    run_migrations()
    assert {"status", "meat_split", "snapshot", "confirm_note", "revision"} <= _kolumny("production_cards")
    assert {"lot_kind", "lot_ref", "df_no", "qty", "status"} <= _kolumny("production_card_allocations")
    assert {"kind", "item_ref", "qty_needed", "source"} <= _kolumny("production_card_items")
    assert {"snapshot", "reason", "action"} <= _kolumny("production_card_revisions")
    assert {"lot_kind", "lot_ref", "remaining"} <= _kolumny("production_card_opening")

    execute("INSERT INTO production_cards (id, plan_date, recipe_id, card_no) VALUES ('c1','2026-11-27','r1','PK/1/11/26')")
    execute("INSERT INTO production_card_items (id, card_id, kind, item_ref, name, unit, qty_needed, source) "
            "VALUES ('i1','c1','przyprawa','ing1','Sól','kg',1.5,'receptura')")
    with pytest.raises(psycopg2.errors.CheckViolation):
        execute("INSERT INTO production_card_allocations (id, item_id, lot_kind, df_no, qty, status) "
                "VALUES ('a1','i1','reczna','DF/1/11',0,'podpowiedz')")
