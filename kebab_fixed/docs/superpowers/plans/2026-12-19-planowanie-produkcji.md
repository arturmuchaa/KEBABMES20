# Planowanie produkcji i masowania — plan wykonania

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Moduł „Planowanie” w PROTRIMA: kalendarz działów, wyliczenie wstecz od wyjazdu, szkice planów masowania i produkcji, PILNE + przeniesienie reszty, bilans mięsa, wskaźniki wykonania i zagrożenia.

**Architecture:** Czysta logika w `backend/app/services/planowanie/` (kalendarz, terminy, przydział — bez bazy, testowane jednostkowo), cienka warstwa danych `planowanie_service.py` czytająca istniejące źródła (zamówienia, pokrycie z `mixing_plan_service`/`material_requirements_service`, mięso), trasy `/api/planowanie/*`. Szkice = `mixing_orders.status='draft'` (nowy status — hala i bilanse go nie widzą, bo filtrują `planned/confirmed/in_progress`) oraz `production_plans.status='draft'` (już istnieje). Front: nowy moduł `src/protrima/modules/planowanie/`.

**Tech Stack:** FastAPI + psycopg2 (raw SQL), migracje w `backend/app/migrations.py`; React + TS, vitest; pytest.

**Spec:** `kebab_fixed/docs/superpowers/specs/2026-12-19-planowanie-produkcji-design.md`

## Global Constraints

- Łańcuch: masowanie D → produkcja D+1 → wyjazd najwcześniej D+2; `delivery_date` = dzień wyjazdu.
- Wyjazd musi mieć dzień pracy magazynu w przedziale (dzień produkcji, wyjazd]; niedziela → pakowanie sob → produkcja ≤ pt → masowanie ≤ czw.
- Domyślny tydzień: masownia pon–pt + niedz.; produkcja pon–sob; magazyn pon–sob; wyjazdy codziennie; święta ustawowe PL wolne (masownia, produkcja, magazyn).
- Cel masowania **8000 kg** mięsa/dzień, twarde maks. **9000 kg** (`app_settings`: `planowanie.cel_kg`, `planowanie.max_kg`).
- Skrót NIGDY nie planowany automatycznie — tylko ostrzeżenie „tylko skrótem”.
- Grupa kolejności receptury: BEYAZ* → 1, KIRMIZI*/RED* → 2, reszta → 3; kolejność linii: PILNE, grupa, kg malejąco.
- Szkic nie może być widoczny na hali, w etykietach, w pokryciu zamówień ani w zapotrzebowaniu masowania.
- Mięso: przyszłe dostawy ćwiartki NIE liczone; twarde ostrzeżenie tylko dla najbliższego dnia masowania.
- Repo publiczne: w testach fikcyjni klienci/NIP-y. Testy DB tylko na osobnej bazie `kebab_mes_test_planowanie`, nigdy dwa naraz (mało RAM).
- Teksty UI po polsku, profesjonalnie ([[protrima-ux-dopracowane]]); zrzuty do akceptacji przed wydaniem.

## Review Focus

1. Zamówienie z wyjazdem dziś/w przeszłości → „nie zdąży”, nie wyjątek ani przydział do dnia w przeszłości (test w Task 2/4).
2. Dzień bez żadnej pracy masowni przez wiele dni (np. 24–27.12) → szukanie dnia cofa się po kalendarzu, nie zapętla się (limit 30 dni wstecz; test w Task 2).
3. Receptura bez składu/uzysku → pozycja z ostrzeżeniem „brak receptury”, reszta planu dalej liczona (test w Task 5).
4. Podwójne „Utwórz szkic” na ten sam dzień → drugi raz zastępuje stary szkic tego dnia, nie dubluje (test w Task 6).
5. Zatwierdzenie szkicu masowania → status `planned` i od razu liczy się jako pokrycie; szkic przed zatwierdzeniem nie (test w Task 6).

