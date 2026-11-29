# Karta realizacji produkcji PK — plan wdrożenia

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Moduł PROTRIMA „Karty produkcji (HACCP)”: karta oPRP 2.5.1 dla każdej receptury z każdego dnia, mięso z partii wyrobów, przyprawy i opakowania z podpowiedzią dostawy wg FIFO, zatwierdzanie przez biuro z ewidencją zużycia dostaw, wydruk A4.

**Architecture:** Backend FastAPI: nowy pakiet `app/services/karta_pk/` (czyste obliczenia, budowa karty z `finished_goods`, pule dostaw i FIFO, zatwierdzanie z rewizjami, bilans), router `/api/production-cards`, DDL w osobnym module schematu. Frontend: nowy moduł `src/protrima/modules/karty-pk/` (lista dni, karta, wybór dostawy, bilans, wydruk), klient w `src/lib/api.ts`, odświeżanie na żywo tematem `wyrob`.

**Tech Stack:** Python 3.10, FastAPI, psycopg2 (helpery `app.db`), pytest (testy `_db` na `kebab_mes_test`); React 18 + TypeScript, vitest + Testing Library, Playwright do zrzutów.

**Spec:** `docs/superpowers/specs/2026-11-29-karta-realizacji-produkcji-design.md`

## Global Constraints

- Gałąź `feat/protrima-karta-pk-20261129`, worktree `/opt/kebab/wt-karta-pk`; katalog kodu `kebab_fixed/`.
- Repo jest publiczne: w testach tylko dane fikcyjne (nazwy dostawców, NIP-y, partie). Kopia produkcji `kebab_prodcopy_kartapk` tylko do sprawdzeń ręcznych.
- Testy DB: `cd kebab_fixed/backend && TEST_DATABASE_URL=postgresql://postgres:p@localhost:55437/kebab_mes_test /opt/kebab/venv/bin/python -m pytest tests/<plik> -q`. Nowe tabele dopisać do `_TRUNCATE` w `tests/conftest.py`.
- Testy frontu: `cd kebab_fixed && npx vitest run <ścieżka>`; tsc zakresu: `npx tsc --noEmit -p tsconfig.json`.
- Numer karty: istniejące `card_no_for(plan_date, recipe_id)` z `app/services/production_report_service.py` (format `PK/N/MM/RR`, licznik `pk_YYYYMM`). Nie tworzyć drugiej numeracji.
- Partia wyrobu = `finished_goods.batch_no` bez zmian; wsady = `kebab_batch_wsad(batch_no).split('/')`; TPS = `best_before(produced_date, recipes.shelf_life_days)` z `app/utils/unit_codes.py`.
- Udział mięsa = 100 / (100 + Σ `recipe_ingredients.qty_per_100kg`), litry jak kg.
- Ewidencja NIE zmienia `ingredient_stock.qty_available`, `packaging.kg_available` ani `stock_movements`.
- Zasada „ostrzega, nie blokuje”: rozbieżność = ostrzeżenie; zatwierdzenie z ostrzeżeniami wymaga `uwagi` (min. 3 znaki). Jedyna twarda blokada: wiersz wymagający dostawy z pustym rozpisem (brak jakiegokolwiek `df_no`).
- Statusy karty: `szkic` | `zatwierdzona`. Status rozpisu: `podpowiedz` | `zatwierdzona`. Źródło wiersza: `receptura` | `sztuki` | `reczne`.
- Teksty UI po polsku, liczby `pl-PL`, kg z 1 miejscem po przecinku (przyprawy do 0,01 kg).
- Standard UX PROTRIMA: Tab/Enter między polami, Esc zamyka listę, Ctrl+Enter zatwierdza, Ctrl+P drukuje, autofocus na pierwszym brakującym polu, komunikat błędu przy polu, puste stany.

## Review Focus

1. Wyrób z wsadem, którego nie ma w `raw_batches` (literówka na hali) → wiersz mięsa czerwony „partia 7xx nie istnieje w przyjęciach”; zatwierdzenie bez wyjaśnienia zwraca 409 z listą ostrzeżeń, z wyjaśnieniem przechodzi. Test w Task 3 i Task 5.
2. Dwie osoby zatwierdzają jednocześnie karty biorące tę samą dostawę → druga widzi ostrzeżenie „dostawa DF/3/11 ma już tylko 1,2 kg” (blokada doradcza gwarantuje, że ostrzeżenie liczy się z aktualnej puli) i musi je wyjaśnić. Test w Task 5.
3. Wyrób dopisany na hali po zatwierdzeniu karty (więcej sztuk niż w migawce) → karta pokazuje „Zmieniły się dane hali od zatwierdzenia” i proponuje „Popraw kartę”; migawka zatwierdzona się nie zmienia. Test w Task 5.
4. Receptura bez składników albo składnik z ilością 0 → udział mięsa 100 %, wiersz z 0 pominięty, bez dzielenia przez zero. Test w Task 2.
5. Dzień przed datą startu ewidencji → przyprawy i opakowania bez podpowiedzi FIFO, pole ręcznego numeru dostawy; zatwierdzenie nie wymaga dostawy z ewidencji. Test w Task 4.

---

### Task 1: Schemat bazy

