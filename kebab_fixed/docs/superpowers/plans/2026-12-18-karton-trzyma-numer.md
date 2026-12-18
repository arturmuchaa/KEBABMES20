# Karton trzyma numer (część A) — plan wdrożenia

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Przeniesienie całego kartonu z biura zachowuje ten sam karton (numer, mroźnia, ważenie, stara kartka), nigdy nie powstaje karton z 0 szt., skan pustego kartonu mówi, gdzie są sztuki, a kiosk może zakończyć załadunek mimo pustej palety na aucie.

**Architecture:** Serwer: `przenies_sztuki` rozpoznaje „cały karton” i przepina ten sam wiersz `order_pallets` wspólnym helperem wyciągniętym z `order_pallet_move_service` (numer palety, alias starej kartki, sztuki QR, ważenie). Tuleja: „Tak” przy częściowym pokryciu pozycji rozdziela pozycję. Skan i `finalize_loading` pomijają/odrzucają puste palety. PROTRIMA: okno „Przenieś sztuki” z wyraźnym pytaniem o tuleję i informacją o całym kartonie. Hala bez nowej wersji.

**Tech Stack:** FastAPI + psycopg2 (PostgreSQL), pytest z `TEST_DATABASE_URL`; React + TypeScript (PROTRIMA), vitest.

**Spec:** `kebab_fixed/docs/superpowers/specs/2026-12-18-karton-trzyma-numer-design.md`

## Global Constraints

- Worktree `/opt/kebab/wt-karton-numer`, gałąź `feat/karton-trzyma-numer-20261218` (z 9696c763). Ścieżki niżej względem `kebab_fixed/`.
- Testy DB: baza `kebab_mes_test_karton` na `localhost:55437` (hasło `p`); nazwa musi zawierać `kebab_mes_test`. NIGDY port 5433 / prod.
- Repo publiczne: w testach tylko fikcyjne NIP-y i dane.
- Numer kartonu (`order_pallets.carton_no`) nigdy się nie zmienia przy przeniesieniu całego kartonu.
- Kiosk magazynu 1.0.30 zostaje bez nowej wersji: nowe odmowy skanu idą z kodem `ERROR` (kiosk pokazuje wtedy treść serwera w `komunikatOdmowy`; nieznany kod dałby ogólne „BŁĄD — SPRÓBUJ PONOWNIE” i zgubił treść). Treść ≤ 220 znaków.
- Teksty w UI i komunikaty serwera po polsku, dokładnie jak w zadaniach.
- PROTRIMA: wersja `0.21.1` → `0.21.2` w `src-tauri/tauri.protrima.conf.json`.
- Wdrożenie tylko na prod 91.98.105.107 przez SSH (`KEBAB_FORCE_DEPLOY=1`), nigdy na tym hoście (hel1). Zrzuty okna do akceptacji właściciela PRZED wdrożeniem. Poprawka danych SIDLO-MEPA tylko po potwierdzeniu właściciela.

## Review Focus

1. Cały karton z kilkoma pozycjami, z których jedna idzie do pozycji o innej tulei („Tak”) a druga do nowej pozycji — każda pozycja trafia tam, gdzie wybrano, karton zostaje jeden (test w Task 2).
2. Cały karton, gdy w celu numer palety jest zajęty — nowy numer palety, alias starej kartki wskazuje nowy adres, numer kartonu bez zmian (test w Task 1).
3. Pusta paleta z zamówienia kursu stoi `loaded` na aucie (widmo z listopada) — kiosk kończy załadunek, a cofnięcie skanu („undo”) pustej palety dalej działa, żeby dało się ją zdjąć z auta (testy w Task 3).
4. Łańcuch przeniesień 000995 → 001069 → 001070: skan najstarszej kartki wskazuje ostatni karton z towarem, nie pośredni pusty (test w Task 3).
5. Dwa razy kliknięte „Przenieś” / drugie przeniesienie tego samego kartonu po odświeżeniu — drugie wywołanie dostaje czytelną odmowę albo przenosi z nowego miejsca, bez kartonu-widma (pokryte blokadą `FOR UPDATE` i testem „źródło nigdy puste” w Task 1).

---

### Task 1: Serwer — cały karton przechodzi jako ten sam karton

**Files:**
- Modify: `backend/app/services/order_pallet_move_service.py` (wyciągnięcie helpera z pętli w `przenies_palety`, ok. linii 180–207)
- Modify: `backend/app/services/biuro_zamowienia_service.py` (`cele_przeniesienia` ok. 333, `przenies_sztuki` ok. 408)
- Create: `backend/tests/test_karton_trzyma_numer_db.py`

