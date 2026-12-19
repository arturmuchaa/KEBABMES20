# Ważalnia i masownia — plan wdrożenia

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Jeden program „Masowanie” z trybem stanowiska (Ważalnia / Masownia / Oba); ważalnia zapisuje dostawę każdej przyprawy i zdejmuje ją z magazynu, masownia zużywa paczkę i mięso pod bramką biura, karta PK bierze dostawy z ważenia.

**Architecture:** Tryb stanowiska to ustawienie urządzenia (localStorage) czytane przez `MasowanieHmiPage` — ukrywa tor, którego stanowisko nie robi. Paczka przypraw (`mixing_spice_carts`) dostaje przy każdym składniku listę dostaw (`lots`), backend przy założeniu paczki zdejmuje `ingredient_stock` z ruchem `source_type='spice_pack'`, a `finish_mixing_session` pomija składniki, które przyszły w takiej paczce. Karta PK przed podpowiedzią FIFO szuka paczek wsadów karty.

**Tech Stack:** FastAPI + psycopg2 (PostgreSQL), React + TypeScript + Vitest, Tauri (kanał `masowanie`), ZPL.

**Spec:** `kebab_fixed/docs/superpowers/specs/2026-12-19-hmi-wazalnia-masownia-design.md`

## Global Constraints

- Tolerancja przyprawy: `min(max(0,01 × ilość, 0,010 kg), 0,050 kg)`, ale **nigdy węższa niż działka wagi** (okno węższe od działki jest nieosiągalne). Waga w ważalni ma działkę 10 g (właściciel 19.12.2026: „jest dokładniejsza 10-50g”) — `DZIALKA_WAGI_KG = 0.01`; stara waga 100 g (17.09.2026) już nie obowiązuje.
- Domyślny tryb stanowiska po aktualizacji: `oba` (dzisiejszy ekran).
- Powody zmiany dostawy (dokładne napisy): „Najstarsza zastawiona / niedostępna”, „Otwarty worek z innej dostawy”, „Inny powód”.
- Nie wolno wybrać dostawy z `expiry_date < dziś` ani z `qty_available` mniejszym niż waga z niej.
- Woda: okno ±0,5 l bez zmian (`TOL_WODA_L`).
- Repo publiczne: w testach tylko fikcyjne dane (NIP-y, nazwy).
- Testy backendu: `cd kebab_fixed/backend && TEST_DATABASE_URL=postgresql://postgres:p@localhost:55437/<db> python3 -m pytest <pliki> -q -p no:randomly`; frontend: `TZ=UTC npx vitest run <ścieżki>` z `kebab_fixed`.
- Wersja: `src-tauri/tauri.masowanie.conf.json` → 1.2.0 (nowa funkcja) w ostatnim zadaniu.

## Review Focus

1. Podwójne zdjęcie przyprawy: paczka z dostawami wsypana do wsadu, potem odbiór — `finish_mixing_session` nie może odjąć tych składników drugi raz (test w Zadaniu 3).
2. Anulowanie paczki po zdjęciu ze stanu musi oddać dokładnie te ilości na te same dostawy; anulowanie wsadu (`cancel_charge`) z paczką wraca paczkę do „prepared”, a nie oddaje stanu (test w Zadaniu 2 i 3).
3. Cofnięcie potwierdzenia (`undo_mixing_confirmation`) oddaje tylko ruchy `source_type='mixing'` — ruchy `spice_pack` zostają (test w Zadaniu 3).
4. Dwie osoby biorą ostatnie kilogramy tej samej dostawy równocześnie — `SELECT … FOR UPDATE` na `ingredient_stock` i 409 dla drugiej (test w Zadaniu 2).
5. Skan paczki innego zlecenia / innej wielkości w masowni — odrzucony z komunikatem, paczka nie wsypana (test w Zadaniu 6).

---

### Task 1: Tolerancja i tryb stanowiska (frontend, czysta logika)