**Files:**
- Create: `kebab_fixed/backend/app/production_cards_schema.py`
- Modify: `kebab_fixed/backend/app/migrations.py` (import `DDL as PRODUCTION_CARDS_DDL` obok `DEBONING_SETTLEMENT_DDL`, dopisanie `*PRODUCTION_CARDS_DDL` do listy migracji ZA `CREATE TABLE IF NOT EXISTS production_cards`)
- Modify: `kebab_fixed/backend/tests/conftest.py` (`_TRUNCATE` += `production_card_allocations`, `production_card_items`, `production_card_revisions`, `production_card_opening`, `production_cards`)
- Test: `kebab_fixed/backend/tests/test_karta_pk_schemat_db.py`

**Interfaces:**
- Produces (tabele):
  - `production_cards` + kolumny: `status TEXT NOT NULL DEFAULT 'szkic'`, `confirmed_at TIMESTAMPTZ`, `confirmed_by TEXT`, `freeze_temp_c NUMERIC(5,1)`, `freeze_hours NUMERIC(5,1)`, `organoleptic TEXT`, `organoleptic_note TEXT`, `loss_kg NUMERIC(10,1)`, `notes TEXT NOT NULL DEFAULT ''`, `done_by TEXT`, `revision INTEGER NOT NULL DEFAULT 0`, `meat_split JSONB NOT NULL DEFAULT '{}'`, `snapshot JSONB`, `confirm_note TEXT`.
  - `production_card_items(id TEXT PK, card_id TEXT REFERENCES production_cards(id) ON DELETE CASCADE, kind TEXT CHECK (kind IN ('przyprawa','opakowanie')), item_ref TEXT NOT NULL, name TEXT NOT NULL, unit TEXT NOT NULL, qty_needed NUMERIC(12,3) NOT NULL, source TEXT CHECK (source IN ('receptura','sztuki','reczne')), seq INTEGER NOT NULL DEFAULT 0)`.
  - `production_card_allocations(id TEXT PK, item_id TEXT REFERENCES production_card_items(id) ON DELETE CASCADE, lot_kind TEXT CHECK (lot_kind IN ('ingredient_stock','reception_packaging','reczna')), lot_ref TEXT, df_no TEXT NOT NULL, supplier_batch_no TEXT, expiry_date DATE, qty NUMERIC(12,3) NOT NULL CHECK (qty > 0), status TEXT CHECK (status IN ('podpowiedz','zatwierdzona')), chosen_by TEXT NOT NULL DEFAULT 'fifo', created_at TIMESTAMPTZ DEFAULT now())` + indeks `(lot_kind, lot_ref) WHERE status='zatwierdzona'`.
  - `production_card_revisions(id BIGSERIAL PK, card_id TEXT NOT NULL, revision INTEGER NOT NULL, action TEXT CHECK (action IN ('zatwierdzenie','poprawka')), reason TEXT, by_subject TEXT, at TIMESTAMPTZ DEFAULT now(), snapshot JSONB NOT NULL, UNIQUE(card_id, revision, action))`.
  - `production_card_opening(lot_kind TEXT, lot_ref TEXT, remaining NUMERIC(12,3) NOT NULL, set_by TEXT, set_at TIMESTAMPTZ DEFAULT now(), PRIMARY KEY (lot_kind, lot_ref))`.
  - `app_settings` klucz `karty_pk_start` (wartość ISO data; brak = ewidencja nieuruchomiona).

- [ ] **Step 1: Write the failing test** `test_tabele_karty_istnieja_i_migracja_powtarzalna(db)`: po `run_migrations()` dwukrotnie `information_schema.columns` zawiera `production_cards.status`, `production_cards.meat_split`, `production_card_allocations.lot_kind`; insert alokacji z `qty=0` rzuca `psycopg2.errors.CheckViolation`.
- [ ] **Step 2: Run** `pytest tests/test_karta_pk_schemat_db.py -q` → FAIL (brak kolumn).
- [ ] **Step 3: Implement** `DDL: list[str]` w `production_cards_schema.py` (wyłącznie `ALTER TABLE … ADD COLUMN IF NOT EXISTS` i `CREATE … IF NOT EXISTS`), podpięcie w `migrations.py`, schemat bazy testowej odświeżyć `DATABASE_URL=$TEST_DATABASE_URL python3 -c "from app.migrations import run_migrations; run_migrations()"`.
- [ ] **Step 4: Run** test → PASS.
- [ ] **Step 5: Commit** `feat(karta-pk): schemat kart realizacji produkcji i ewidencji dostaw`.

### Task 2: Czyste obliczenia

**Files:**
- Create: `kebab_fixed/backend/app/services/karta_pk/__init__.py`, `kebab_fixed/backend/app/services/karta_pk/obliczenia.py`
- Test: `kebab_fixed/backend/tests/test_karta_pk_obliczenia.py`

**Interfaces:**
- Produces:
  - `udzial_miesa(skladniki: list[float]) -> float` — ułamek 0–1.
  - `wsady_z_partii(batch_no: str) -> list[str]` — `'201126 723/728'` → `['723','728']`, puste części pomijane.
  - `podzial_po_rowno(kg: float, wsady: list[str]) -> dict[str, float]` — zaokrąglenie do 0,1, reszta na ostatni wsad, suma == kg.
  - `@dataclass Pula: kind: str; ref: str; df_no: str; received_date: date; seq: tuple; expiry: date | None; supplier_batch_no: str | None; zostalo: float`
  - `fifo(potrzeba: float, pule: list[Pula]) -> tuple[list[tuple[Pula, float]], float]` — zwraca rozpis i brak (niedobór > 0 gdy pule nie wystarczą). Kolejność: `received_date`, `seq`, `expiry` (None na końcu). Pule z `zostalo <= 0` pomijane.