**Interfaces:**
- Produces: `przepnij_palete_cx(conn, paleta: Dict[str, Any], src: Dict[str, Any], dst: Dict[str, Any]) -> int` w `order_pallet_move_service` — ten sam wiersz `order_pallets` → `dst`; `pallet_no` zostaje, jeśli wolny w `dst` (wg `_uzyte_numery`), inaczej `max(zajęte ∪ {reserve_pallet_numbers_cx(dst)}) + 1`; `notes` dopisuje `z {src.order_no} P{stary nr}`; upsert `pallet_label_aliases (src.id, stary nr) → (dst.id, nowy nr)`; `finished_units.order_id = dst.id` dla tej palety; `cold_storage_weighings.order_no = dst.order_no` dla ważnych ważeń tej palety; `reserve_pallet_numbers_cx` dla `src` przed i `dst` po. NIE rusza `status`, `cold_storage_at`, `carton_no`, pozycji ani `cold_storage_positions`. Zwraca nowy `pallet_no`.
- Produces (odpowiedź `przenies_sztuki`, czytana w Task 4): `{ok, targetOrderId, targetOrderNo, palletId, palletNo, cartonNo, sourceCartonNo, sourceWithdrawnFromColdStorage, wholeCarton: bool, labelClientChanged: bool}`; przy całym kartonie `palletId` = id źródła, `cartonNo == sourceCartonNo`, `sourceWithdrawnFromColdStorage == False`. `labelClientChanged` = `client_id` celu ≠ `client_id` źródła.
- Produces (odpowiedź `cele_przeniesienia`): dodatkowo `clientId` źródła oraz `clientId` w każdym elemencie `orders`.

- [ ] **Step 1: Przygotuj bazę testową (jednorazowo)**

```bash
cd /opt/kebab/wt-karton-numer/kebab_fixed/backend
PGPASSWORD=p psql -h localhost -p 55437 -U postgres -c "CREATE DATABASE kebab_mes_test_karton"
export TEST_DATABASE_URL=postgresql://postgres:p@localhost:55437/kebab_mes_test_karton
python3 -c "import psycopg2, init_db; c=psycopg2.connect('$TEST_DATABASE_URL'); c.autocommit=True; c.cursor().execute(init_db.SCHEMA)"
DATABASE_URL="$TEST_DATABASE_URL" python3 -c "from app.migrations import run_migrations; run_migrations()"
```
Expected: bez błędów; `python3 -m pytest -q tests/test_biuro_zamowienia_db.py tests/test_przeniesienie_palet_db.py` zielone (stan wyjściowy).

- [ ] **Step 2: Napisz testy (RED)** w `tests/test_karton_trzyma_numer_db.py`, korzystając z `_dwa_zamowienia`, `_paleta`, `_wyrob` z `tests/test_biuro_zamowienia_db.py` (o1 = YALCIN z kartonem p1 nr 931 w mroźni, 10 szt., ważenie `w1`; o2 = KEVN, klient c2):