---

### Task 1: Kalendarz działów + ustawienia + grupa receptury

**Files:**
- Create: `backend/app/services/planowanie/__init__.py`, `backend/app/services/planowanie/kalendarz.py`
- Modify: `backend/app/migrations.py` (tabela `kalendarz_dzialow(dzien date, dzial text, pracuje bool, produkcja_kg numeric null, PRIMARY KEY(dzien,dzial))`, kolumna `recipes.grupa_kolejnosci int`, `mixing_orders` dopuszcza status `draft` jeśli jest CHECK, `production_plan_lines.priorytet bool default false`, `production_plan_lines.przeniesiono_z date null`)
- Test: `backend/tests/test_planowanie_kalendarz.py`

**Interfaces:**
- Produces: `DZIALY = ('masownia','produkcja','magazyn','wyjazdy')`; `domyslnie_pracuje(dzien: date, dzial: str) -> bool`; `swieta_pl(rok: int) -> set[date]` (stałe + Wielkanoc, Pon. Wielkanocny, Boże Ciało); `class Kalendarz(nadpisania: dict[tuple[date,str], bool], produkcja_kg: dict[date, float])` z `pracuje(dzien, dzial) -> bool` i `limit_produkcji(dzien) -> float | None`; `domyslna_grupa(nazwa: str) -> int`.

- [ ] Test: `domyslnie_pracuje(date(2026,12,19),'masownia') is False` (sobota), `…(2026,12,20,'masownia') is True` (niedziela), `…(2026,12,20,'produkcja') is False`, `…(2026,12,25,'produkcja') is False` (święto), `…(2026,12,25,'wyjazdy') is True`; `Kalendarz({(date(2026,12,19),'masownia'): True}, {}).pracuje(date(2026,12,19),'masownia') is True`; `swieta_pl(2027)` zawiera `date(2027,3,29)` (Pon. Wielkanocny) i `date(2027,5,27)` (Boże Ciało); `domyslna_grupa('BEYAZ HALAL')==1`, `('RED SARAY')==2`, `('KIRMIZI')==2`, `('VATAN')==3`.
- [ ] Uruchom `cd backend && python3 -m pytest tests/test_planowanie_kalendarz.py -q` → FAIL (brak modułu).
- [ ] Zaimplementuj; migracja ustawia `grupa_kolejnosci` dla istniejących receptur wg `domyslna_grupa` (tylko gdzie NULL).
- [ ] Test → PASS. Commit `feat(planowanie): kalendarz działów, grupa kolejności receptury`.

### Task 2: Terminy wstecz od wyjazdu

**Files:** Create `backend/app/services/planowanie/terminy.py`; Test `backend/tests/test_planowanie_terminy.py`

**Interfaces:**
- Consumes: `Kalendarz` (Task 1).
- Produces: `@dataclass Termin(produkcja: date|None, masowanie: date|None, skrot: bool, powod: str|None)`; `termin(wyjazd: date, kal: Kalendarz, dzis: date) -> Termin` — najpóźniejszy dzień produkcji P < wyjazd z dniem magazynu w (P, wyjazd] i P ≥ dzis; najpóźniejsze masowanie M < P (dzień masowni), M ≥ dzis. Gdy brak M ≥ dzis ale P istnieje i P==dzis albo jest dzień masowni == P → `skrot=True`, `masowanie=None`, `powod='tylko skrótem'`. Brak P → `powod='nie zdąży'`. Szukanie najwyżej 30 dni wstecz.