- [ ] **Step 1: Write the failing tests**
  - `test_udzial_miesa_kirmizi`: `round(udzial_miesa([1.5,1.75,2.5,1.5,0.5,0.1,18,1,0.1]), 4) == 0.7877`
  - `test_udzial_miesa_bez_skladnikow`: `udzial_miesa([]) == 1.0`; `udzial_miesa([0, 0]) == 1.0`
  - `test_wsady`: `wsady_z_partii('201126 723/728') == ['723','728']`; `wsady_z_partii('271126 743') == ['743']`; `wsady_z_partii('743') == ['743']`
  - `test_podzial_po_rowno`: `podzial_po_rowno(2375.0, ['723','728']) == {'723': 1187.5, '728': 1187.5}`; `sum(podzial_po_rowno(100.0, ['a','b','c']).values()) == 100.0`
  - `test_fifo_dzieli_na_dwie_dostawy`: pule A(1.11, zostalo 2.0), B(7.11, zostalo 5.0); `fifo(3.2, [B, A])` → `[(A, 2.0), (B, 1.2)]`, brak `0`
  - `test_fifo_niedobor`: `fifo(10, [A])` → `[(A, 2.0)]`, brak `8.0`
  - `test_fifo_ten_sam_dzien_po_numerze`: dwie pule z tą samą datą, `seq` (11,3) i (11,1) → najpierw (11,1)
- [ ] **Step 2: Run** `pytest tests/test_karta_pk_obliczenia.py -q` → FAIL (import).
- [ ] **Step 3: Implement** funkcje w `obliczenia.py` (bez dostępu do bazy). Kwoty zaokrąglać `round(x, 3)`.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(karta-pk): obliczenia karty — udział mięsa, wsady, FIFO`.

### Task 3: Budowa karty z danych produkcji

**Files:**
- Create: `kebab_fixed/backend/app/services/karta_pk/budowa.py`
- Test: `kebab_fixed/backend/tests/test_karta_pk_budowa_db.py`

**Interfaces:**
- Consumes: Task 1 tabele; Task 2 `udzial_miesa`, `wsady_z_partii`, `podzial_po_rowno`; `card_no_for`; `best_before`; `kebab_batch_wsad`.
- Produces:
  - `dni_z_produkcja(od: date, do: date) -> list[dict]` — `[{date, cards: [{card_id|None, card_no|None, recipe_id, recipe_name, szt, kg, status, braki: int}]}]`, najnowsze dni pierwsze; numer PK nadawany dopiero przy `zbuduj_karte`.
  - `zbuduj_karte(dzien: date, recipe_id: str) -> dict` — klucze: `card_id, card_no, date, recipe {id,name}, status, revision, kg_wyrobu, kg_miesa, udzial_miesa, wyroby[], mieso[], skladniki[], opakowania[], pola {freeze_temp_c, freeze_hours, organoleptic, organoleptic_note, loss_kg, notes, done_by}, ostrzezenia[], zmiany_od_zatwierdzenia: bool`.
  - `wyroby[]`: `{batch_no, product_type_name, kg_per_unit, client_name, szt, kg, tps, wsady[]}`.
  - `mieso[]`: `{grupa: batch_no, wsad, raw_batch_no, material_name, reception_no, received_date, supplier_name, document_no, supplier_batches: [{no, slaughter_date, kg}], kg, znaleziona: bool}`; kg z `production_cards.meat_split[batch_no][wsad]` jeśli zapisane, inaczej `podzial_po_rowno(kg_wyrobu_grupy × udzial, wsady)`.
  - `skladniki[]` (przyprawy) i `opakowania[]`: `{item_id|None, kind, item_ref, name, unit, qty, source, bez_dostawy: bool (is_unlimited), rozpis: []}` — rozpis wypełnia Task 4.
- Na zatwierdzonej karcie: dane z `production_cards.snapshot`; `zmiany_od_zatwierdzenia = True`, gdy świeżo policzone `wyroby` różnią się od migawki (sztuki lub kg).

- [ ] **Step 1: Write the failing tests** (dane fikcyjne: dostawca „Hurtownia Testowa”, receptura „TEST-KIRMIZI” z 2 składnikami 1,5 kg i 18 L wody, opakowanie „METAL 65CM”):
  - `test_karta_mieso_z_wsadu`: 2 pozycje `finished_goods` 27.11 z partią `'271126 743'` (30 szt × 20 kg, 10 szt × 30 kg) i przyjęcie `42/11` z partią 743 → `mieso == [{wsad:'743', reception_no:'42/11', kg: round(900 × 100/119.5, 1), znaleziona: True, …}]`; `wyroby` mają 2 wiersze; `tps` == `best_before('2026-11-27', 364)`.
  - `test_karta_dwa_wsady_po_rowno`: partia `'201126 723/728'`, 2375 kg wyrobu → dwa wiersze mięsa po połowie kg mięsa.
  - `test_karta_nieznany_wsad`: partia `'271126 999'` bez `raw_batches` → `mieso[0].znaleziona is False`, `ostrzezenia` zawiera `'partia 999 nie istnieje w przyjęciach'`.
  - `test_karta_skladniki_i_opakowania`: `skladniki` = 2 wiersze z `qty = kg_miesa × qty_per_100kg / 100` (woda `bez_dostawy: True`); `opakowania == [{name:'METAL 65CM', qty: 40, source:'sztuki', …}]`.
  - `test_numer_pk_staly`: dwa wywołania `zbuduj_karte` → ten sam `card_no` w formacie `PK/1/11/26`.
  - `test_dni_z_produkcja`: dwie receptury jednego dnia → jeden dzień z dwiema kartami, `card_no` None przed otwarciem.
- [ ] **Step 2: Run** `pytest tests/test_karta_pk_budowa_db.py -q` → FAIL.
- [ ] **Step 3: Implement** `dni_z_produkcja`, `zbuduj_karte` w `budowa.py` (zapytania przez `query_all`/`query_one`; rekord `production_cards` tworzony przez `card_no_for`, potem `SELECT id`).
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Ręcznie na kopii produkcji:** `DATABASE_URL=postgresql:///kebab_prodcopy_kartapk?host=/var/run/postgresql sudo -u postgres -E /opt/kebab/venv/bin/python -c "from app.services.karta_pk.budowa import zbuduj_karte; import json,datetime; print(json.dumps(zbuduj_karte(datetime.date(2026,11,27), '<id VATAN>'), default=str, ensure_ascii=False, indent=1))"` — mięso: partia 743 → przyjęcie 42/11; kg wyrobu = 2220. Zanotować wynik w opisie commita. (Uwaga: tworzy wiersz w `production_cards` kopii — kopia jest jednorazowa.)
- [ ] **Step 6: Commit** `feat(karta-pk): budowa karty z wyrobów dnia, mięso z partii surowca`.