**Files:**
- Modify: `kebab_fixed/src/features/masownia/machines.ts` (zastąp `TOL_SPICE_KG` funkcją, zostaw stałą jako `DZIALKA_WAGI_KG = 0.01`)
- Modify: `kebab_fixed/src/features/masownia/spiceCheck.ts` (`spiceVerdict` używa funkcji)
- Modify: `kebab_fixed/src/features/masownia/components/SpiceWeighing.tsx` (opis okna z funkcji)
- Create: `kebab_fixed/src/features/masownia/stanowisko.ts`
- Test: `kebab_fixed/src/features/masownia/spiceCheck.test.ts`, `kebab_fixed/src/features/masownia/stanowisko.test.ts`

**Interfaces:**
- Produces: `tolerancjaPrzyprawy(qtyKg: number, dzialkaKg?: number): number` (domyślnie `DZIALKA_WAGI_KG`); `spiceVerdict(target, reading)` bez zmiany sygnatury.
- Produces: `type Stanowisko = 'oba' | 'wazalnia' | 'masownia'`; `useStanowisko(): [Stanowisko, (s: Stanowisko) => void]` (localStorage `masowanie_stanowisko`, `useSyncExternalStore` jak `useMixHmiMode.ts`); `STANOWISKA_OPIS: Record<Stanowisko, string>` = `{ oba: 'Oba tory (jak dotąd)', wazalnia: 'Ważalnia przypraw', masownia: 'Masownia' }`.

- [ ] **Step 1: Testy**

```ts
it('1% w granicach 10–50 g przy wadze 1 g', () => {
  expect(tolerancjaPrzyprawy(0.5, 0.001)).toBeCloseTo(0.010)
  expect(tolerancjaPrzyprawy(3, 0.001)).toBeCloseTo(0.030)
  expect(tolerancjaPrzyprawy(9, 0.001)).toBeCloseTo(0.050)
})
it('nigdy węższa niż działka wagi', () => {
  expect(tolerancjaPrzyprawy(0.5, 0.1)).toBeCloseTo(0.1)
  expect(tolerancjaPrzyprawy(0.5)).toBeCloseTo(0.010) // domyślna działka 10 g
})
it('werdykt z nowej tolerancji', () => {
  expect(spiceVerdict(3, 3.03)).toBe('ok'); expect(spiceVerdict(3, 3.04)).toBe('over')
  expect(spiceVerdict(0.5, 0.49)).toBe('ok'); expect(spiceVerdict(0.5, 0.48)).toBe('low')
})
// stanowisko.test.ts
it('domyślnie oba, pamięta wybór', () => { /* brak klucza → 'oba'; ustaw 'wazalnia' → odczyt 'wazalnia'; śmieci → 'oba' */ })
```

- [ ] **Step 2:** `TZ=UTC npx vitest run src/features/masownia/spiceCheck.test.ts src/features/masownia/stanowisko.test.ts` — Expected: FAIL (brak `tolerancjaPrzyprawy`, brak modułu).
- [ ] **Step 3:** Implementuj. Działka wagi jest stałą w `machines.ts` (0,01). `PROG_PUSTEJ_WAGI` w `SpiceWeighing.tsx` (0,02) musi zostać mniejszy od najmniejszej przyprawy — sprawdź i zostaw, jeśli tak.
- [ ] **Step 4:** Ten sam vitest + `src/features/masownia/spiceWeighing.test.tsx` — Expected: PASS.
- [ ] **Step 5:** Commit `feat(masownia): tolerancja przypraw 1% (10–50 g, nie mniej niż działka) i tryb stanowiska`.

### Task 2: Dostawy przypraw przy paczce (backend)

**Files:**
- Modify: `kebab_fixed/backend/app/models/masownia.py` (`SpiceLotDto`, pola w `SpiceWeighDto`)
- Modify: `kebab_fixed/backend/app/services/masownia_service.py` (`list_spice_lots`, `create_cart`, `cancel_cart`, `_cart_out`)
- Modify: `kebab_fixed/backend/app/routes/masownia.py` (`GET /dostawy-przypraw`)
- Modify: `kebab_fixed/backend/app/migrations.py` (`ALTER TABLE mixing_spice_carts ADD COLUMN IF NOT EXISTS lots_recorded BOOLEAN NOT NULL DEFAULT false`, `… ADD COLUMN IF NOT EXISTS weighed_by TEXT`)
- Test: `kebab_fixed/backend/tests/test_masownia_dostawy_db.py`