```python
def test_caly_karton_trzyma_numer_mroznie_i_wazenie(db):
    _dwa_zamowienia(cel_qty=10)
    execute("INSERT INTO cold_storage_positions (slot, pallet_id, revision) VALUES ('A1','p1','r1')")
    w = biuro.przenies_sztuki("p1", "o2", [{"line_id": "o1-l1", "qty": 10, "target_line_id": "o2-l1"}],
                              "zmniejsz", "biuro-test")
    p = query_one("SELECT order_id, carton_no, status, cold_storage_at FROM order_pallets WHERE id='p1'")
    assert (p["order_id"], p["carton_no"], p["status"]) == ("o2", 931, "cold_storage")
    assert p["cold_storage_at"] is not None
    assert query_one("SELECT count(*) AS n FROM order_pallets")["n"] == 1          # żadnego nowego kartonu
    assert query_one("SELECT order_line_id, qty FROM order_pallet_items WHERE pallet_id='p1'") == \
        {"order_line_id": "o2-l1", "qty": 10}
    waz = query_one("SELECT invalid_at, order_no FROM cold_storage_weighings WHERE id='w1'")
    assert waz == {"invalid_at": None, "order_no": "KEVN-GMBH/Z/1/11/26"}
    assert query_one("SELECT pallet_id FROM cold_storage_positions WHERE slot='A1'")["pallet_id"] == "p1"
    assert w["wholeCarton"] is True and w["cartonNo"] == w["sourceCartonNo"] == "000931"
    assert w["sourceWithdrawnFromColdStorage"] is False and w["labelClientChanged"] is True
    assert (w["targetOrderId"], w["palletId"]) == ("o2", "p1")

def test_caly_karton_stara_kartka_skanuje_sie_pod_nowym_adresem(db):
    _dwa_zamowienia(cel_qty=10)
    _paleta(pid="p9", oid="o2", nr=1, qty=0, line="o2-l1", carton=990)   # nr 1 w celu zajęty
    w = biuro.przenies_sztuki("p1", "o2", [{"line_id": "o1-l1", "qty": 10, "target_line_id": "o2-l1"}],
                              "zmniejsz", "biuro-test")
    assert w["palletNo"] == 2
    assert pallets_service.resolve_code("PAL|o1|1") == ("o2", 2)
    assert query_one("SELECT carton_no FROM order_pallets WHERE id='p1'")["carton_no"] == 931

def test_caly_karton_ze_sztukami_qr_przechodzi(db):
    _dwa_zamowienia(cel_qty=10)
    execute("INSERT INTO finished_units (id, qr_code, order_id, weight_kg, status, pallet_id) "
            "VALUES ('u1','UNIT|1','o1',30,'packed','p1')")
    biuro.przenies_sztuki("p1", "o2", [{"line_id": "o1-l1", "qty": 10, "target_line_id": "o2-l1"}],
                          "dorob", "biuro-test")
    assert query_one("SELECT order_id FROM finished_units WHERE id='u1'")["order_id"] == "o2"

def test_czesc_sztuk_qr_dalej_odmawia(db):
    _dwa_zamowienia()
    execute("INSERT INTO finished_units (id, qr_code, order_id, weight_kg, status, pallet_id) "
            "VALUES ('u1','UNIT|1','o1',30,'packed','p1')")
    with pytest.raises(HTTPException) as e:
        biuro.przenies_sztuki("p1", "o2", [{"line_id": "o1-l1", "qty": 3, "target_line_id": "o2-l1"}],
                              "dorob", "biuro-test")
    assert "QR" in str(e.value.detail)

def test_czesc_sztuk_zrodlo_trzyma_numer_nowy_karton_dla_czesci(db):
    _dwa_zamowienia()
    w = biuro.przenies_sztuki("p1", "o2", [{"line_id": "o1-l1", "qty": 3, "target_line_id": "o2-l1"}],
                              "dorob", "biuro-test")
    assert w["wholeCarton"] is False and w["sourceCartonNo"] == "000931" and w["cartonNo"] != "000931"
    assert query_one("SELECT carton_no, order_id FROM order_pallets WHERE id='p1'") == \
        {"carton_no": 931, "order_id": "o1"}
    assert query_one("SELECT notes FROM order_pallets WHERE order_id='o2'")["notes"].startswith("z kartonu 000931 (")

def _druga_pozycja():
    for oid, qty in (("o1", 4), ("o2", 4)):
        execute("INSERT INTO client_order_lines (id, order_id, recipe_id, product_type_id, qty, kg_per_unit, "
                " total_kg, packaging_id, packaging_name, position) "
                "VALUES (%s,%s,'r1','pt1',%s,15,%s,'pk65','METAL 65CM',1)", (f"{oid}-l2", oid, qty, qty * 15))
    execute("INSERT INTO order_pallet_items (id, pallet_id, order_line_id, qty) VALUES ('p1-i2','p1','o1-l2',4)")

def test_karton_z_dwiema_pozycjami_jedna_cala_to_czesc(db):
    _dwa_zamowienia(cel_qty=10); _druga_pozycja()
    w = biuro.przenies_sztuki("p1", "o2", [{"line_id": "o1-l1", "qty": 10, "target_line_id": "o2-l1"}],
                              "dorob", "biuro-test")
    assert w["wholeCarton"] is False
    assert query_one("SELECT order_id FROM order_pallets WHERE id='p1'")["order_id"] == "o1"
    assert query_all("SELECT order_line_id, qty FROM order_pallet_items WHERE pallet_id='p1'") == \
        [{"order_line_id": "o1-l2", "qty": 4}]

def test_karton_z_dwiema_pozycjami_obie_pelne_to_caly(db):
    _dwa_zamowienia(cel_qty=10); _druga_pozycja()
    w = biuro.przenies_sztuki("p1", "o2", [{"line_id": "o1-l1", "qty": 10, "target_line_id": "o2-l1"},
                                           {"line_id": "o1-l2", "qty": 4, "target_line_id": "o2-l2"}],
                              "dorob", "biuro-test")
    assert w["wholeCarton"] is True
    assert query_one("SELECT order_id FROM order_pallets WHERE id='p1'")["order_id"] == "o2"
    assert {r["order_line_id"] for r in query_all(
        "SELECT order_line_id FROM order_pallet_items WHERE pallet_id='p1'")} == {"o2-l1", "o2-l2"}

def test_zrodlo_nigdy_nie_zostaje_puste(db):
    _dwa_zamowienia(cel_qty=10)
    biuro.przenies_sztuki("p1", "o2", [{"line_id": "o1-l1", "qty": 10, "target_line_id": "o2-l1"}],
                          "dorob", "biuro-test")
    assert query_all("SELECT p.id FROM order_pallets p WHERE NOT EXISTS "
                     "(SELECT 1 FROM order_pallet_items i WHERE i.pallet_id=p.id AND i.qty>0)") == []

def test_cele_przeniesienia_maja_klienta(db):
    _dwa_zamowienia()
    c = biuro.cele_przeniesienia("p1")
    assert c["clientId"] == "c1"
    assert next(o for o in c["orders"] if o["orderId"] == "o2")["clientId"] == "c2"
```
(`pallets_service` = `from app.services import pallets_service`.)

