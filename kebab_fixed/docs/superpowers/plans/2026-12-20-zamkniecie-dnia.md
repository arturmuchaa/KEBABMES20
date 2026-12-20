# Zamknięcie dnia + info o zmianie partii — plan budowy

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Wieczorny ekran PROTRIMA „Zamknięcie dnia” (reszta przyprawionego per partia + domknięcie planów/masowania + przegląd rozbioru/załadunków) i komunikat „Zmiana partii” na HMI produkcji.

**Architecture:** Nowa usługa `zamkniecie_dnia_service.py` + router `/api/zamkniecie-dnia`; dwie nowe tabele (wpisy reszty, zamknięte dni) i znacznik rozliczenia braku przy sztukach. Akcje planów i masowania wołają istniejące usługi. Moduł PROTRIMA `zamkniecie-dnia` odświeża się przez `useNaZywo(['plan'])`. HMI: czysto frontendowy komunikat w `ScanPanel`.

**Tech Stack:** FastAPI + psycopg2 (raw SQL), pytest z bazą testową (`TEST_DATABASE_URL`, fixture `db`), React + TS + vitest, Tauri (PROTRIMA, produkcja).

**Spec:** `kebab_fixed/docs/superpowers/specs/2026-12-20-zamkniecie-dnia-design.md`

## Global Constraints
- Nic na ekranie zamknięcia nie blokuje pracy następnego dnia; „Dzień zamknięty” dostępny zawsze.
- Dzień = data w Europe/Warsaw z `finished_units.produced_at`; domyślnie dziś, „wczoraj, jeśli dziś nic” = ostatni dzień ze skanem, max 7 dni wstecz.
- Komunikat HMI: tylko informacja, nic do serwera, brak śladu w PK.
- UI PROTRIMA: ≤3 przyciski w pasku zakładki, reszta w „Więcej ▾” (zasady z `protrima-przyciski`).
- Repo publiczne: w testach tylko fikcyjne dane.
- Wersje: PROTRIMA 0.25.0 (`src-tauri/tauri.protrima.conf.json`), produkcja 1.0.15 (`src-tauri/tauri.produkcja.conf.json`).
- Testy długie na hel1 uruchamiać przez `setsid nohup … > plik` (mało pamięci).

## Review Focus
1. Wpis reszty dla partii, którą ktoś równolegle skanuje — `FOR UPDATE` na `seasoned_meat`, stan czytany w transakcji wpisu (test: skan po wpisie, poprawka liczy od aktualnego stanu).
2. Podwójny klik „Skończona” / ponowny zapis tego samego wpisu — nie dubluje ruchu (test w Task 1).
3. Partia już `closed` (np. po spisie) w sekcji a — „Zostało X kg” musi ją otworzyć z powrotem tylko gdy X > 0, a „Skończona” nic nie robi poza wpisem (test w Task 1).
4. Pusty dzień (niedziela) — wszystkie sekcje „✓ nic otwartego”, „Dzień zamknięty” działa (test w Task 2 i 3).
5. HMI po odświeżeniu w połowie partii — brak fałszywego komunikatu (localStorage; test w Task 4).

---

### Task 1: Serwer — reszta przyprawionego (sekcja a)

**Files:**
- Modify: `kebab_fixed/backend/app/migrations.py` (dopisać na końcu listy po `seasoned_brak_kg`)
- Create: `kebab_fixed/backend/app/services/zamkniecie_dnia_service.py`
- Modify: `kebab_fixed/backend/app/live_schema.py` (temat `"plan"`: dodać `"zamkniecie_dnia_wpisy"`, `"zamkniecie_dnia"`)
- Test: `kebab_fixed/backend/tests/test_zamkniecie_dnia_db.py`