- [ ] Testy (dzis = pon 14.12.2026, kalendarz domyślny): wyjazd śr 16.12 → produkcja wt 15.12, masowanie pon 14.12; wyjazd niedz 20.12 → produkcja pt 18.12, masowanie czw 17.12; wyjazd pon 21.12 → produkcja sob 19.12, masowanie pt 18.12; wyjazd wt 15.12 → produkcja pon 14.12, masowanie None, skrot True; wyjazd pon 14.12 → powod 'nie zdąży'; wyjazd 28.12 przy domyślnym kalendarzu → produkcja sob 26.12? NIE (26.12 święto) → produkcja czw 24.12, masowanie śr 23.12; kalendarz z masownią wyłączoną 1–31.12 → masowanie None bez zapętlenia.
- [ ] FAIL → implementacja → PASS. Commit `feat(planowanie): terminy wstecz od wyjazdu`.

### Task 3: Przydział masowania do dni (czysta logika)

**Files:** Create `backend/app/services/planowanie/przydzial.py`; Test `backend/tests/test_planowanie_przydzial.py`

**Interfaces:**
- Consumes: `Termin`, `Kalendarz`.
- Produces: `@dataclass Potrzeba(order_id, order_no, klient, recipe_id, recipe_name, grupa: int, wyjazd: date, kg_wyrobu: float, kg_miesa: float, termin: Termin)`; `@dataclass Przydzial(dzien_masowania: date, dzien_produkcji: date, potrzeba: Potrzeba, kg_miesa: float, kg_wyrobu: float, ponad_cel: bool)`; `przydziel(potrzeby: list[Potrzeba], kal: Kalendarz, dzis: date, cel: float, maks: float, juz_zajete: dict[date, float]) -> tuple[list[Przydzial], list[dict]]` (drugi element = ostrzeżenia `{typ, order_no, recipe_name, kg, tekst}`).
- Algorytm: sortuj po (wyjazd, order_no); dla każdej potrzeby zaczynaj od `termin.masowanie` i cofaj się po dniach masowni (≥ dzis); dokładaj do celu, resztę na wcześniejszy dzień (dzielenie dozwolone); dzień produkcji przydziału = następny dzień produkcji po masowaniu; gdy cofanie wyczerpane → drugi przebieg do `maks` od najpóźniejszego dnia (`ponad_cel=True`); dalej brak → ostrzeżenie `nie zdąży`. `termin.skrot` → ostrzeżenie `tylko skrótem`, bez przydziału.

- [ ] Testy: dwie potrzeby 5000 + 5000 kg mięsa z tym samym terminem masowania śr → śr 8000 (wcześniejsza wg wyjazdu cała 5000 + 3000 drugiej), wt 2000; `juz_zajete={śr: 7000}` + potrzeba 2000 → śr 1000, wt 1000; gdy tylko jeden dzień możliwy (dzis = dzień masowania) i potrzeba 8500 → 8000 + 500 ponad cel (`ponad_cel=True`) w tym dniu; potrzeba 9500 w jedynym dniu → 9000 przydzielone + ostrzeżenie `nie zdąży` na 500; skrót → ostrzeżenie `tylko skrótem`.
- [ ] FAIL → implementacja → PASS. Commit `feat(planowanie): przydział masowania do dni z celem i maksimum`.

### Task 4: Dane wejściowe i widok (serwis + trasy)

**Files:** Create `backend/app/services/planowanie_service.py`, `backend/app/routes/planowanie.py` (zarejestrować w `app/main.py` jak inne trasy, uprawnienia biura jak `mixing`); Test `backend/tests/test_planowanie_db.py`