### Task 4: Pule dostaw i podpowiedzi FIFO

**Files:**
- Create: `kebab_fixed/backend/app/services/karta_pk/dostawy.py`
- Modify: `kebab_fixed/backend/app/services/karta_pk/budowa.py` (wywołanie `podpowiedz_rozpis` dla wierszy szkicu)
- Test: `kebab_fixed/backend/tests/test_karta_pk_dostawy_db.py`

**Interfaces:**
- Consumes: Task 2 `Pula`, `fifo`; Task 3 `zbuduj_karte`.
- Produces:
  - `data_startu() -> date | None` (z `app_settings.karty_pk_start`).
  - `pule(kind: str, item_ref: str, dzien: date, bez_karty: str | None = None) -> list[Pula]` — przyprawy: `ingredient_stock` WHERE `ingredient_id=item_ref` AND `COALESCE(received_date, created_at::date) <= dzien`; `df_no` = `ingredient_receptions.reception_no` gdy `reception_id` wskazuje przyjęcie DF, inaczej `f"stan z {data:%d.%m.%Y}" + (f" · faktura {invoice_no}" if invoice_no else "")`; opakowania: `ingredient_reception_packaging` WHERE `packaging_id=item_ref` JOIN `ingredient_receptions` (data, `reception_seq`). `zostalo` = (`production_card_opening.remaining` jeśli wpis istnieje, inaczej przyjęta ilość `qty_initial`/`qty`) − Σ zatwierdzonych rozpisów (poza kartą `bez_karty`).
  - `podpowiedz_rozpis(karta: dict) -> dict` — dla każdego wiersza bez zapisanego rozpisu: jeśli `data_startu()` jest None albo `karta.date < data_startu()` → `rozpis = []`, `tryb = 'reczny'`; inaczej FIFO z pul pomniejszonych o podpowiedzi wcześniejszych niezatwierdzonych kart (kolejność: data, potem `card_no` numerycznie). Wiersz z niedoborem dostaje `brak: float`. Karta dostaje `blokuja: [card_no…]` z wcześniejszych niezatwierdzonych kart, które zabrały pulę.
  - `lista_dostaw(kind, item_ref, dzien, card_id) -> list[dict]` — do listy rozwijanej: `{lot_kind, lot_ref, df_no, supplier_batch_no, expiry_date, zostalo, supplier_name}`.

- [ ] **Step 1: Write the failing tests:**
  - `test_pula_pomniejszona_o_zatwierdzone`: `ingredient_stock` 25 kg z przyjęcia `DF/3/11`, zatwierdzony rozpis 10 kg na innej karcie → `pule(...)[0].zostalo == 15.0`, `df_no == 'DF/3/11'`.
  - `test_pula_bez_przyjecia_df`: wiersz `ingredient_stock` bez `reception_id`, `invoice_no='FV/1'`, `received_date=2026-11-02` → `df_no == 'stan z 02.11.2026 · faktura FV/1'`.
  - `test_podpowiedz_dzieli_na_dwie`: pule 2,0 i 5,0 kg, potrzeba 3,2 → rozpis `[('…',2.0),('…',1.2)]`.
  - `test_wczesniejsza_niezatwierdzona_karta_zabiera_pule`: pula 5 kg, karta 26.11 potrzebuje 4 kg (szkic), karta 27.11 potrzebuje 3 kg → karta 27.11: `brak == 2.0`, `blokuja == ['PK/1/11/26']`.
  - `test_przed_startem_ewidencji_tryb_reczny`: `karty_pk_start = 2026-12-01`, karta z 27.11 → każdy wiersz `tryb == 'reczny'`, `rozpis == []`.
  - `test_stan_otwarcia_zastepuje_przyjeta_ilosc`: `production_card_opening.remaining = 300` dla dostawy opakowań 1000 szt → `zostalo == 300`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** `dostawy.py`; w `zbuduj_karte` dla szkicu wywołać `podpowiedz_rozpis`, a zapisane rozpisy (`status='podpowiedz'` z wyborem człowieka) brać z bazy zamiast FIFO.