**Interfaces:**
- Produces:
  - Tabela `zamkniecie_dnia_wpisy(id TEXT PK, dzien DATE, seasoned_id TEXT, batch_no TEXT, recipe_name TEXT, kg_przed NUMERIC(10,3), kg_wpisane NUMERIC(10,3), ubytek_kg NUMERIC(10,3), zuzycie_kg NUMERIC(10,3), skonczona BOOL, kto TEXT, kiedy TIMESTAMPTZ DEFAULT now(), anulowany_at TIMESTAMPTZ)`; indeks `(dzien, seasoned_id)`.
  - Tabela `zamkniecie_dnia(dzien DATE PK, kto TEXT, kiedy TIMESTAMPTZ, otwarte INT)`.
  - `finished_units.seasoned_brak_rozliczony_at TIMESTAMPTZ`.
  - `przyprawione_dnia(dzien: date) -> list[dict]` — wiersz: `{seasonedId, partia, receptura, zeszloKg, zeszloSzt, stanKg, zarezerwowaneKg, brakKg, wpis: {kgWpisane, ubytekKg, ubytekProc, skonczona, kto, kiedy} | None, ostrzezenia: list[str]}`.
  - `zapisz_reszte(dzien: date, seasoned_id: str, skonczona: bool, kg: float | None, kto: str) -> dict` (zwraca wiersz jak wyżej).
  - `ostatni_dzien_ze_skanem(dzis: date) -> date`.

- [ ] **Step 1: Testy (wzór fixture i helperów: `tests/test_przyprawione_skan_db.py` — `_partia`, `_plan`, `generate_units_from_plan_line`, `scan_produced`)**

```python
def test_sekcja_pokazuje_partie_zeskanowane_dzis(db):
    # partia sm1 '778' 500 kg, plan z alokacją 4×35, zeskanowane 2 szt.
    w = svc.przyprawione_dnia(DZIEN)
    assert [(r['partia'], r['zeszloKg'], r['zeszloSzt'], r['stanKg']) for r in w] == [('778', 70.0, 2, 430.0)]

def test_skonczona_zeruje_zamyka_i_zapisuje_ubytek(db):
    r = svc.zapisz_reszte(DZIEN, 'sm1', True, None, 'biuro')
    assert _sm('sm1')[0] == 0.0 and _status('sm1') == 'closed'
    assert r['wpis']['ubytekKg'] == 430.0 and r['wpis']['ubytekProc'] == round(430 / (70 + 430) * 100, 1)
    assert _ruchy('sm1', 'zamkniecie_dnia') == [('OUT', -430.0)]

def test_zostalo_x_kg_ustawia_stan(db):
    r = svc.zapisz_reszte(DZIEN, 'sm1', False, 400, 'biuro')
    assert _sm('sm1')[0] == 400.0 and r['wpis']['ubytekKg'] == 30.0

def test_nadwyzka_ubytek_ujemny_kg_produced_bez_zmian(db):
    r = svc.zapisz_reszte(DZIEN, 'sm1', False, 450, 'biuro')
    assert r['wpis']['ubytekKg'] == -20.0 and _sm('sm1')[0] == 450.0 and _produced('sm1') == 500.0
    assert _ruchy('sm1', 'zamkniecie_dnia') == [('IN', 20.0)]

def test_poprawka_cofa_poprzedni_i_liczy_od_aktualnego_stanu(db):
    svc.zapisz_reszte(DZIEN, 'sm1', False, 400, 'biuro')
    scan_produced(_kody()[2])                    # 35 kg po wpisie
    r = svc.zapisz_reszte(DZIEN, 'sm1', False, 360, 'biuro')
    # cofnięty ruch -30 → stan 430-35=395; nowy ubytek 395-360
    assert _sm('sm1')[0] == 360.0 and r['wpis']['ubytekKg'] == 35.0
    assert len(_wpisy_aktywne('sm1')) == 1

def test_ponowny_identyczny_zapis_nie_dubluje(db):
    svc.zapisz_reszte(DZIEN, 'sm1', True, None, 'biuro')
    svc.zapisz_reszte(DZIEN, 'sm1', True, None, 'biuro')
    assert _ruchy('sm1', 'zamkniecie_dnia') == [('OUT', -430.0)]

def test_skonczona_zwalnia_rezerwacje_dnia_ostrzega_o_przyszlym_planie(db):
    # plan dzisiejszy rezerwuje 70 kg reszty, plan jutrzejszy 'PP/2' ma 2 szt. z etykietą '778'
    r = svc.zapisz_reszte(DZIEN, 'sm1', True, None, 'biuro')
    assert _sm('sm1')[1] == 0.0
    assert any('PP/2' in o and '778' in o for o in r['ostrzezenia'])

def test_zostalo_mniej_niz_zarezerwowane_ostrzega(db):
    # jutrzejszy plan rezerwuje 300 kg
    r = svc.zapisz_reszte(DZIEN, 'sm1', False, 120, 'biuro')
    assert any('zarezerwowane 300' in o for o in r['ostrzezenia'])

def test_wpis_rozlicza_brak_przyprawionego(db):
    # sztuka z seasoned_brak_kg=10 z partii 778, dzień DZIEN
    svc.zapisz_reszte(DZIEN, 'sm1', False, 0.5, 'biuro')
    assert _brak_rozliczony(kod) is not None

def test_partia_zamknieta_po_spisie_zostalo_otwiera(db):
    # sm1 status closed, kg 0; wpis 'zostało 12'
    svc.zapisz_reszte(DZIEN, 'sm1', False, 12, 'biuro')
    assert _status('sm1') != 'closed' and _sm('sm1')[0] == 12.0
```