**Interfaces:**
- Produces: `SpiceLotDto { lot_id: str (alias lotId), kg: float > 0 }`; `SpiceWeighDto` + `ingredient_id: str = ""` (alias `ingredientId`), `lots: List[SpiceLotDto] = []`, `suggested_lot_id: Optional[str]` (alias `suggestedLotId`), `override_reason: Optional[str]` (alias `overrideReason`).
- Produces: `list_spice_lots(ingredient_ids: List[str]) -> Dict[str, List[Dict]]` — na składnik lista `{lotId, dfNo, receivedDate, expiryDate, qtyAvailable, supplierBatchNo, podpowiedz: bool}`, tylko `qty_available > 0` i nieprzeterminowane, od najstarszej (`COALESCE(received_date, created_at::date)`, potem `created_at`); `podpowiedz=True` dla pierwszej. `dfNo` = `ingredient_receptions.reception_no` (albo `invoice_no`, gdy brak przyjęcia). Trasa: `GET /api/masownia/dostawy-przypraw?ingredientIds=a,b`.
- Produces: paczka w odpowiedzi `_cart_out` ma `lotsRecorded: bool`, a każdy składnik w `ingredients` niesie `ingredientId`, `lots`, `suggestedLotId`, `overrideReason`.

- [ ] **Step 1: Testy (nazwy i asercje)**
  - `test_lista_dostaw_najstarsza_podpowiedziana_bez_przeterminowanych` — trzy dostawy (jedna przeterminowana, jedna pusta) → zwraca jedną dostępną z `podpowiedz=True` i najstarszą z pozostałych jako pierwszą.
  - `test_paczka_z_dostawami_zdejmuje_stan_i_zapisuje_ruch` — `create_cart` ze składnikiem `lots=[{lotId: A, kg: 1.2}]` → `ingredient_stock[A].qty_available` spada o 1.2, jest `stock_movements` (`product_type='ingredient'`, `movement_type='OUT'`, `source_type='spice_pack'`, `source_id=<cart_id>`, `batch_id=A`, `qty=1.2`), `lotsRecorded=True`.
  - `test_inna_dostawa_bez_powodu_odrzucona` — `lots` ≠ `suggestedLotId` i `overrideReason` pusty → 400 „Podaj powód wzięcia innej dostawy”.
  - `test_dostawa_przeterminowana_lub_za_mala_odrzucona` — 400, stan bez zmian.
  - `test_suma_dostaw_rowna_odwazonej` — `sum(lots.kg)` różne od `weighed` o > 0,001 → 400.
  - `test_anulowanie_paczki_oddaje_stan_na_te_same_dostawy` — `cancel_cart` → stany wracają, ruchy `spice_pack` tej paczki usunięte.
  - `test_ostatnie_kg_dostawy_dwie_paczki` — dwie paczki po całym stanie dostawy, druga → 409 „Dostawa … ma już tylko … kg”.
  - `test_paczka_bez_dostaw_jak_dotad` — stary klient bez `lots` → paczka powstaje, `lotsRecorded=False`, stan bez zmian.
- [ ] **Step 2:** Uruchom plik — Expected: FAIL (brak funkcji/pól).
- [ ] **Step 3:** Implementuj. W `create_cart` po `INSERT`: dla każdego składnika z `lots` — `SELECT … FROM ingredient_stock WHERE id=%s AND ingredient_id=%s FOR UPDATE`, walidacje z Global Constraints, `UPDATE qty_available - kg`, `create_stock_movement(conn, product_type="ingredient", batch_id=lot, qty=kg, movement_type="OUT", source_type="spice_pack", source_id=cart_id)`. `lots_recorded = True`, gdy **każdy** składnik z `qty > 0` ma `lots`; częściowe zapisy → 400 „Każda przyprawa musi mieć dostawę”. `weighed_by` z zalogowanego użytkownika (trasa przekazuje `user`). `cancel_cart` w tej samej transakcji oddaje ruchy `spice_pack` paczki i je kasuje.
- [ ] **Step 4:** Plik + `tests/test_masownia*.py` — Expected: PASS.
- [ ] **Step 5:** Commit `feat(masownia): paczka przypraw zapisuje dostawy i zdejmuje je ze stanu`.