**Interfaces:**
- Consumes: Task 1–3; `orders_service.list_orders`, `material_requirements_service.{seasoned_free_by_recipe, active_plan_output_by_recipe, kg_meat_from_output, recipe_ingredients}`, `mixing_plan_service._masowania_otwarte_per_receptura`.
- Produces: `wczytaj_kalendarz(od: date, do: date) -> Kalendarz`; `zapisz_dzien(dzien: date, dzial: str, pracuje: bool|None, produkcja_kg: float|None)` (None = przywróć domyślne); `potrzeby(dzis: date) -> tuple[list[Potrzeba], list[dict]]` — pokrycie (wolny półprodukt + aktywne plany + otwarte masowania, per receptura) odejmowane od najbliższych wyjazdów; `widok(od: date, dni: int) -> dict` z kluczami `dni: [{data, pracuje:{dzial:bool}, wyjazdy:[{order_no,klient,kg}], produkcja_kg, masowanie_kg, masowanie_szkic_kg, cel, maks, limit_produkcji, mieso: {...}|None}]`, `przydzialy`, `ostrzezenia`, `ustawienia:{cel,maks}`.
- Trasy: `GET /api/planowanie?od=YYYY-MM-DD&dni=5`, `GET /api/planowanie/kalendarz?miesiac=YYYY-MM`, `PUT /api/planowanie/kalendarz` body `{dzien, dzial, pracuje, produkcjaKg}`, `PUT /api/planowanie/ustawienia` `{celKg, maxKg}` (walidacja 0 < cel ≤ maks ≤ 20000).

- [ ] Test DB (baza `kebab_mes_test_planowanie`): zamówienie fikcyjnego klienta „TEST KLIENT A” 100 × 20 kg receptury testowej z wyjazdem za 3 dni robocze → `widok` ma przydział masowania na właściwy dzień z kg mięsa wg receptury; po dodaniu wolnego półproduktu 2000 kg tej receptury potrzeba maleje o 2000 kg wyrobu; zamówienie z `delivery_date` wczoraj → ostrzeżenie `nie zdąży`; `zapisz_dzien` sobota masownia True → przydział może trafić na sobotę.
- [ ] `TEST_DATABASE_URL=postgresql://postgres:p@localhost:55437/kebab_mes_test_planowanie python3 -m pytest tests/test_planowanie_db.py -q` → FAIL → implementacja → PASS. Commit.

### Task 5: Bilans mięsa

**Files:** Create `backend/app/services/planowanie/mieso.py`; Modify `planowanie_service.widok`; Test `backend/tests/test_planowanie_mieso.py` (czysta) + przypadek w `test_planowanie_db.py`

**Interfaces:**
- Produces: `bilans_miesa(dni_masowania: list[date], potrzeby_wg_dnia: dict[date, dict[str, float]], stan: dict[str, float], cwiartka_kg: dict[str, float], uzysk_pct: float) -> dict[date, dict]` → per dzień `{rodzaj: {potrzeba, dostepne_narastajaco, brak}, twarde: bool}` (`twarde` tylko dla pierwszego dnia). Potrzeba per rodzaj z `material_requirements_service.requirements_for_line` (obsługuje mix 70/30). Stan = `_stock_by_type()`; ćwiartka = surowiec na magazynie nierozebrany (wykonawca: z `raw_batches`, pozostałe kg wg typu); uzysk = `get_deboning_yield_pct()`.
- Receptura bez składu → w ostrzeżeniach `brak receptury`, potrzeba pominięta w bilansie.

- [ ] Testy: stan filet 3000, potrzeba pon 2500, wt 1500 → pon brak 0, wt brak 1000 i `twarde=False`; pierwszy dzień z brakiem → `twarde=True`; ćwiartka 1000 kg × 70% dolicza 700.
- [ ] FAIL → PASS. Commit.

### Task 6: Szkice — utworzenie i zatwierdzenie

**Files:** Modify `planowanie_service.py`, `routes/planowanie.py`, `services/mixing_service.py` (zatwierdzenie `draft → planned`, lista zleceń zwraca szkice z `status`), `services/production_plans_service.py` (kolejność linii przy tworzeniu z planowania); Test `test_planowanie_db.py`