- [ ] **Step 3: Uruchom — RED**

Run: `TEST_DATABASE_URL=... python3 -m pytest -q tests/test_karton_trzyma_numer_db.py`
Expected: FAIL (`KeyError: 'wholeCarton'`, `count == 2`, brak `clientId`); `test_czesc_sztuk_qr_dalej_odmawia` może już przechodzić.

- [ ] **Step 4: Wyciągnij `przepnij_palete_cx`** (sygnatura w Interfaces) i użyj go w pętli `przenies_palety` zamiast dzisiejszego kodu numeru/aliasu/`finished_units`/ważenia. Zachowanie `przenies_palety` bez zmian.

Run: `python3 -m pytest -q tests/test_przeniesienie_palet_db.py` → PASS (refaktor bez zmiany zachowania).

- [ ] **Step 5: `przenies_sztuki` — ścieżka „cały karton”**

`caly = ` każda pozycja kartonu z `qty > 0` jest w `pozycje` z pełną ilością (i nic ponad). Gdy `caly`:
- pomiń wyjazd z mroźni, cofnięcie `packed` i unieważnienie ważenia;
- pomiń odmowę „ma zeskanowane sztuki QR” (dalej obowiązuje przy części);
- pętla po pozycjach bez zmian (zdejmuje pozycje ze źródła, `zmniejsz`/`dorob`, cel/nowa pozycja/tuleja, `przestempluj_wyrob_cx`);
- zamiast `INSERT INTO order_pallets` + `next_seq('carton_seq')`: `nowy_nr_palety = przepnij_palete_cx(conn, paleta, src, dst)`, a pozycje (`nowe_pozycje`) wstaw do `pallet_id` źródła;
- log `biuro.przeniesienie_sztuk` z `"caly_karton": True` i `nowy_karton` = ten sam numer.
Gdy nie `caly`: jak dziś. Odpowiedź wg Interfaces. Docstring funkcji i komentarz „Nowy karton…” zaktualizuj (cały karton = ten sam karton).

`cele_przeniesienia`: dodaj `client_id` do obu zapytań i `clientId` do odpowiedzi.

- [ ] **Step 6: GREEN + regresja**

Run: `python3 -m pytest -q tests/test_karton_trzyma_numer_db.py tests/test_biuro_zamowienia_db.py tests/test_przeniesienie_palet_db.py`
Expected: PASS wszystkie.

- [ ] **Step 7: Commit**

```bash
git add backend/app/services/order_pallet_move_service.py backend/app/services/biuro_zamowienia_service.py backend/tests/test_karton_trzyma_numer_db.py
git commit -m "feat(biuro): cały karton przechodzi z numerem, mroźnią i ważeniem"
```

---

### Task 2: Serwer — inna tuleja: „Tak” rozdziela pozycję, gdy karton pokrywa jej część

**Files:**
- Modify: `backend/app/services/biuro_zamowienia_service.py` (gałąź `if (t.get("packaging_id") …) != …` w `przenies_sztuki`)
- Test: `backend/tests/test_karton_trzyma_numer_db.py`

**Interfaces:**
- Consumes: `przenies_sztuki` z Task 1; `items[].change_packaging` = odpowiedź „Tak, przypisz”; `target_line_id=''` = „Nie — dopisz jako nową pozycję”.
- Produces: bez zmian w odpowiedzi.

- [ ] **Step 1: Testy (RED)**

