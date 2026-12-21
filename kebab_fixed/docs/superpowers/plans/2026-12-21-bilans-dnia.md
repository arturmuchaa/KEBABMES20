# Bilans dnia Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ekran „Bilans dnia” w PROTRIMIE (ubytek kg na każdym etapie dnia, partie, % straty receptur) oraz Karta PK liczona z faktów hali, gdy są.

**Architecture:** Nowy serwis tylko do czytania `bilans_dnia_service.py` z czterema funkcjami etapów i trasą `GET /api/bilans-dnia`. Karta PK dostaje tryb `zrodlo='fakty'` w `karta_pk/budowa.py`. Nowy moduł PROTRIMA `bilans-dnia`, a Karta PK pokazuje dopisek „szacunek z receptury”.

**Tech Stack:** FastAPI + psycopg2 (raw SQL), React/TS PROTRIMA, pytest na bazie testowej, vitest + testing-library.

**Spec:** `kebab_fixed/docs/superpowers/specs/2026-12-21-bilans-dnia-design.md`

## Global Constraints

- Dzień = dzień produkcji w strefie Europe/Warsaw.
- Bilans tylko czyta: żadnych INSERT/UPDATE w `bilans_dnia_service.py`.
- Progi czerwieni: rozbiór > 2%, masowanie > 2%, produkcja > 3%, nadwyżka < −1%.
- % straty receptury: 30 dni wstecz od wybranego dnia włącznie; < 10 dni z wpisami → „za mało danych (N dni)”.
- Teksty UI: „Bilans dnia”, „brak danych z hali”, „stara droga, bez skanów: bez bilansu”, „szacunek z receptury”, „część sztuk bez skanu partii”.
- Testy wyłącznie z danymi fikcyjnymi (repo publiczne).
- PROTRIMA 0.26.0. Menu: „Bilans dnia” w sekcji Produkcja zaraz po „zamkniecie-dnia”.
- Karta zatwierdzona dalej pokazuje migawkę.

## Review Focus

- Dzień bez żadnych danych: wszystkie etapy „brak danych z hali”, bez dzielenia przez zero (ubytekProc = null).
- Sesja masowania zakończona po północy dla partii z poprzedniego dnia: liczy się do `seasoned_meat.production_day`, nie do daty sesji.
- Zużycie z potwierdzenia dnia (`source_type='plan'`) liczy się do `production_plans.plan_date`, a nie do godziny potwierdzenia.
- Wpisy wieczorne anulowane (`anulowany_at`) nie wchodzą ani do ubytku dnia, ani do % receptury.
- Karta z mieszanką sztuk z alokacją i bez alokacji → `receptura` z flagą `czesc_bez_skanu=True`.

---

### Task 1: Serwis i trasa bilansu dnia

**Files:**
- Create: `backend/app/services/bilans_dnia_service.py`
- Create: `backend/app/routes/bilans_dnia.py`
- Modify: `backend/app/main.py` (rejestracja po `zamkniecie_dnia`)
- Test: `backend/tests/test_bilans_dnia_db.py`

**Interfaces:**
- Produces:
  - `rozbior(dzien: date) -> Etap`
  - `masowanie(dzien: date) -> Etap`
  - `produkcja(dzien: date) -> Etap`
  - `strata_receptur(dzien: date) -> list[dict]`, gdzie każdy element ma pola `{recipeId, recipeName, dni, ubytekKg, zuzycieKg, proc: float|None, zaMaloDanych: bool}`
  - `bilans_dnia(dzien: date) -> {dzien, etapy: [Etap×3], stany: {doMagazynuZs: float|None, przyprawioneZostalo: float|None}, stratyReceptur}`
- `Etap = {klucz: 'rozbior'|'masowanie'|'produkcja', wejscieKg, wyjscieKg, ubytekKg, ubytekProc: float|None, czerwony: bool, brakDanych: bool, staraDroga: bool, partie: list[{batchNo, wejscieKg, wyjscieKg, ubytekKg, ubytekProc}]}`
- HTTP: `GET /api/bilans-dnia?dzien=YYYY-MM-DD` (domyślnie dziś, 400 dla złej daty), z wymaganym logowaniem jak `/api/zamkniecie-dnia`.