- [ ] **Step 4: Run** → PASS (razem z testami Task 3).
- [ ] **Step 5: Commit** `feat(karta-pk): pule dostaw DF i podpowiedzi FIFO`.

### Task 5: Szkic, zatwierdzenie, poprawka

**Files:**
- Create: `kebab_fixed/backend/app/services/karta_pk/zatwierdzanie.py`
- Create: `kebab_fixed/backend/app/models/karta_pk.py` (Pydantic)
- Test: `kebab_fixed/backend/tests/test_karta_pk_zatwierdzanie_db.py`

**Interfaces:**
- Consumes: Task 3 `zbuduj_karte`; Task 4 `pule`, `podpowiedz_rozpis`.
- Produces (modele):
  - `RozpisDto(lot_kind: Literal['ingredient_stock','reception_packaging','reczna'], lot_ref: str | None, df_no: str, qty: float)`
  - `WierszDto(kind: Literal['przyprawa','opakowanie'], item_ref: str, name: str, unit: str, qty: float, source: Literal['receptura','sztuki','reczne'], rozpis: list[RozpisDto])`
  - `SzkicDto(pola: dict, meat_split: dict[str, dict[str, float]], wiersze: list[WierszDto])`
  - `PoprawkaDto(reason: str = Field(min_length=3))`
- Produces (funkcje):
  - `ostrzezenia_karty(karta: dict) -> list[str]` — wszystkie rozbieżności (nieznany wsad, podział mięsa ≠ kg grupy ±0,1 „podział partii 723/728 nie sumuje się do 1 871,0 kg”, suma rozpisu ≠ qty ±0,001, rozpis > `zostalo` „dostawa DF/3/11 ma już tylko 1,2 kg”).
  - `zapisz_szkic(card_id: str, dto: SzkicDto, kto: str) -> dict` — 409 dla karty zatwierdzonej; zapisuje `meat_split` bez walidacji sumy (rozbieżność wychodzi w ostrzeżeniach); zastępuje `production_card_items` i rozpisy (`status='podpowiedz'`, `chosen_by = kto` gdy różny od FIFO); zwraca `zbuduj_karte`.
  - `zatwierdz(card_id: str, kto: str, uwagi: str | None = None) -> dict` — jedna transakcja: `SELECT … FOR UPDATE` na `production_cards`; blokada doradcza `pg_advisory_xact_lock(hashtext(lot_kind||lot_ref))` dla każdej dostawy w rozpisie (posortowane); wiersz wymagający dostawy z pustym rozpisem → 409 `{'blokady': [...]}`; `ostrzezenia_karty` niepuste i `uwagi` puste/krótsze niż 3 znaki → 409 `{'ostrzezenia': [...], 'wymaga_uwag': True}`; zapis (`confirm_note = uwagi`): rozpisy → `zatwierdzona`, `status='zatwierdzona'`, `revision += 1`, `confirmed_at/by`, `snapshot` = pełna karta, wiersz w `production_card_revisions` (`action='zatwierdzenie'`).
  - `popraw(card_id: str, dto: PoprawkaDto, kto: str) -> dict` — tylko z `zatwierdzona`; rozpisy wracają do `podpowiedz` (zachowane), `status='szkic'`, `snapshot` zostaje do porównania, wiersz `production_card_revisions` (`action='poprawka'`, `reason`).

- [ ] **Step 1: Write the failing tests:**
  - `test_zatwierdzenie_zapisuje_rozpis_i_rewizje`: po `zatwierdz` → rozpisy `zatwierdzona`, `revision == 1`, w `production_card_revisions` 1 wiersz z `snapshot['card_no']`.
  - `test_zatwierdzenie_odrzuca_brak_dostawy`: przyprawa bez rozpisu → `HTTPException` 409, w `detail` nazwa przyprawy.
  - `test_nieznany_wsad_wymaga_wyjasnienia`: bez `uwagi` → 409, `detail['ostrzezenia']` zawiera `'partia 999 nie istnieje w przyjęciach'`; z `uwagi='literówka na hali, właściwa 799'` → zatwierdzona, `confirm_note` zapisane.
  - `test_przekroczenie_puli_ostrzega`: pula 5 kg, dwie karty po 3 kg tej dostawy; pierwsze `zatwierdz` OK, drugie bez uwag 409 z `'ma już tylko 2'`, z uwagami OK.
  - `test_woda_nie_wymaga_dostawy`: składnik `is_unlimited` bez rozpisu → zatwierdzenie OK.
  - `test_poprawka_wymaga_powodu_i_wraca_do_szkicu`: `PoprawkaDto(reason='')` → `ValidationError`; z powodem → `status == 'szkic'`, rewizja `poprawka` zapisana, rozpisy `podpowiedz`.
  - `test_szkic_zatwierdzonej_karty_409`.
  - `test_podzial_miesa_nie_sumuje_sie_ostrzega`: `meat_split` 1000 + 500 dla grupy → szkic zapisany, `ostrzezenia_karty` zawiera `'nie sumuje się'`.
  - `test_zmiany_hali_po_zatwierdzeniu`: po zatwierdzeniu dopisać `finished_goods` tej receptury i dnia → `zbuduj_karte(...)['zmiany_od_zatwierdzenia'] is True`, a `wyroby` nadal z migawki.
  - `test_przed_startem_reczny_numer_wystarcza`: karta sprzed `karty_pk_start`, rozpis `lot_kind='reczna', df_no='DF/9/10'` → zatwierdzenie OK, pula niczego nie odejmuje.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** modele i `zatwierdzanie.py` (`transaction()`, `cx_*` z `app.db`, `cuid()` z `app.utils.ids`).