```python
def test_tuleja_tak_karton_pokrywa_czesc_pozycji_rozdziela(db):
    _dwa_zamowienia(cel_qty=25, cel_tuleja=("pk60", "METAL 60CM"))   # karton 10 szt. METAL 65CM
    biuro.przenies_sztuki("p1", "o2", [{"line_id": "o1-l1", "qty": 10, "target_line_id": "o2-l1",
                                        "change_packaging": True}], "dorob", "biuro-test")
    linie = {(r["packaging_name"], int(r["qty"])) for r in query_all(
        "SELECT packaging_name, qty FROM client_order_lines WHERE order_id='o2'")}
    assert linie == {("METAL 60CM", 15), ("METAL 65CM", 10)}
    assert query_one("SELECT l.packaging_name FROM order_pallet_items i JOIN client_order_lines l "
                     "ON l.id=i.order_line_id WHERE i.pallet_id='p1'")["packaging_name"] == "METAL 65CM"
    assert int(query_one("SELECT total_units FROM client_orders WHERE id='o2'")["total_units"]) == 25

def test_tuleja_tak_karton_pokrywa_cala_pozycje_zmienia_ja(db):
    _dwa_zamowienia(cel_qty=10, cel_tuleja=("pk60", "METAL 60CM"))
    biuro.przenies_sztuki("p1", "o2", [{"line_id": "o1-l1", "qty": 10, "target_line_id": "o2-l1",
                                        "change_packaging": True}], "dorob", "biuro-test")
    assert [(r["id"], r["packaging_name"]) for r in query_all(
        "SELECT id, packaging_name FROM client_order_lines WHERE order_id='o2'")] == [("o2-l1", "METAL 65CM")]

def test_tuleja_bez_odpowiedzi_odmawia_bez_zmian(db):
    _dwa_zamowienia(cel_qty=10, cel_tuleja=("pk60", "METAL 60CM"))
    with pytest.raises(HTTPException) as e:
        biuro.przenies_sztuki("p1", "o2", [{"line_id": "o1-l1", "qty": 10, "target_line_id": "o2-l1"}],
                              "dorob", "biuro-test")
    assert "Tuleje się różnią" in str(e.value.detail)
    assert query_one("SELECT order_id, status FROM order_pallets WHERE id='p1'") == \
        {"order_id": "o1", "status": "cold_storage"}
```
Plus Review Focus 1: cały karton z dwiema pozycjami — jedna do pozycji innej tulei z „Tak” (rozdział), druga `target_line_id=''` — asercja: jeden karton `p1` w o2, dwie pozycje kartonu wskazują odpowiednio nową pozycję z tuleją kartonu i nową pozycję dopisaną.

- [ ] **Step 2: RED** — Run: `python3 -m pytest -q tests/test_karton_trzyma_numer_db.py -k tuleja` → FAIL (dziś cała pozycja zmienia tuleję; inny tekst odmowy).

- [ ] **Step 3: Implementacja.** Gdy tuleje różne:
- bez `change_packaging` → `HTTPException(409, f"Tuleje się różnią: w kartonie {l.packaging_name or '—'}, w zamówieniu {dst.order_no} {t.packaging_name or '—'}. Wybierz: przypisać tuleję z kartonu albo dopisać nową pozycję")`;
- z `change_packaging` i `ile >= t.qty` → jak dziś (zmiana tulei w całej pozycji);
- z `change_packaging` i `ile < t.qty` → `t.qty -= ile` (z `total_kg`), nowa pozycja = kopia specyfikacji `t` (receptura, rodzaj, kg, notes) z tuleją kartonu (`l.packaging_id/name`), `qty = ile`, `position = pozycja_max + 1`; sztuki kartonu idą do nowej pozycji. Pozycje planu produkcji (`production_plan_lines.client_order_line_id`) zostają na `t` — decyzja budowniczego, zapisz w komentarzu.

- [ ] **Step 4: GREEN** — Run: `python3 -m pytest -q tests/test_karton_trzyma_numer_db.py tests/test_biuro_zamowienia_db.py`. `test_przeniesienie_inna_tuleja_wymaga_decyzji` sprawdza `"tuleja" in detail.lower()` — nowy tekst zawiera „Tuleje”, więc dopasuj asercję do `"tuleje się różnią"` w tym samym commicie. Expected: PASS.

- [ ] **Step 5: Commit** — `git commit -m "feat(biuro): inna tuleja — wyraźne pytanie, „tak” rozdziela pozycję"`

---

### Task 3: Serwer — skan pustego kartonu i zakończenie załadunku z pustą paletą

**Files:**
- Modify: `backend/app/services/pallets_service.py` (`scan`, ok. 547; nowy helper obok)
- Modify: `backend/app/services/loading_service.py` (`finalize_loading`, zapytanie `actual` przy `expected_ids`, ok. 340)
- Create: `backend/tests/test_pusty_karton_db.py`