- [ ] **Step 2: Uruchom — FAIL (brak modułu)**
Run: `cd kebab_fixed/backend && TEST_DATABASE_URL=… python3 -m pytest -q tests/test_zamkniecie_dnia_db.py`

- [ ] **Step 3: Migracje + `zamkniecie_dnia_service.py`**
- Zużycie dnia per partia: suma `seasoned_alloc[sid]` sztuk z `(produced_at AT TIME ZONE 'Europe/Warsaw')::date = dzien` (klucz `_` pomijać). Plus partie z `seasoned_brak_kg > 0 AND seasoned_brak_rozliczony_at IS NULL` z ostatnich 7 dni (dopasowanie po `finished_units.batch_no` → otwarta lub najnowsza `seasoned_meat.batch_no`).
- `zapisz_reszte`: transakcja, `SELECT … FROM seasoned_meat WHERE id=%s FOR UPDATE`; jeśli aktywny wpis (dzien, sid) istnieje — gdy `(skonczona, kg)` identyczne → zwróć bez zmian; inaczej cofnij jego ruch (`create_stock_movement` odwrotny, `source_type='zamkniecie_dnia'`, `source_id=wpis.id`), przywróć `kg_available` o `ubytek_kg`, ustaw `anulowany_at`. Potem `kg_przed` = bieżący `kg_available` (0 gdy `closed`), `kg_wpisane` = 0 przy `skonczona`, `ubytek = kg_przed − kg_wpisane`. Ruch OUT (ubytek>0) / IN (ubytek<0). `UPDATE seasoned_meat SET kg_available=…, status = CASE skonczona OR kg_wpisane<=0.001 THEN 'closed' WHEN status='closed' THEN 'available' ELSE status END, reconciled_at=now(), reconcile_reason='Zamknięcie dnia DD.MM'` — `kg_produced` bez zmian.
- `skonczona`: zwolnij `kg_reserved` przypadające na linie planów z `plan_date <= dzien` (rezerwacja linii − `zjedzona_rezerwacja`, z `przyprawione_skan_service`); ostrzeżenia: linie planów `plan_date > dzien` ze sztukami `status='planned'` i `batch_no` tej partii → „{plan_no} ma {n} szt. z partii {nr} — po zamknięciu te etykiety nie mają mięsa”.
- `kg_wpisane < kg_reserved` (po zwolnieniu) → „zarezerwowane {rez:g} kg, zostało {x:g} kg”.
- `zuzycie_kg` = zeszło przy skanie tego dnia; `ubytekProc = round(ubytek / (zuzycie + ubytek) * 100, 1)` (0 gdy mianownik ≤ 0).
- Rozlicz brak: `UPDATE finished_units SET seasoned_brak_rozliczony_at=now() WHERE seasoned_brak_kg>0 AND seasoned_brak_rozliczony_at IS NULL AND batch_no=%s AND (produced_at AT TIME ZONE 'Europe/Warsaw')::date <= dzien`.