- [ ] **Step 4: Run** wszystkie `tests/test_karta_pk_*` → PASS.
- [ ] **Step 5: Commit** `feat(karta-pk): szkic, zatwierdzenie z kontrolą puli, poprawka z powodem`.

### Task 6: Bilans dostaw i stan otwarcia

**Files:**
- Create: `kebab_fixed/backend/app/services/karta_pk/bilans.py`
- Test: `kebab_fixed/backend/tests/test_karta_pk_bilans_db.py`

**Interfaces:**
- Consumes: Task 4 `pule`.
- Produces:
  - `bilans_dostaw(kind: str | None = None) -> list[dict]` — `{lot_kind, lot_ref, df_no, name, unit, received_date, przyjeto, otwarcie|None, rozpisano, zostalo, przekroczenie: bool, karty: [{card_id, card_no, date, qty}]}`, sortowane: przekroczenia, potem najnowsze.
  - `stan_otwarcia() -> dict` — `{start: date|None, dostawy: [{lot_kind, lot_ref, df_no, name, unit, przyjeto, podpowiedz, remaining|None}]}`; `podpowiedz` dla przypraw = `ingredient_stock.qty_available`; dla opakowań = `packaging.kg_available` rozdzielone na dostawy DF tego opakowania od najnowszej (najnowsza dostaje do pełnej ilości, reszta na starsze, reszta 0).
  - `zapisz_stan_otwarcia(start: date, dostawy: list[dict], kto: str) -> dict` — upsert `production_card_opening`, `app_settings.karty_pk_start`; 409 jeśli istnieje zatwierdzona karta z datą ≥ nowego startu z rozpisem z ewidencji (zmiana startu po fakcie).

- [ ] **Step 1: Write the failing tests:**
  - `test_bilans_przekroczenie`: dostawa 25 kg, rozpisy zatwierdzone 20 + 7 (drugi wstawiony bezpośrednio SQL-em, symulacja poprawki) → `przekroczenie True`, `zostalo == -2.0`, `karty` 2 wpisy.
  - `test_podpowiedz_otwarcia_opakowan_od_najnowszej`: `packaging.kg_available = 1300`, dostawy DF/4/11 (1000) i DF/3/11 (1000) → podpowiedzi 1000 i 300.
  - `test_zapis_otwarcia_ustawia_start`: po zapisie `data_startu() == date(2026,12,1)` i `pule(...)[0].zostalo == remaining`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(karta-pk): bilans dostaw i stan otwarcia ewidencji`.

### Task 7: Router API

**Files:**
- Create: `kebab_fixed/backend/app/routes/production_cards.py`
- Modify: `kebab_fixed/backend/app/main.py` (import i `app.include_router` w obu miejscach, gdzie rejestrowany jest `rozrachunki`)
- Test: `kebab_fixed/backend/tests/test_karta_pk_router.py`

**Interfaces:**
- Consumes: Task 3–6.
- Produces (prefiks `/api/production-cards`; `kto` = `_subject_label(request.state.subject)` z `app/auth/audit.py`, brak → 401):
  - `GET /days?from=YYYY-MM-DD&to=YYYY-MM-DD` → `dni_z_produkcja` (domyślnie ostatnie 30 dni)
  - `GET /{date}/{recipe_id}` → `zbuduj_karte`
  - `PUT /{card_id}` body `SzkicDto` → `zapisz_szkic`
  - `POST /{card_id}/confirm` → `zatwierdz`
  - `POST /{card_id}/reopen` body `PoprawkaDto` → `popraw`
  - `GET /lots?kind=&item_ref=&date=&card_id=` → `lista_dostaw`
  - `GET /lot-balance?kind=` → `bilans_dostaw`
  - `GET /opening`, `PUT /opening` body `{start, dostawy}` → `stan_otwarcia` / `zapisz_stan_otwarcia`
  - Kolejność deklaracji: `/days`, `/lots`, `/lot-balance`, `/opening` PRZED `/{date}/{recipe_id}`.

- [ ] **Step 1: Write the failing test** `test_router_zarejestrowany`: ścieżki `/api/production-cards/days`, `/api/production-cards/{card_id}/confirm`, `/api/production-cards/opening` są w `app.routes` aplikacji z `app.main` (wzór: `tests/test_rozrachunki_router_zarejestrowany.py`).
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS + cały pakiet `tests/test_karta_pk_*`.
- [ ] **Step 5: Commit** `feat(karta-pk): API kart realizacji produkcji`.

### Task 8: Klient API i model frontu

**Files:**
- Modify: `kebab_fixed/src/lib/api.ts` (`export const productionCardsApi` + typy)
- Create: `kebab_fixed/src/protrima/modules/karty-pk/model.ts`
- Test: `kebab_fixed/src/protrima/modules/karty-pk/model.test.ts`

**Interfaces:**
- Produces:
  - Typy TS 1:1 z odpowiedzią `zbuduj_karte` (camelCase przez istniejący wzór mapowania w `api.ts`): `KartaPk`, `WyrobKarty`, `MiesoKarty`, `WierszKarty`, `RozpisKarty`, `DzienKart`, `DostawaDoWyboru`, `BilansDostawy`, `StanOtwarcia`.
  - `productionCardsApi = { days(od?, do?), card(date, recipeId), saveDraft(cardId, dto), confirm(cardId, uwagi?), reopen(cardId, reason), lots(kind, itemRef, date, cardId), lotBalance(kind?), opening(), saveOpening(dto) }`.
  - `model.ts`: `statusKarty(k: KartaPk): 'zatwierdzona' | 'brak-dostawy' | 'do-zatwierdzenia' | 'blad'`; `brakujaceWiersze(k): WierszKarty[]`; `sumaRozpisu(w): number`; `etykietaDostawy(d: DostawaDoWyboru): string` → `'DF/3/11 · Hurtownia Testowa · partia 4471 · ważna do 05.2027 · zostało 12,4 kg'`; `fmtKg(n, miejsc = 1)`.
- [ ] **Step 1: Tests**: `statusKarty` dla karty z nieznanym wsadem → `'blad'`; z wierszem bez rozpisu → `'brak-dostawy'`; komplet → `'do-zatwierdzenia'`; `etykietaDostawy` dokładny tekst jak wyżej (pola puste pomijane razem z separatorem).
- [ ] **Step 2: Run** `npx vitest run src/protrima/modules/karty-pk/model.test.ts` → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(karta-pk): klient API i model karty w PROTRIMA`.