**Interfaces:**
- Produces: `gdzie_sa_sztuki_cx(conn, carton_no: int) -> Optional[Dict[str, str]]` w `pallets_service` → `{"cartonNo": "001038", "orderNo": "SIDLO-MEPA/Z/2/12/26"}` albo `None`. Szuka kartonu z `notes LIKE 'z kartonu {format_carton_no(n)} (%'` (najnowszy `created_at`); gdy znaleziony jest pusty, idzie dalej po łańcuchu (max 10 kroków); zwraca pierwszy z sztukami `qty > 0`.

- [ ] **Step 1: Testy (RED)** — fikstury: `_firma, _pojazd, _klient, _receptura, _zamowienie` z `tests/test_finalize_loading_db.py`; `vehicles.add_order('v1','o1')` (`vehicle_loading_service.add_order`).

```python
def test_skan_pustego_kartonu_wskazuje_karton_z_towarem(db):
    # o1 SIDLO-MEPA/Z/1/12/26: p1 nr 1, karton 1014, status cold_storage, BEZ pozycji.
    # o2 SIDLO-MEPA/Z/2/12/26: p2 karton 1038, notes 'z kartonu 001014 (SIDLO-MEPA/Z/1/12/26)', 20 szt.
    with pytest.raises(HTTPException) as e:
        pallets_service.scan("PAL|o1|1", "loaded", "", "v1")
    d = e.value.detail
    assert e.value.status_code == 409 and d["code"] == "ERROR"
    assert d["message"] == ("Karton 001014 jest pusty — jego sztuki są w kartonie 001038 "
                            "(SIDLO-MEPA/Z/2/12/26). Zeskanuj właściwą kartkę albo wydrukuj nową.")
    assert len(d["message"]) <= 220
    assert query_one("SELECT status FROM order_pallets WHERE id='p1'")["status"] == "cold_storage"

def test_skan_pustego_kartonu_lancuch_przeniesien(db):
    # 995 (pusty) → 1069 (pusty, notes 'z kartonu 000995 (…)') → 1070 (8 szt., notes 'z kartonu 001069 (…)')
    # → komunikat wskazuje 001070.

def test_skan_pustego_kartonu_bez_sladu(db):
    # pusty karton bez następcy → message == "Karton 001014 jest pusty. Zeskanuj właściwą kartkę albo wydrukuj nową."

def test_skan_pustego_kartonu_do_mrozni_tez_odmawia(db):
    # action="cold_storage", vehicle_id=None → 409, code ERROR, "jest pusty" w message

def test_cofniecie_skanu_pustej_palety_dziala(db):
    # pusta p1 'loaded' na v1 → pallets_service.scan("PAL|o1|1", "undo", "", "v1") przechodzi,
    # p1 nie jest już loaded_vehicle_id='v1'

def test_zakonczenie_zaladunku_ignoruje_pusta_palete_na_aucie(db):
    _przygotuj()                        # z test_finalize_loading_db: p1 loaded na v1, 10 szt. QR
    vehicles.add_order('v1', 'o1')
    execute("INSERT INTO order_pallets (id,order_id,pallet_no,status,loaded_vehicle_id,carton_no) "
            "VALUES ('pusty','o1',2,'loaded','v1',1002)")
    w = loading_service.finalize_loading('v1', ['o1'], request_id='pusta-paleta', expected_ids=['p1'])
    assert w['ok']
    assert query_one("SELECT status FROM order_pallets WHERE id='p1'")['status'] == 'shipped'
```
Puste ciała dopisz według komentarzy (wartości w komentarzach są asercjami).

- [ ] **Step 2: RED** — Run: `python3 -m pytest -q tests/test_pusty_karton_db.py` → FAIL (skan przechodzi; finalize 409 „Zawartość auta zmieniła się”). `test_cofniecie_skanu_pustej_palety_dziala` może już przechodzić — zostaje jako straż.

- [ ] **Step 3: Implementacja**
- `scan`: po `if not pallet: _odmow("INVALID", …)` (akcje `loaded` i `cold_storage`; `undo` ma osobną ścieżkę i zostaje bez zmian) — jeśli brak `order_pallet_items` z `qty > 0` dla tej palety: `_odmow("ERROR", komunikat, 409)` z komunikatem z testów (z celem z `gdzie_sa_sztuki_cx` albo wersja „bez śladu”). Kartka bez `carton_no` → w komunikacie `P{pallet_no}` zamiast numeru kartonu.
- `finalize_loading`: w zapytaniu `actual` część `order_pallets` dostaje `AND EXISTS (SELECT 1 FROM order_pallet_items i WHERE i.pallet_id = order_pallets.id AND i.qty > 0)` — ten sam filtr co lista kiosku w `vehicle_loading_service` (ok. 237). Komentarz: dlaczego (widma 4.12, kiosk ukrywa puste palety od 30.11).