- [ ] **Step 4: Uruchom — PASS**
- [ ] **Step 5: Ostrzeżenie `brak_przyprawionego` w `planowanie_service.py` (~l. 742) filtruje `AND fu.seasoned_brak_rozliczony_at IS NULL`; test w `test_zamkniecie_dnia_db.py::test_rozliczony_brak_znika_z_planowania`.**
- [ ] **Step 6: Commit** `feat(zamkniecie-dnia): reszta przyprawionego per partia`

### Task 2: Serwer — przegląd dnia, akcje, „Dzień zamknięty”, router

**Files:**
- Modify: `kebab_fixed/backend/app/services/zamkniecie_dnia_service.py`
- Create: `kebab_fixed/backend/app/routes/zamkniecie_dnia.py`
- Modify: `kebab_fixed/backend/app/main.py` (import i `include_router` obok `inwentaryzacja`, l. ~133 i ~210)
- Test: `kebab_fixed/backend/tests/test_zamkniecie_dnia_db.py`, `kebab_fixed/backend/tests/test_zamkniecie_dnia_routes.py`

**Interfaces:**
- Consumes: Task 1.
- Produces:
  - `przeglad_dnia(dzien: date) -> dict` = `{dzien, zamkniety: {kto, kiedy, otwarte} | None, przyprawione: [...Task1], plany: [{planId, planNo, dzien, receptury, zrobione, razem, moznaUsunac}], masowanie: [{orderId, orderNo, dzien, receptura, status, masownica}], rozbior: [{id, opis, od}], zaladunki: [{vehicleId, opis, od}], ostrzezenia: [{typ, tekst}], doZrobienia: int}`.
  - `zamknij_dzien(dzien: date, kto: str) -> dict` (upsert; `otwarte` = `doZrobienia` w chwili zapisu).
  - REST (prefix `/api/zamkniecie-dnia`): `GET ?dzien=YYYY-MM-DD` (bez parametru → `ostatni_dzien_ze_skanem(dziś)`), `POST /przyprawione` body `{dzien, seasonedId, skonczona, kg}`, `POST /zamknij` body `{dzien}`, `POST /plany/przenies-wszystkie` body `{dzien}`. Akcje pojedyncze UI woła istniejącymi endpointami: `/api/production-plans/{id}/przenies-reszte`, `PATCH /api/production-plans/{id}/status` `{status:'done'}`, `DELETE /api/production-plans/{id}`, `PATCH /api/mixing/{id}/move` `{date}`, `PATCH /api/mixing/{id}/cancel`. `kto` jak `_kto(request)` w `routes/inwentaryzacja.py`.

- [ ] **Step 1: Testy**