### Task 3: Odbiór nie zdejmuje drugi raz (backend)

**Files:**
- Modify: `kebab_fixed/backend/app/models/mixing.py` (`FinishMixingSessionDto.skip_ingredient_ids: List[str] = []`, alias `skipIngredientIds`)
- Modify: `kebab_fixed/backend/app/services/mixing_service.py` (pętla odejmowania przypraw w `finish_mixing_session` pomija `ingredient_id` z listy)
- Modify: `kebab_fixed/backend/app/services/masownia_service.py` (`finish_charge` przekazuje składniki paczki z `lots_recorded`; `cancel_charge` przywraca paczkę `status='prepared', charge_id=NULL, dumped_at=NULL`)
- Test: `kebab_fixed/backend/tests/test_masownia_dostawy_db.py`

**Interfaces:**
- Consumes: `lots_recorded`, `ingredients[].ingredientId` z Zadania 2.
- Produces: `_skladniki_z_paczki(conn, cart_id) -> List[str]` (ingredient_id paczki, gdy `lots_recorded`, inaczej `[]`).

- [ ] **Step 1: Testy**
  - `test_odbior_wsadu_z_paczka_nie_zdejmuje_przypraw_drugi_raz` — paczka z dostawami → `load_charge` z `cartId` → `start_charge` → `finish_charge` → stan dostawy spadł tylko raz; brak ruchów `source_type='mixing'` dla tych składników.
  - `test_odbior_bez_paczki_zdejmuje_jak_dotad` — wsad z przyprawami przy maszynie → ruchy `mixing` FIFO jak dziś.
  - `test_anulowanie_wsadu_zwraca_paczke_na_polke` — `cancel_charge` → paczka `prepared`, stan dostawy bez zmian.
  - `test_cofniecie_potwierdzenia_nie_rusza_ruchow_paczki` — `undo_mixing_confirmation` → ruchy `spice_pack` i stan zostają.
- [ ] **Step 2:** Run — Expected: pierwszy i trzeci FAIL.
- [ ] **Step 3:** Implementuj.
- [ ] **Step 4:** `tests/test_masownia*.py tests/test_mixing*.py` — Expected: PASS.
- [ ] **Step 5:** Commit `fix(masownia): przyprawy z paczki schodzą raz, wsad anulowany oddaje paczkę`.

### Task 4: Karta PK bierze dostawy z ważalni (backend)

**Files:**
- Modify: `kebab_fixed/backend/app/services/karta_pk/dostawy.py` (`rozpis_z_wazenia`, wywołanie w `podpowiedz_rozpis` przed FIFO)
- Test: `kebab_fixed/backend/tests/test_karta_pk_z_wazenia_db.py`

**Interfaces:**
- Produces: `rozpis_z_wazenia(recipe_id: str, wsady: List[str]) -> Optional[Dict[str, List[Dict]]]` — paczki `mixing_spice_carts` z `lots_recorded` wsypane do wsadów (`mixing_charges.cart_id`, `status<>'cancelled'`) zleceń tej receptury, których `mixing_charge_pallets.lot_no` należy do `wsady`. Zwraca `item_ref → [{lot_kind:'ingredient_stock', lot_ref, df_no, supplier_batch_no, expiry_date, qty, chosen_by:'wazalnia'}]` (suma po paczkach); `None`, gdy choć jeden wsad karty nie ma takiej paczki.
- Wiersz karty z tego źródła: `tryb='wazalnia'`; ilości przeskalowane do `w["qty"]` karty proporcjonalnie (zaokr. 0,001, reszta na największą dostawę), bo paczki ważą na wsad, a karta liczy na wyroby dnia.