- [ ] **Step 4: GREEN + regresja** — Run: `python3 -m pytest -q tests/test_pusty_karton_db.py tests/test_magazyn_audit_db.py tests/test_finalize_loading_db.py tests/test_vehicle_tile_items_db.py tests/test_pallet_identity_db.py` → PASS.

- [ ] **Step 5: Commit** — `git commit -m "fix(zaladunek): skan pustego kartonu mówi, gdzie są sztuki; pusta paleta nie blokuje zakończenia"`

---

### Task 4: PROTRIMA — okno „Przenieś sztuki”

**Files:**
- Modify: `src/protrima/modules/orders/biuro/PrzeniesSztuki.tsx`
- Modify: `src/lib/api.ts` (typ odpowiedzi `biuroApi.przenies` ok. 5217; `PrzeniesienieOpcje` / `CelPrzeniesienia` — pole `clientId`)
- Modify: `src-tauri/tauri.protrima.conf.json` (`"version": "0.21.2"`)
- Test: `src/protrima/modules/orders/biuro/biuro.test.tsx`

**Interfaces:**
- Consumes: odpowiedź `przenies_sztuki` i `cele_przeniesienia` z Task 1 (`wholeCarton`, `labelClientChanged`, `targetOrderId`, `palletNo`, `clientId`); `app.printPallets(orderId: string, palletNos?: number[])` z `src/protrima/shell/context.tsx`.

Zachowanie okna:
- **Tuleja:** gdy pozycja docelowa ma inną tuleję niż karton, pod wierszem zamiast pola wyboru blok (klasa `note warn`, `role="radiogroup"`, `aria-label="Tuleje się różnią"`):
  ```
  ⚠ Tuleje się różnią
    W kartonie: {it.packagingName || '—'} · W zamówieniu {celZam.orderNo}: {docel.packagingName || '—'}
    ( ) Tak, przypisz — w zamówieniu zostanie {it.packagingName} (tak jak w kartonie)
    ( ) Nie — dopisz jako nową pozycję
  ```
  „Tak” → `tuleja[lineId] = true` (`changePackaging: true`); „Nie” → `celLinii[lineId] = NOWA` (blok znika, bo cel to nowa pozycja). Gdy karton pokrywa część pozycji (`qty < docel.qty`), pod „Tak” dopisek: `pozycja rozdzieli się: {qty} szt. {it.packagingName}, reszta {docel.qty - qty} szt. zostaje {docel.packagingName}`.
- **Przycisk „Przenieś sztuki”** jest `disabled`, dopóki którakolwiek pozycja z ilością > 0 ma nierozstrzygniętą tuleję (pozostałe błędy dalej pokazują się po kliknięciu, jak dziś).
- **Cały karton** (`wszystko`): zamiast ostrzeżenia „zostanie pusty” — `note info`: `Przenosisz cały karton — zostaje numer {cartonNo}{status === 'cold_storage' ? ', miejsce w mroźni i ważenie' : ''}. Stara kartka dalej się skanuje.`; gdy `celZam.clientId !== opcje.clientId`, drugie zdanie: `Kartka ma odbiorcę {opcje.clientName} — po przeniesieniu wydrukuj kartkę z tym samym numerem dla {celZam.clientName}.` Notka „Karton stoi w mroźni — po przeniesieniu sam z niej wyjedzie…” pokazuje się tylko, gdy NIE `wszystko`.
- **Po zapisie:** `wholeCarton` → toast `Karton {cartonNo} przeniesiony do {targetOrderNo} — numer bez zmian`; jeśli `labelClientChanged`, okno nie zamyka się, tylko pokazuje panel wyniku z tym samym zdaniem o kartce i przyciskami `Drukuj kartkę {cartonNo}` (→ `app.printPallets(targetOrderId, [palletNo])`, potem `onClose()`) oraz `Zamknij`. Część sztuk → toast jak dziś (`nowy karton {cartonNo}`).
- Komentarz JSDoc komponentu: cały karton = ten sam karton (zgłoszenie 18.12).