```python
def test_przeglad_pustego_dnia(db):
    p = svc.przeglad_dnia(date(2026, 12, 27))
    assert p['doZrobienia'] == 0 and all(p[k] == [] for k in ('przyprawione', 'plany', 'masowanie', 'rozbior', 'zaladunki'))

def test_plan_z_niezrobionymi(db):          # active, plan_date <= dzien, qty>qty_done
    assert [(x['planNo'], x['zrobione'], x['razem'], x['moznaUsunac']) for x in svc.przeglad_dnia(DZIEN)['plany']] == [('PP/1', 2, 4, False)]

def test_masowanie_otwarte_do_dnia(db):     # status in ('planned','confirmed','in_progress'), plan_date <= dzien
    assert [m['orderNo'] for m in svc.przeglad_dnia(DZIEN)['masowanie']] == ['MO/1']

def test_przenies_wszystkie_plany(db):      # woła planowanie_service.przenies_reszte dla każdego
    svc.przenies_wszystkie_plany(DZIEN)
    assert svc.przeglad_dnia(DZIEN)['plany'] == []

def test_zamknij_dzien_zapisuje_i_nie_blokuje(db):
    z = svc.zamknij_dzien(DZIEN, 'biuro')
    assert z['otwarte'] == svc.przeglad_dnia(DZIEN)['doZrobienia']
    scan_produced(_kody()[3])               # skan po zamknięciu działa
    assert svc.przeglad_dnia(DZIEN)['zamkniety']['kto'] == 'biuro'

def test_route_get_i_post(client):          # test_zamkniecie_dnia_routes.py, wzór: tests/test_order_split_routes.py
    assert client.get('/api/zamkniecie-dnia?dzien=2026-12-27').status_code == 200
    assert client.post('/api/zamkniecie-dnia/zamknij', json={'dzien': '2026-12-27'}).json()['otwarte'] == 0
```

- [ ] **Step 2: FAIL** → **Step 3: implementacja** (otwarty rozbiór i załadunek: wykonawca dobiera kryterium z istniejących statusów — rozbiór: wpisy/pobrania dnia bez zakończenia; załadunek: auto z paletami `loaded` i niezamkniętym kursem; ostrzeżenia = wynik istniejącej funkcji ostrzeżeń Planowania przefiltrowany do typów `stary_plan, reszta_produkcji, stare_masowanie, szkic_zalegly, brak_przyprawionego`) → **Step 4: PASS** → **Step 5: Commit** `feat(zamkniecie-dnia): przegląd dnia i akcje`

### Task 3: PROTRIMA — moduł „Zamknięcie dnia” (0.25.0)

**Files:**
- Create: `kebab_fixed/src/protrima/modules/zamkniecie-dnia/ZamkniecieDniaModule.tsx`, `model.ts`, `ZamkniecieDnia.test.tsx`
- Modify: `kebab_fixed/src/protrima/shell/modules.tsx` (`ALL_MODULES` wpis `{ key: 'zamkniecie-dnia', label: 'Zamknięcie dnia', icon: MoonStar }`, dodać do `W_PROTRIMA`, `NAV_SECTIONS` „Produkcja” zaraz po `planowanie`)
- Modify: `kebab_fixed/src/protrima/App.tsx` (render jak `inwentaryzacja`, l. ~489)
- Modify: `kebab_fixed/src-tauri/tauri.protrima.conf.json` → `0.25.0`

**Interfaces:**
- Consumes: REST z Task 2; `useNaZywo(['plan','wyrob'], wczytaj, { aktywny: active })` (`@/hooks/useNaZywo`); wzór układu i `setCtx/setCmds` jak `InwentaryzacjaModule`.
- Produces: `model.ts`: `typ PrzegladDnia` (pola jak `przeglad_dnia`), `ubytekTekst(kg: number, proc: number): string` → `"ubytek 12,4 kg (2,1%)"` / `"nadwyżka 3 kg"`.

- [ ] **Step 1: Testy (vitest, mock fetch jak w `Inwentaryzacja.test.tsx`)**
  - `pusty dzień: każda sekcja "✓ nic otwartego", przycisk "Dzień zamknięty" aktywny`
  - `wiersz partii: klik "Skończona" wysyła POST /przyprawione {skonczona:true,kg:null}, potem pokazuje "ubytek 430 kg (86%)"`
  - `"Zostało" z pustym polem nie wysyła; 400 → POST {skonczona:false,kg:400}`
  - `ostrzeżenia wiersza widoczne pod partią`
  - `plany: "Przenieś wszystkie na jutro" woła /plany/przenies-wszystkie; "Usuń" tylko gdy moznaUsunac`
  - `nagłówek po zamknięciu: "Zamknięty przez biuro o 18:40 · 2 otwarte"`
  - `ubytekTekst(12.4, 2.1) === 'ubytek 12,4 kg (2,1%)'; ubytekTekst(-3, -0.5) === 'nadwyżka 3 kg'`