**Źródła (ze specyfikacji, ustalenia po przeglądzie):**
- Rozbiór: `deboning_entries` status `'complete'`, dzień = `(COALESCE(completed_at, created_at) AT TIME ZONE 'Europe/Warsaw')::date`. Wejście = Σ kg_quarter. Wyjście = Σ (kg_meat + kg_backs + kg_bones + kg_remainder). Partia = `raw_batch_no`.
- Masowanie: `mixing_sessions` złączone z `seasoned_meat` po `batch_no` (i recipe przez `mixing_orders.recipe_id`), filtr `seasoned_meat.production_day = dzien`. Wejście = Σ kg_meat. Wyjście = Σ kg_output. Ubytek = Σ (kg_meat / udzial_miesa(receptura)) − wyjście, z `karta_pk.obliczenia.udzial_miesa`. Partia = `batch_no`.
- Produkcja: ruchy `stock_movements` z `product_type='seasoned'`, `movement_type='OUT'`, `source_type IN ('produkcja','plan')`. Dzień liczony z `finished_units.produced_at` (dla `'produkcja'`) albo z `production_plans.plan_date` (dla `'plan'`). Wejście = Σ |qty|. Wyjście = Σ `finished_units.weight_kg` sztuk dnia. Ubytek = Σ `zamkniecie_dnia_wpisy.ubytek_kg` dnia z `anulowany_at IS NULL`. Gdy dzień nie ma `finished_units`, a ma `finished_goods`: `staraDroga=True`, wyjście = Σ kg `finished_goods` dnia.
- Stany: `doMagazynuZs` = mięso z/s z rozbioru − wejście masowania. `przyprawioneZostalo` = Σ wyjścia masowania − wejście produkcji. Gdy któraś strona nie ma danych, pole jest None.

- [ ] **Step 1: Write the failing tests**

```python
def test_rozbior_dnia_ubytek():  # wpisy 1000→980 (meat 700, backs 150, bones 100, remainder 30) i 500→495
    e = bilans_dnia_service.rozbior(D)
    assert (e["wejscieKg"], e["wyjscieKg"], e["ubytekKg"]) == (1500, 1475, 25)
    assert e["ubytekProc"] == pytest.approx(1.67, abs=0.01) and e["czerwony"] is False

def test_rozbior_wpis_po_polnocy_czasu_pl_nalezy_do_dnia():  # completed_at 22:30 UTC poprzedniego dnia = 23:30 PL
    ...

def test_masowanie_po_production_day_nie_po_dacie_sesji():  # sesja completed_at D+1 02:00, partia production_day D
    assert bilans_dnia_service.masowanie(D)["wejscieKg"] == 400
    assert bilans_dnia_service.masowanie(D + timedelta(days=1))["brakDanych"] is True

def test_masowanie_ubytek_wzgledem_receptury():  # receptura 25 kg dodatków/100 kg, 400 kg mięsa → oczekiwane 500, output 490
    e = bilans_dnia_service.masowanie(D)
    assert e["ubytekKg"] == 10 and e["ubytekProc"] == 2.0 and e["czerwony"] is False

def test_produkcja_zuzycie_ze_skanu_i_z_potwierdzenia_planu():  # OUT 'produkcja' 60 kg + OUT 'plan' 40 kg, plan_date D, ruch created_at D+1
    e = bilans_dnia_service.produkcja(D)
    assert e["wejscieKg"] == 100

def test_produkcja_ubytek_z_wpisow_bez_anulowanych():  # aktywny 3 kg + anulowany 5 kg
    assert bilans_dnia_service.produkcja(D)["ubytekKg"] == 3

def test_produkcja_stara_droga():  # tylko finished_goods 238 kg
    e = bilans_dnia_service.produkcja(D)
    assert e["staraDroga"] is True and e["wyjscieKg"] == 238

def test_dzien_pusty_bez_dzielenia_przez_zero():
    b = bilans_dnia_service.bilans_dnia(date(2026, 1, 5))
    assert all(e["brakDanych"] and e["ubytekProc"] is None for e in b["etapy"])
    assert b["stany"] == {"doMagazynuZs": None, "przyprawioneZostalo": None}

def test_czerwony_wg_progow():  # produkcja 3,5% → czerwony; rozbiór nadwyżka −1,5% → czerwony
    ...

def test_strata_receptur_30_dni_i_za_malo_danych():  # receptura A: 12 dni wpisów, B: 4 dni; wpis 31 dni temu pominięty
    s = {r["recipeName"]: r for r in bilans_dnia_service.strata_receptur(D)}
    assert s["A"]["dni"] == 12 and s["A"]["zaMaloDanych"] is False
    assert s["A"]["proc"] == pytest.approx(ub / (zu + ub) * 100, abs=0.01)
    assert s["B"]["zaMaloDanych"] is True

def test_bilans_nic_nie_zapisuje():  # liczba wierszy stock_movements i seasoned_meat bez zmian po bilans_dnia()

def test_trasa_zla_data_400():  # route function called directly like test_zamkniecie_dnia_db
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd backend && DATABASE_URL=postgresql://postgres:p@localhost:55437/kebab_mes_test_inw python -m pytest tests/test_bilans_dnia_db.py -q`
Expected: FAIL, ModuleNotFoundError `app.services.bilans_dnia_service`

