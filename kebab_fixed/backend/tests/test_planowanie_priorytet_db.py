"""Priorytet zamówienia (Normalny 0 / Wysoki 1 / Najwyższy 2) trafia do planowania."""
from datetime import date

import pytest
from fastapi import HTTPException

from app.services import orders_service
from app.services import planowanie_service as svc
from app.services.planowanie.kalendarz import Kalendarz

from tests.test_planowanie_db import DZIS, dzis, seed  # noqa: F401


def test_priorytet_zapis_i_w_potrzebach(db, dzis):
    seed()
    assert orders_service.get_order('o1')['priorytet'] == 0
    assert orders_service.ustaw_priorytet('o1', 2) == {'ok': True, 'priorytet': 2}
    assert orders_service.get_order('o1')['priorytet'] == 2
    pot, _o, _z = svc.potrzeby(DZIS, Kalendarz())
    assert [p.priorytet for p in pot] == [2]


def test_priorytet_poza_zakresem_i_brak_zamowienia(db, dzis):
    seed()
    with pytest.raises(HTTPException) as e:
        orders_service.ustaw_priorytet('o1', 5)
    assert e.value.status_code == 400
    with pytest.raises(HTTPException) as e:
        orders_service.ustaw_priorytet('nie-ma', 1)
    assert e.value.status_code == 404