**Interfaces:**
- Produces: `utworz_szkic(dzien_masowania: date) -> {mixingOrderIds, productionPlanId}` — usuwa poprzednie szkice z tego dnia masowania (`mixing_orders` status `draft`, `plan_date`) i szkic planu produkcji na dzień produkcji z `notes` znacznikiem `[planowanie]` w statusie `draft`; zakłada `mixing_orders` per receptura (suma kg mięsa, `planned_output_kg`) i `production_plans` + linie per (zamówienie, receptura, opakowanie, kg/szt) z `qty` = sztuki, `position` wg (priorytet, grupa, kg malejąco), `priorytet = wyjazd ≤ dzień produkcji + 1`. Trasy: `POST /api/planowanie/szkic {dzien}`, `POST /api/mixing/orders/{id}/zatwierdz` (draft → planned).
- Wiersze planu produkcji muszą przejść przez istniejące tworzenie linii (`production_plans_service` — ta sama ścieżka co biuro), żeby rezerwacje/partie działały jak dziś po aktywacji.

- [ ] Testy: po `utworz_szkic` masownia (`masownia_service` lista dnia) nie zawiera szkicu, `_masowania_otwarte_per_receptura` go nie liczy, `active_plan_output_by_recipe` nie liczy planu; drugi `utworz_szkic` tego dnia → ta sama liczba szkiców (zastąpione); `zatwierdz` → status `planned` i liczy się w `_masowania_otwarte_per_receptura`; linie planu: PILNE pierwsze, potem BEYAZ przed KIRMIZI.
- [ ] FAIL → PASS. Commit.

### Task 7: PILNE i przeniesienie reszty

**Files:** Modify `production_plans_service.py`, `routes/production_plans.py`, tablet API dnia (zwraca `priorytet`, `przeniesionoZ`); Test `backend/tests/test_planowanie_przeniesienie_db.py`

**Interfaces:**
- Produces: `PATCH /api/production-plans/{id}/lines/{lineId}/priorytet {priorytet: bool}`; `przenies_reszte(plan_id: str, dzien_docelowy: date|None) -> {planId, linie}` — dla linii z `qty > qty_done` tworzy linie w planie dnia docelowego (domyślnie następny dzień produkcji z kalendarza; istniejący `active`/`draft` plan tego dnia albo nowy `draft`) z `qty = qty − qty_done`, tymi samymi partiami/paletami (`seasoned_batch_*`, `plan_line_pallets`), `przeniesiono_z = plan_date`, `priorytet = wyjazd zamówienia ≤ dzień docelowy + 1`; w źródłowej linii `qty := qty_done`. `POST /api/production-plans/{id}/przenies-reszte`.
- Lista linii dla tabletu sortowana: priorytet desc, position.

- [ ] Testy: linia 25/40 → nowa linia 15 w planie jutra, źródło 25/25, partie te same; wyjazd jutro → `priorytet` True i pierwsza na liście tabletu; ponowne wywołanie nic nie dubluje (brak reszty).
- [ ] FAIL → PASS. Commit.

### Task 8: Wskaźniki wykonania i zagrożenia

**Files:** Create `backend/app/services/planowanie/wskazniki.py`; trasa `GET /api/planowanie/wskazniki`; Test `backend/tests/test_planowanie_wskazniki.py` (czysta) + DB

**Interfaces:**
- Produces: `wspolczynnik(dni: list[{data, plan_kg, wykonane_kg}]) -> float|None` (Σ min(wykonane, plan) ÷ Σ plan; dni bez planu pominięte); `ocena_tempa(plan_kg, wykonane_kg, minuty_od_startu, minuty_dnia) -> 'zdąży'|'zagrożone'`; `wskazniki(dzis) -> {dzis:{masowanie:{plan,wykonane}, produkcja:{plan,wykonane,tempo}}, okres7:{masowanie,produkcja}, okres30:{…}, dni:[{data, masowanie_pct, produkcja_pct}], zagrozenia:[{typ, waga:1..3, tekst, link}]}`. Masowanie: `mixing_orders` statusy ≠ draft/cancelled per `plan_date`, wykonane = `kg_done`; produkcja: aktywne/zakończone plany, wykonane = zeskanowane `finished_units` produced × kg/szt. Zagrożenia z listy w spec (pkt 11), sortowane wagą.