- [ ] **Step 3: Implement the service functions and the route listed in Interfaces**

Do sprawdzania progów użyj stałych `PROGI = {'rozbior': 2.0, 'masowanie': 2.0, 'produkcja': 3.0}` i `PROG_NADWYZKI = -1.0`. `ubytekProc` = ubytek ÷ wejście × 100, zaokrąglone do 2 miejsc; przy wejściu 0 zwróć None.

- [ ] **Step 4: Run tests to verify they pass**

Run: same as Step 2. Expected: all PASS

- [ ] **Step 5: Commit**

`git commit -m "feat(bilans-dnia): serwis i trasa bilansu dnia"`

### Task 2: Karta PK z faktów

**Files:**
- Modify: `backend/app/services/karta_pk/budowa.py` (`_wyroby`, `_mieso`, `_policz`, `_sygnatura`)
- Test: `backend/tests/test_karta_pk_fakty_db.py`

**Interfaces:**
- Consumes: nic z Task 1.
- Produces: wynik `zbuduj_karte(dzien, recipe_id)` dostaje pola `zrodlo: 'fakty'|'receptura'`, `czesc_bez_skanu: bool` i `ubytek_produkcji_kg: float` (Σ aktywnych `zamkniecie_dnia_wpisy.ubytek_kg` dnia dla partii tej receptury, przez `seasoned_meat.recipe_id`).

**Reguły (ze specyfikacji):**
- `fakty`: gdy dzień i receptura mają `finished_units`, a **każda** ma `seasoned_alloc` z kluczem innym niż `"_"`. Wtedy:
  - wyroby biorą się z `finished_units`;
  - kg mięsa = Σ alokacji (w kg przyprawionego) × `udzial_miesa`;
  - partie mięsa idą łańcuchem: sztuka → `seasoned_meat.id` → `seasoned_meat.source_deboning_ids` → `deboning_entries.raw_batch_no` (wsad), z podziałem kg po równo między wsady, jak `podzial_po_rowno`;
  - `meat_split` jest ignorowany;
  - przyprawy liczą się od kg mięsa z faktów.
- Mieszanka sztuk z alokacją i bez → `receptura`, `czesc_bez_skanu=True`.
- Brak `finished_units` → obecne zachowanie, `zrodlo='receptura'`, `czesc_bez_skanu=False`.
- `_sygnatura` obejmuje także wiersze mięsa (wsad, kg). Karta zatwierdzona dalej zwraca migawkę.

- [ ] **Step 1: Write the failing tests**

```python
def test_karta_z_faktow_kg_miesa_z_alokacji():   # 2 sztuki po 20 kg, alloc 20 kg każda, receptura 25/100 → kg_miesa 32
    k = zbuduj_karte(D, R)
    assert k["zrodlo"] == "fakty" and k["kg_miesa"] == 32.0

def test_karta_z_faktow_partie_z_rozbioru():     # seasoned.source_deboning_ids → raw_batch_no '901','902'
    assert {m["wsad"] for m in k["mieso"]} == {"901", "902"}

def test_karta_mieszana_to_receptura_z_flaga():  # jedna sztuka bez alloc ({"_":0})
    k = zbuduj_karte(D, R)
    assert k["zrodlo"] == "receptura" and k["czesc_bez_skanu"] is True

def test_karta_bez_finished_units_jak_dotad():   # tylko finished_goods
    assert zbuduj_karte(D, R)["zrodlo"] == "receptura"

def test_karta_ubytek_produkcji_z_wpisow():      # aktywny 2,5 + anulowany 4 → 2.5

def test_zatwierdzona_karta_ostrzega_po_zmianie_miesa():  # zmiana source_deboning_ids po zatwierdzeniu → flaga zmiany
```