- [ ] **Step 1: Testy**
  - `test_karta_z_wazenia_bez_podpowiedzi` — receptura, wsad 801, paczka z dostawą DF/3/11 → wiersz przyprawy ma `tryb='wazalnia'`, `rozpis[0].df_no == 'DF/3/11'`, `chosen_by == 'wazalnia'`.
  - `test_wsad_bez_paczki_zostaje_fifo` — drugi wsad bez paczki → cała karta `tryb='fifo'`.
  - `test_skalowanie_do_ilosci_karty` — paczki 2,0 + 1,0 kg z dwóch dostaw, karta 1,5 kg → 1,0 + 0,5.
- [ ] **Step 2:** Run — FAIL.
- [ ] **Step 3:** Implementuj; `wsady` brać z `karta["mieso"]` (`m["wsad"]`).
- [ ] **Step 4:** Plik + `tests/test_karta_pk*.py` — PASS.
- [ ] **Step 5:** Commit `feat(karta-pk): dostawy przypraw z ważalni zamiast podpowiedzi`.

### Task 5: Ważalnia — wybór dostawy przy przyprawie (frontend)

**Files:**
- Create: `kebab_fixed/src/features/masownia/components/WyborDostawy.tsx`
- Modify: `kebab_fixed/src/features/masownia/components/SpiceWeighing.tsx` (przed ważeniem pozycji: dostawa; podział na dwie dostawy)
- Modify: `kebab_fixed/src/features/masownia/spiceCheck.ts` (`SpiceItem.ingredientId`, z receptury)
- Modify: `kebab_fixed/src/lib/api.ts` lub moduł API masowni (`masowniaApi.dostawyPrzypraw(ids)`; paczka wysyła `lots`, `suggestedLotId`, `overrideReason`, `ingredientId`)
- Modify: `kebab_fixed/src/pages/tablet/MasowanieHmiPage.tsx` (stan `odwazone` niesie dostawy)
- Test: `kebab_fixed/src/features/masownia/wyborDostawy.test.tsx`, `spiceWeighing.test.tsx`

**Interfaces:**
- Consumes: `GET /api/masownia/dostawy-przypraw`, pola z Zadania 2, `tolerancjaPrzyprawy` z Zadania 1.
- Produces: `WyborDostawy({ dostawy, potrzeba, onWybierz: (d: { lotId: string; powod?: string }) => void })`; `odwazone[seq] = { weighed, manual, lots: {lotId, kg}[], suggestedLotId, overrideReason? }`.

- [ ] **Step 1: Testy**
  - `podpowiada najstarszą dostawę na górze z napisem „podpowiedź”`.
  - `inna dostawa pyta o powód — trzy przyciski z Global Constraints; bez powodu nie przechodzi do ważenia`.
  - `gdy dostawa ma mniej niż potrzeba, waży resztę z następnej i zapisuje dwie dostawy` (stan 0,8 z 1,2 → `lots` = [0,8 A, 0,4 B]).
  - `paczka wysyła lots, suggestedLotId i ingredientId` (mock API, sprawdź body).
  - `brak dostaw w systemie — komunikat „Brak przyprawy X na stanie — przyjmij dostawę w biurze” i blokada pozycji`.
- [ ] **Step 2:** Run — FAIL.
- [ ] **Step 3:** Implementuj; duże kafelki jak `PackPicker` (motyw HMI), daty `dd.mm.rrrr`, stan w kg z 3 miejscami.
- [ ] **Step 4:** `TZ=UTC npx vitest run src/features/masownia` — PASS.
- [ ] **Step 5:** Commit `feat(masownia): ważalnia wybiera dostawę przyprawy, podpowiedź najstarszej`.

### Task 6: Tryby stanowiska na ekranie + paczka ze skanu (frontend)