### Task 9: Ekran modułu — lista dni i karta

**Files:**
- Create: `kebab_fixed/src/protrima/modules/karty-pk/KartyPkModule.tsx` (układ: lista dni po lewej, karta po prawej, `useNaZywo(['wyrob'], refetch, { aktywny: active })`)
- Create: `kebab_fixed/src/protrima/modules/karty-pk/KartaPk.tsx` (sekcje: Mięso, Przyprawy i dodatki, Opakowania, Wyroby, Mrożenie/ocena/strata/uwagi; przyciski Zapisz szkic, Zatwierdź kartę (Ctrl+Enter), Popraw kartę, Drukuj (Ctrl+P))
- Create: `kebab_fixed/src/protrima/modules/karty-pk/WyborDostawy.tsx` (lista rozwijana dostaw z `productionCardsApi.lots`, opcja „Wpisz numer ręcznie”, Esc zamyka)
- Create: `kebab_fixed/src/protrima/modules/karty-pk/karty-pk.css` (tylko tokeny PROTRIMA z `styles/tokens.css`)
- Modify: `kebab_fixed/src/protrima/shell/modules.tsx` (moduł `{ key: 'karty-pk', label: 'Karty produkcji (HACCP)', icon: ClipboardCheck, info: ['Karta realizacji produkcji oPRP 2.5.1 dla każdej receptury z każdego dnia', 'Przyprawy i opakowania z dostaw DF wg FIFO, zatwierdzane jednym kliknięciem', 'Wydruk A4 do segregatora HACCP'] }` w obszarze `produkcja`; `NAV_SECTIONS` Produkcja: `'karty-pk'` po `'plan-produkcji'`)
- Modify: `kebab_fixed/src/protrima/App.tsx` (`if (t.key === 'karty-pk') return <KartyPkModule active={isActive} setCtx={setTabCtx} setCmds={setCmds} />`)
- Test: `kebab_fixed/src/protrima/modules/karty-pk/KartyPk.test.tsx`, aktualizacja `src/protrima/shell/modules.test.ts`

**Interfaces:**
- Consumes: Task 8.
- Produces: `KartyPkModule(props: { active: boolean; setCtx: …; setCmds: … })` — te same typy propsów co `RecepturyModule`.

- [ ] **Step 1: Tests** (API zamockowane przez `vi.mock('@/lib/api')`, fikcyjna karta):
  - `pokazuje dni i statusy kart` — tekst `PK/41/11/26`, odznaka „Brak dostawy (1)”.
  - `zatwierdza podpowiedzi jednym kliknięciem` — klik „Zatwierdź kartę” → `saveDraft` potem `confirm` wywołane; po sukcesie odznaka „Zatwierdzona”.
  - `blokuje zatwierdzenie z brakiem dostawy` — przycisk wyłączony, przy wierszu tekst „brak dostawy – wybierz albo wpisz”, fokus na tym polu.
  - `ostrzeżenia proszą o wyjaśnienie` — karta z ostrzeżeniem: „Zatwierdź kartę” otwiera okno z listą ostrzeżeń i polem „Wyjaśnienie”; `confirm` wywołane z `uwagi`.
  - `zmiana dostawy oznacza wiersz jako ręczny` — wybór innej dostawy z listy → tekst „wybrano ręcznie”.
  - `Ctrl+Enter zatwierdza`, `Esc zamyka listę dostaw`.
  - `poprawka pyta o powód` — „Popraw kartę” otwiera `Dialog`; pusty powód → komunikat przy polu, `reopen` nie wywołane.
  - `pokazuje ostrzeżenie o zmianach hali` dla `zmianyOdZatwierdzenia: true`.
  - `dopisuje opakowanie ręcznie` — „Dodaj opakowanie” → wybór z listy `packagingApi`, ilość, wiersz z `source: 'reczne'` trafia do `saveDraft`.
  - `pokazuje wcześniejsze niezatwierdzone karty` — dla `blokuja: ['PK/40/11/26']` pasek „Najpierw zatwierdź PK/40/11/26” z linkiem otwierającym tę kartę.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** testy modułu + `modules.test.ts` → PASS; `npx tsc --noEmit -p tsconfig.json` bez nowych błędów.
- [ ] **Step 5: Commit** `feat(karta-pk): moduł Karty produkcji w PROTRIMA`.