- [ ] **Step 2: Run to verify they fail**

Run: `python -m pytest tests/test_karta_pk_fakty_db.py -q` (with DATABASE_URL as in Task 1). Expected: FAIL (KeyError 'zrodlo').

- [ ] **Step 3: Implement the rules above in budowa.py**

- [ ] **Step 4: Run the new tests and the existing card tests**

Run: `python -m pytest tests/test_karta_pk_fakty_db.py tests/test_karta_pk_budowa_db.py tests/test_karta_pk_zatwierdzanie_db.py tests/test_karta_pk_router.py -q`. Expected: all PASS.

- [ ] **Step 5: Commit**

`git commit -m "feat(karta-pk): kg mięsa i partie z faktów hali"`

### Task 3: Moduł PROTRIMA „Bilans dnia”

**Files:**
- Modify: `src/lib/api.ts` (typy `EtapBilansu`, `BilansDnia`, `StrataReceptury`; `bilansDniaApi.pobierz(dzien)`)
- Create: `src/protrima/modules/bilans-dnia/model.ts` (`etapTytul`, `ubytekOpis` reusing `ubytekTekst` from zamkniecie-dnia/model.ts)
- Create: `src/protrima/modules/bilans-dnia/BilansDniaModule.tsx`
- Create: `src/protrima/modules/bilans-dnia/BilansDnia.test.tsx`
- Modify: `src/protrima/shell/modules.tsx` (wpis `bilans-dnia`, ikona `Scale`, po `zamkniecie-dnia` w `W_PROTRIMA` i `NAV_SECTIONS`), `src/protrima/App.tsx`, `src-tauri/tauri.protrima.conf.json` → 0.26.0

**Interfaces:**
- Consumes: `GET /api/bilans-dnia` z Task 1 (kształt `bilans_dnia`).
- Day navigation is the same as in the Zamknięcie dnia module (`przesunDzien`, `dataPl` from `zamkniecie-dnia/model.ts`). Live updates via `useNaZywo(['rozbior','masowanie','plan'])`.

- [ ] **Step 1: Write the failing tests**

```tsx
it('pokazuje trzy etapy z ubytkiem i procentem')          // 'Rozbiór', '1 500 kg', 'ubytek 25 kg (1,7%)'
it('etap bez danych mówi „brak danych z hali”')
it('stara droga ma dopisek')                               // 'stara droga, bez skanów: bez bilansu'
it('czerwony etap ma data-czerwony="true"')
it('kliknięcie etapu rozwija partie')                      // after click: batchNo '778' visible
it('strata receptur: za mało danych (4 dni)')
it('strzałka ← pobiera poprzedni dzień')                  // pobierz called with '2026-12-20'
```

- [ ] **Step 2: Run to verify they fail**

Run: `npx vitest run src/protrima/modules/bilans-dnia`. Expected: FAIL (module not found).

- [ ] **Step 3: Implement the module, wire up shell and App, bump the version**

- [ ] **Step 4: Run the module and shell tests**

Run: `npx vitest run src/protrima/modules/bilans-dnia src/protrima/shell`. Expected: PASS.

- [ ] **Step 5: Commit**

`git commit -m "feat(protrima): moduł Bilans dnia"`

### Task 4: Karta PK — dopisek „szacunek z receptury”

**Files:**
- Modify: Karta PK screen and print in `src/protrima/modules/karta-pk/` (find the card header component) and the `KartaPK` type in `src/lib/api.ts` (`zrodlo`, `czesc_bez_skanu`, `ubytek_produkcji_kg`)
- Test: the existing card test file in that module

- [ ] **Step 1: Write the failing tests**

```tsx
it('karta z receptury pokazuje „szacunek z receptury”')
it('karta mieszana pokazuje też „część sztuk bez skanu partii”')
it('karta z faktów nie ma dopisku i pokazuje „Ubytek produkcji: 2,5 kg”')
it('druk karty z receptury ma dopisek')
```

- [ ] **Step 2: Run to verify they fail**

- [ ] **Step 3: Implement the notes on the screen and in the print**

- [ ] **Step 4: Run the card module tests and `npx tsc --noEmit` (detached, output to a file)**

Expected: PASS, tsc exit 0.

- [ ] **Step 5: Commit**

`git commit -m "feat(karta-pk): dopisek szacunek z receptury na ekranie i druku"`
