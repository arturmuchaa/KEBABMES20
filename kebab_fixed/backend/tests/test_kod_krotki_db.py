"""Krótki kod sztuki od wydruku do kartonu: dwa skany tej samej etykiety."""
import re

import pytest
from fastapi import HTTPException

from app.db import execute, query_all, query_one
from app.models.production import StockCartonCreate, StockCartonLineDto
from app.services.finished_units_service import generate_units_from_plan_line, scan_produced
from app.services.stock_cartons_service import create_stock_carton, scan_unit_into_carton
from app.utils.kod_etykiety import kod_na_etykiete


def test_dwa_skany_krotkiego_kodu(db):
    execute("INSERT INTO production_plans (id, plan_no, plan_date, status) "
            "VALUES ('p1','PP/1','2026-08-25','active')")
    execute(
        "INSERT INTO production_plan_lines "
        "(id, plan_id, qty, kg_per_unit, total_kg, packaging_id, packaging_name, "
        " product_type_id, product_type_name, recipe_id, recipe_name, "
        " seasoned_batch_nos, client_name, batch_allocation) "
        "VALUES ('l1','p1',3,35,105,NULL,'METAL 65','pt1','KEBAB','r1','WROCŁAW',"
        " ARRAY['344'],'Bulli sp. z o.o.','{}'::jsonb)")
    generate_units_from_plan_line("l1")
    sztuki = query_all("SELECT id, qr_code FROM finished_units ORDER BY qr_seq")
    kody = [kod_na_etykiete(s["qr_code"]) for s in sztuki]
    assert len(set(kody)) == 3 and all(re.fullmatch(r"S\d{8}", k) for k in kody)

    scan_produced(kody[0])                       # pierwszy skan: produkcja
    with pytest.raises(HTTPException):
        scan_produced(kody[0])                   # dubel odrzucony
    karton = create_stock_carton(StockCartonCreate(client_id="", client_name="", lines=[
        StockCartonLineDto(recipe_id="r1", recipe_name="WROCŁAW", product_type_id="pt1",
                           product_type_name="KEBAB", packaging_name="METAL 65", kg_per_unit=35, qty=2)]))
    scan_unit_into_carton(karton["id"], kody[0].lower())  # drugi: karton, CapsLock
    assert query_one("SELECT status, carton_id FROM finished_units WHERE id=%s",
                     (sztuki[0]["id"],)) == {"status": "packed", "carton_id": karton["id"]}