- [ ] Testy: `wspolczynnik([{plan 8000, wyk 7600}, {plan 0, wyk 0}, {plan 7000, wyk 7700}]) == (7600+7000)/15000`; `ocena_tempa(8000, 2000, 240, 480) == 'zagrożone'`; zagrożenie „wyjazd jutro bez kompletu” pojawia się dla zamówienia z wyjazdem jutro i brakiem wyrobu.
- [ ] FAIL → PASS. Commit.

### Task 9: PROTRIMA — moduł Planowanie

**Files:** Create `src/protrima/modules/planowanie/{PlanowanieModule.tsx, api.ts, KalendarzMiesiaca.tsx, Wskazniki.tsx, model.ts, Planowanie.test.tsx}`; Modify `src/protrima/App.tsx` (wpis w menu obok „Plan masowania”, klucz `planowanie`)

**Interfaces:** Consumes trasy Task 4–8.

- Widok: pasek wskaźników (dziś masowanie/produkcja %, 7/30 dni, liczba zagrożeń) → siatka 5 dni (wyjazdy, produkcja kg z limitem, masowanie kg z paskiem do 8000/9000 i zaznaczeniem „ponad cel”, bilans mięsa) → lista zagrożeń; przycisk „Utwórz szkic na <dzień>” przy każdym dniu masowania (potwierdzenie, gdy szkic już jest: „Zastąpić istniejący szkic?”); zakładka „Kalendarz działów” — miesiąc, wiersze działów, dotknięcie przełącza, pole „możliwości produkcji (kg)”; ustawienia cel/maks.
- [ ] Testy vitest: renderuje dni z API (mock fetch), dzień ponad cel ma oznaczenie, kliknięcie komórki kalendarza wysyła PUT z odwróconą wartością, „Utwórz szkic” woła POST i odświeża.
- [ ] `TZ=UTC npx vitest run --pool=forks --poolOptions.forks.singleFork src/protrima/modules/planowanie` → FAIL → PASS. Commit.

### Task 10: PROTRIMA — szkice w Planie masowania i Planie produkcji, PILNE

**Files:** Modify `src/protrima/modules/plan-masowania/*` (szkic: etykieta „Szkic”, przycisk „Zatwierdź”), `src/protrima/modules/plan-produkcji/*` (znacznik „z <dnia>”, przełącznik PILNE, „Przenieś resztę na <dzień>”, plan ze szkicu oznaczony „Szkic z planowania”).
- [ ] Testy vitest na każdy z elementów (render + wywołanie API). FAIL → PASS. Commit.

### Task 11: HMI produkcji — PILNE na górze

**Files:** Modify `src/features/production-hmi/components/PlanList.tsx`, typ `PlanLineView` (+`priorytet?: boolean`, `przeniesionoZ?: string|null`), mapowanie odpowiedzi; Test `planScreen.test.tsx`; wersja `src-tauri/tauri.produkcja.conf.json` → 1.0.14.
- Linie PILNE pierwsze, czerwony znacznik „PILNE” przy numerze, „z wczoraj”/„z <dnia>” w podtytule; numery pozycji = nowa kolejność.
- [ ] Testy: PILNE pierwsza i ma znacznik; podtytuł z „z pt 18.12”. Pełny zestaw HMI zielony. Commit.

### Task 12: Zrzuty i wersje

- [ ] Wersja PROTRIMA +0.1 (wzorem poprzednich wydań), lokalny stos (baza kopii, backend :8669, vite) z fikcyjnymi zamówieniami na 5 dni, zrzuty: widok dni, kalendarz miesiąca, wskaźniki/zagrożenia, szkic w Planie masowania/produkcji, HMI z PILNE. Wysłać właścicielowi do akceptacji. Bez wydania przed akceptacją.