**Files:**
- Modify: `kebab_fixed/src/pages/tablet/MasowanieHmiPage.tsx` (ukrywanie torów według `useStanowisko`; tytuł nagłówka „Ważalnia przypraw” / „Masownia”)
- Modify: `kebab_fixed/src/features/deboning/ServiceMenu.tsx` (`ServiceMenuModal` dostaje opcjonalne `extra?: React.ReactNode`; masownia wstawia przełącznik stanowiska)
- Modify: `kebab_fixed/src/features/masownia/components/PackPicker.tsx` (pole skanu: czytnik-klawiatura, Enter kończy kod)
- Modify: `kebab_fixed/src/features/masownia/mixingLabelZpl.ts` (etykieta paczki ma DataMatrix z `kodPaczki(cartNo)`)
- Create: `kebab_fixed/src/features/masownia/kodPaczki.ts`
- Test: `kebab_fixed/src/features/masownia/masowanieHmi.test.tsx`, `paczkiPrzypraw.test.tsx`, `mixingLabelZpl.test.ts`, `kodPaczki.test.ts`

**Interfaces:**
- Produces: `kodPaczki(cartNo: number): string` = `` `PRZ${cartNo}` ``; `czytajKodPaczki(s: string): number | null`.
- Tryb `wazalnia`: widać kolejkę, kafelek „Przygotuj przyprawy”, listę paczek; nie widać masownic ani załadunku. Tryb `masownia`: masownice, załadunek, odbiór; paczki tylko do wyboru (bez ważenia przy maszynie — przycisk „Waż teraz” ukryty). Tryb `oba`: bez zmian.
- Skan w masowni: kod paczki innego zlecenia → „Ta paczka jest do zlecenia …”; inna wielkość (`kgTarget` ≠ wsad ±1 kg) → „Paczka na … kg, a wsad ma … kg”; nieznany kod → „Nie znam takiej paczki”.
- Mięso: istniejąca bramka `meatGate.ts`; skan palety przez ten sam mechanizm co `ScanPanel` (produkcja) — kod palety z etykiety rozbioru; partia poza wskazaniem biura → komunikat bramki, paleta niedodana.

- [ ] **Step 1: Testy** — `tryb ważalnia nie pokazuje masownic`, `tryb masownia nie pozwala ważyć przy maszynie`, `domyślnie oba = dzisiejszy ekran` (istniejące testy przechodzą bez zmian), `skan paczki innego zlecenia odrzucony`, `skan właściwej paczki wybiera ją`, `skan palety spoza partii biura zatrzymany`, `etykieta paczki zawiera ^BX z PRZ<numer>`, `menu serwisowe przełącza stanowisko`.
- [ ] **Step 2:** Run — FAIL.
- [ ] **Step 3:** Implementuj.
- [ ] **Step 4:** `TZ=UTC npx vitest run src/features/masownia src/features/deboning` — PASS.
- [ ] **Step 5:** Commit `feat(masownia): tryb stanowiska ważalnia/masownia i paczka ze skanu`.

### Task 7: Wersja, próba na kopii i zrzuty

**Files:**
- Modify: `kebab_fixed/src-tauri/tauri.masowanie.conf.json` (wersja 1.2.0)

- [ ] **Step 1:** Pełne testy: backend `tests/test_masownia*.py tests/test_mixing*.py tests/test_karta_pk*.py`; frontend `src/features/masownia src/features/deboning src/protrima/modules/karty-pk` — Expected: PASS (znany czerwony `test_production_rates_db` poza zakresem).
- [ ] **Step 2:** Próba na kopii produkcji (świeża baza z dumpu + `run_migrations`): zlecenie → paczka w trybie ważalnia (z jedną zmianą dostawy z powodem) → wsad w trybie masownia ze skanem paczki → odbiór → karta PK dnia ma `tryb='wazalnia'`, stan dostaw spadł raz. Zapisać wynik w ledgerze.
- [ ] **Step 3:** Zrzuty obu trybów (kolejka ważalni, wybór dostawy z powodem, masownia z paczką) do akceptacji właściciela.
- [ ] **Step 4:** Commit `chore(masowanie): 1.2.0 — ważalnia i masownia`.