- [ ] **Step 2: FAIL** → **Step 3: implementacja** — wybór dnia (strzałki ◀ ▶ + data), sekcje a–f z licznikami; sekcja bez pozycji = jedna linia „✓ nic otwartego”; w wierszu partii: pole kg + „Zostało”, przycisk „Skończona”; pasek zakładki: „Dzień zamknięty” (główny), „Odśwież”, reszta w „Więcej ▾”. Rozbiór/załadunki: przycisk „Otwórz” przełącza moduł (`rozbior` / `wysylki`) przez istniejący mechanizm zakładek. → **Step 4: PASS + `npx tsc --noEmit -p .` bez błędów w nowych plikach** → **Step 5: Commit** `feat(protrima): zamknięcie dnia; PROTRIMA 0.25.0`

### Task 4: HMI produkcji — komunikat „Zmiana partii” (1.0.15)

**Files:**
- Create: `kebab_fixed/src/features/production-hmi/zmianaPartii.ts`, `zmianaPartii.test.ts`
- Modify: `kebab_fixed/src/features/production-hmi/components/ScanPanel.tsx` (po udanym skanie, l. ~126–135)
- Modify: `kebab_fixed/src-tauri/tauri.produkcja.conf.json` → `1.0.15`
- Test: `kebab_fixed/src/features/production-hmi/components/scanPanel.test.tsx`

**Interfaces:**
- Produces: `sprawdzZmianePartii(nowa: string | undefined, magazyn?: Storage): { z: string; na: string } | null` — klucz `localStorage` `produkcja.ostatniaPartia`; pusta/undefined partia → `null` i bez zapisu; brak zapamiętanej → zapisuje, `null`; inna → zapisuje nową, zwraca `{z, na}`; ta sama → `null`. Partia = `ScanResult.batchNo` (dla PM to cały numer z etykiety).

- [ ] **Step 1: Testy**
  - `pierwszy skan bez zapamiętanej partii → null, zapisuje '778'`
  - `ta sama partia → null`
  - `'778' potem '779' → {z:'778', na:'779'}, potem '779' → null`
  - `po "odświeżeniu" (nowe wywołanie z tym samym Storage) '779' → null`
  - `scanPanel: skan z batchNo innym niż poprzedni pokazuje dialog z tekstem "Zmiana partii: 778 → 779" i przyciskiem OK; klik OK zamyka; skan błędny nie pokazuje`
- [ ] **Step 2: FAIL** → **Step 3: implementacja** — pełnoekranowa nakładka (role="alertdialog"), tekst ≥ 64 px, kontrastowa (żółte tło, czarny tekst), przycisk „OK” ≥ 80 px wys.; nie wstrzymuje kolejnych skanów (pole skanu dalej przyjmuje kod; nowy skan zamyka nakładkę). → **Step 4: PASS** → **Step 5: Commit** `feat(produkcja): komunikat zmiany partii; produkcja 1.0.15`

### Task 5: Weryfikacja, przegląd, zrzuty

- [ ] Pełne testy serwera z filtrem `-k "zamkniecie or przyprawione or scan or plan or seasoned or planowanie or mixing"` (przez `setsid nohup`), vitest dla `src/protrima/modules/zamkniecie-dnia` i `src/features/production-hmi`.
- [ ] Jeden niezależny przegląd całej gałęzi (najmocniejszy model).
- [ ] Zrzuty: ekran Zamknięcie dnia (pełne okno + wąski panel) na kopii danych, nakładka HMI — do akceptacji właściciela przed wdrożeniem.
- [ ] Push, CI zielone.