- [ ] **Step 1: Testy (RED)** w `biuro.test.tsx` (istniejące `OPCJE`/`POZ` — dodaj `clientId` źródła i celu):
  - `'inna tuleja — wyraźne pytanie; bez odpowiedzi przycisk nieaktywny'`: wybór KEVN, 10 szt. pozycji 10 kg (inna tuleja) → `getByRole('radiogroup', { name: 'Tuleje się różnią' })` istnieje, przycisk `Przenieś sztuki` ma `disabled`; klik `radio` `/Tak, przypisz/` → przycisk aktywny; po wysłaniu `changePackaging: true`.
  - `'„Nie” przestawia pozycję na nową'`: klik `/Nie — dopisz/` → `przenies` wołane z `targetLineId: ''`, `changePackaging: false`.
  - `'cały karton — numer zostaje, inny klient: podpowiedź wydruku'`: wszystkie pozycje w pełnej ilości → tekst `/Przenosisz cały karton — zostaje numer 000931/` i `/wydrukuj kartkę z tym samym numerem/`; brak tekstu `/sam z niej wyjedzie/`; `przenies` zwraca `{wholeCarton: true, labelClientChanged: true, targetOrderId: 'kevn', palletNo: 4, cartonNo: '000931', …}` → przycisk `Drukuj kartkę 000931` → `printPallets` z `('kevn', [4])`.
  - Istniejący test „jak ALI GOLD → KEVN” dopasuj: zamiast klikania pola wyboru `zmień tuleję…` → radio `Tak, przypisz`.
- [ ] **Step 2: RED** — Run: `cd /opt/kebab/wt-karton-numer/kebab_fixed && npx vitest run src/protrima/modules/orders/biuro/` → FAIL. (Brak `node_modules` w worktree → `ln -s /opt/kebab/wt-datamatrix/kebab_fixed/node_modules node_modules`.)
- [ ] **Step 3: Implementacja** wg „Zachowanie okna”; typy w `api.ts`; wersja PROTRIMA 0.21.2.
- [ ] **Step 4: GREEN** — Run: `npx vitest run src/protrima/modules/orders/` i `npx tsc --noEmit -p tsconfig.json 2>&1 | grep -E "PrzeniesSztuki|lib/api" || echo "0 błędów w zmienionych plikach"` → PASS / brak błędów. (Pełny `tsc` może skończyć się OOM na hel1 — wtedy pełna weryfikacja typów w CI.)
- [ ] **Step 5: Commit** — `git commit -m "feat(protrima): przenieś sztuki — cały karton z numerem, wyraźne pytanie o tuleję (0.21.2)"`

---

### Task 5: Weryfikacja, zrzuty, wydanie

**Files:** ledger `.superpowers/sdd/2026-12-18-karton-trzyma-numer/progress.md` (create); bez zmian kodu.

- [ ] **Step 1: Pełne testy** — `TEST_DATABASE_URL=… python3 -m pytest -q` (backend) i `npx vitest run` (front). Expected: zielone poza znanymi czerwonymi (test tempa `test_production_rates_db`, `test_plan_lista_bilans_db` route, 3× `_IncludedRouter`). Wynik zapisz w ledgerze.
- [ ] **Step 2: Zrzuty okna** — PROTRIMA w przeglądarce (Playwright) na danych testowych: (a) cały karton z mroźni, inny klient — info + panel „Drukuj kartkę”; (b) inna tuleja — blok pytania, przycisk nieaktywny; (c) „Tak” przy części pozycji — dopisek o rozdzieleniu. Wyślij właścicielowi (`SendUserFile`) i czekaj na akceptację.
- [ ] **Step 3: Pytanie o SIDLO-MEPA** — razem ze zrzutami zapytaj, jaka kartka wisi na fizycznym kartonie (001014 czy 001038). Bez odpowiedzi poprawka danych nie wchodzi do wydania.
- [ ] **Step 4: Wydanie (po akceptacji)** — push gałęzi, CI; na prod: kopia bazy (`pg_dump`), checkout commitu w katalogu wydania, `KEBAB_FORCE_DEPLOY=1 KEBAB_REPO=<wydanie>/kebab_fixed bash deploy/deploy.sh all`, `deploy/smoke.sh`; PROTRIMA `gh workflow run tauri-protrima.yml --ref feat/karton-trzyma-numer-20261218`; kanał `curl http://127.0.0.1:8080/api/desktop-updates/protrima/latest.json` = 0.21.2. Hala: bez nowych wersji.
- [ ] **Step 5: Poprawka SIDLO (tylko po potwierdzeniu)** — w jednej transakcji na prod, zgodnie z odpowiedzią właściciela: prawdziwy karton dostaje numer z fizycznej kartki i stan mroźni z widma, widmo 001014 usunięte. Zapis w ledgerze i w pamięci.