### Task 10: Zakładki „Bilans dostaw DF” i „Stan otwarcia”

**Files:**
- Create: `kebab_fixed/src/protrima/modules/karty-pk/BilansDostaw.tsx`, `kebab_fixed/src/protrima/modules/karty-pk/StanOtwarcia.tsx`
- Modify: `kebab_fixed/src/protrima/modules/karty-pk/KartyPkModule.tsx` (przełącznik: Karty | Bilans dostaw | Stan otwarcia; gdy `start` jest pusty, nad listą kart pasek „Ewidencja dostaw nie jest uruchomiona – ustaw stan otwarcia”)
- Test: `kebab_fixed/src/protrima/modules/karty-pk/BilansDostaw.test.tsx`

**Interfaces:**
- Consumes: Task 8 `lotBalance`, `opening`, `saveOpening`.
- [ ] **Step 1: Tests:** przekroczenie wiersza na czerwono z tekstem „rozpisano 27,0 z 25,0 kg”; klik numeru PK w bilansie otwiera kartę; stan otwarcia: pola „zostało” wypełnione podpowiedzią, zapis wysyła datę startu i wartości.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(karta-pk): bilans dostaw DF i stan otwarcia ewidencji`.

### Task 11: Wydruk A4

**Files:**
- Create: `kebab_fixed/src/protrima/modules/karty-pk/WydrukKartyPk.tsx` (portal do druku jak `KartkaProdukcji` w `modules/plan-produkcji/KartaProdukcji.tsx`; nagłówek z `zaklad/firma.ts`: nazwa, adres, nr weterynaryjny; „oPRP 2.5.1 Karta realizacji produkcji”; sekcje jak na ekranie; stopka: wypełnił, zatwierdził, data i godzina, rewizja, „wydrukowano z PROTRIMA”)
- Modify: `kebab_fixed/src/lib/print.ts` / typ `RodzajDruku` (nowy rodzaj `'karta-pk'`)
- Modify: `kebab_fixed/src/protrima/styles/print.css` (`@page { size: A4 portrait; margin: 12mm }` dla karty, `break-inside: avoid` na sekcjach, powtarzany nagłówek przy 2. stronie)
- Modify: `KartyPkModule.tsx` (akcja „Drukuj wszystkie karty dnia”)
- Test: `kebab_fixed/src/protrima/modules/karty-pk/WydrukKartyPk.test.tsx`

**Interfaces:**
- Consumes: Task 8 `KartaPk`. Produces: `WydrukKartyPk({ karty: KartaPk[], firma })`.
- [ ] **Step 1: Tests:** wydruk zawiera numer PK, „oPRP 2.5.1”, wyjaśnienie rozbieżności (`confirmNote`) gdy jest, każdą partię przyjęcia i każdy numer DF, TPS w formacie `dd.mm.rrrr`; szkic ma znak wodny „SZKIC – niezatwierdzona”; `drukuj` wywołany z `rodzaj: 'karta-pk'`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(karta-pk): wydruk A4 karty realizacji produkcji`.

### Task 12: Sprawdzenie na kopii produkcji, zrzuty, wersja

**Files:**
- Modify: `kebab_fixed/src-tauri/tauri.protrima.conf.json` (`"version": "0.22.0"`) i miejsce, gdzie PROTRIMA pokazuje numer wersji (szukać `0.21.0` w `src/protrima`)
- Create: `kebab_fixed/e2e/karty-pk.spec.ts` (Playwright: lista dni → karta → zmiana dostawy → zatwierdzenie → wydruk; zrzuty jasny/ciemny)

- [ ] **Step 1:** Lokalny stos na kopii produkcji: backend z `DATABASE_URL` → `kebab_prodcopy_kartapk` (port 8632), vite z `VITE_API_URL` (port 5632), logowanie kontem biura kopii.
- [ ] **Step 2:** Otworzyć karty z 27.11 (BEYAZ AFIYET, VATAN), 20.11 (KIRMIZI z `723/728`), 23.11 (3 receptury). Porównać: partie i kg wyrobów z `finished_goods`, partie przyjęć z `receptions`, TPS z HDI tych dni (`hdi_documents.items`). Wynik (zgodne / rozbieżności) zapisać w `docs/superpowers/specs/2026-11-29-karta-realizacji-produkcji-weryfikacja.md`.
- [ ] **Step 3:** Ustawić stan otwarcia na kopii (start 2026-11-20), zatwierdzić 3 karty, sprawdzić bilans dostaw METAL 65CM (DF/3/11, DF/4/11).
- [ ] **Step 4:** `npx playwright test e2e/karty-pk.spec.ts` → PASS; zrzuty: lista dni, karta z brakiem dostawy, lista dostaw otwarta, karta zatwierdzona, bilans, wydruk (podgląd PDF) — jasny i ciemny motyw.
- [ ] **Step 5:** Pełne testy: `pytest tests/test_karta_pk_* tests/test_production_report* -q`, `npx vitest run src/protrima`, `npx tsc --noEmit -p tsconfig.json` → bez nowych błędów.
- [ ] **Step 6:** Zrzuty do akceptacji właściciela (artefakt), BEZ wydania. Wydanie (backup, deploy przez SSH na Falkenstein 91.98.105.107, build PROTRIMA 0.22.0) dopiero po akceptacji zrzutów — osobna decyzja właściciela.
- [ ] **Step 7: Commit** `chore(karta-pk): PROTRIMA 0.22.0, test e2e i weryfikacja na kopii produkcji`.
