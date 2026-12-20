# Inwentaryzacja Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Moduł „Inwentaryzacja” w PROTRIMA: spis z natury na kartce → przepisanie → różnice → zatwierdzenie ustawiające stany (wariant B) → protokół.

**Architecture:** Backend `inwentaryzacja_service.py` (tworzenie spisu z bieżących stanów 7 sekcji, wpisy, zatwierdzenie w jednej transakcji z ruchami magazynowymi `source_type='inwentaryzacja'`), trasy `/api/inwentaryzacja`. Frontend moduł `src/protrima/modules/inwentaryzacja/` + wydruki na `DokumentNadzorowany`.

**Tech Stack:** FastAPI + psycopg (app.db), pytest DB; React + vitest; PROTRIMA (Tauri).

**Spec:** `docs/superpowers/specs/2026-12-20-inwentaryzacja-design.md`

## Global Constraints

- Wariant B: zatwierdzenie ustawia stan na `policzono`; różnica = `policzono − stan bieżący` w chwili zatwierdzenia.
- Każda zmiana stanu = `create_stock_movement(conn, product_type, batch_id, qty>0, 'IN'|'OUT', 'inwentaryzacja', spis_id)` PRZED UPDATE stanu.
- Zatwierdzenie: jedna transakcja; `SELECT … FOR UPDATE` na spisie; drugi raz → 409 „Spis już zatwierdzony”.
- Puste `policzono` w którymkolwiek wierszu → 400 z listą sekcja+Lp.
- Nie schodzimy poniżej `kg_reserved` (meat_stock, seasoned_meat) → 409 z nazwą partii.
- Numer spisu: `INW/<n>/<MM>/<RR>` (n = kolejny w miesiącu), np. `INW/1/12/26`.
- Arkusz nie pokazuje stanu z systemu.
- Testy: tylko fikcyjne dane (repo publiczne).

## Review Focus

- Partia, której stan zmienił się między utworzeniem spisu a zatwierdzeniem → korekta liczy się od stanu bieżącego (test w Task 3).
- Dwa kliknięcia „Zatwierdź” → jedno zatwierdzenie (test w Task 3).
- Wpis z przecinkiem „12,5” na ekranie przepisywania → 12.5 (test w Task 5).
- Spis z 5000+ wierszy (produkty uboczne zgrupowane — sekcja ma tyle wierszy, ile rodzajów) (test w Task 1).
- Odpisane sztuki wyrobu nie pojawiają się w magazynie wyrobu ani w załadunku (Task 3, krok grep + test).

---

### Task 1: Tabele i utworzenie spisu

**Files:**
- Modify: `backend/app/migrations.py` (CREATE TABLE inwentaryzacje, inwentaryzacja_wiersze)
- Create: `backend/app/services/inwentaryzacja_service.py`
- Test: `backend/tests/test_inwentaryzacja_db.py`

**Interfaces:**
- Produces: `SEKCJE = ('surowiec','mieso','przyprawione','uboczne','przyprawy','opakowania','wyrob')`;
  `utworz_spis(data_spisu: str, liczacy: str) -> dict` (zwraca `pobierz_spis`);
  `pobierz_spis(spis_id: str) -> dict` = `{id, numer, dataSpisu, liczacy, status, wiersze: [{id, sekcja, lp, refTyp, refId, nazwa, partia, data, jednostka, stanSystemu, policzono, dopisany, uwagi}]}`;
  `lista_spisow() -> list[dict]`.

Wiersze (lp numerowane w sekcji od 1, sortowanie jak na arkuszu):
- surowiec: `raw_batches` kg_available>0.001 → refTyp `raw`, partia internal_batch_no, jednostka kg.
- mieso: `meat_stock` kg_available>0.001 → `meat`, lot_no, nazwa material_name, kg; sort material_name, production_date.
- przyprawione: `seasoned_meat` status<>'closed', kg_available>0.001 → `seasoned`, batch_no, recipe_name.
- uboczne: `byproduct_lots` status='open' GROUP BY kind → refTyp `byproduct_kind`, refId = kind, stanSystemu = SUM(kg).
- przyprawy: `ingredient_stock` qty_available>0.001 → `ingredient`, batch_no, ingredient_name, jednostka z `ingredients.unit`.
- opakowania: `packaging` kg_available>0.001 → `packaging`, code, name, jednostka `unit`.
- wyrob: `stock_cartons` status='open' z packed_qty>0 → `carton`, carton_no, szt.; luzem: `finished_units` status IN ('produced','packed') AND carton_id IS NULL GROUP BY recipe_id, product_type_id, weight_kg → `units_group`, refId = `"{recipe_id}|{product_type_id}|{weight_kg}"`, szt.

- [ ] Test `test_utworz_spis_zbiera_sekcje`: wstaw po jednej pozycji w każdej sekcji (+2 partie uboczne tego samego rodzaju 3 kg i 4 kg, +partia mięsa z kg_available=0); `s = utworz_spis('2026-12-31','Jan T.')` → `s['numer']=='INW/1/12/26'`, sekcje obecne, uboczne jeden wiersz `stanSystemu==7`, brak wiersza mięsa zerowego, `policzono is None` wszędzie, lp=1 w każdej sekcji. Drugi spis → `INW/2/12/26`.
- [ ] Run: `TEST_DATABASE_URL=… python3 -m pytest tests/test_inwentaryzacja_db.py -q` → FAIL (brak modułu).
- [ ] Implementacja migracji + `utworz_spis`, `pobierz_spis`, `lista_spisow`.
- [ ] Run → PASS. Commit `feat(inwentaryzacja): tabele i utworzenie spisu`.

### Task 2: Wpisy i różnice

**Files:** Modify `inwentaryzacja_service.py`; Test `test_inwentaryzacja_db.py`

**Interfaces:**
- Produces: `wpisz(spis_id, wiersz_id, policzono: float|None, uwagi: str|None=None) -> dict(wiersz)`;
  `dopisz(spis_id, sekcja, nazwa, ilosc: float, jednostka, ref: dict) -> dict(wiersz)` — `ref` = `{materialTypeId}` (mieso/surowiec), `{recipeId}` (przyprawione), `{kind}` (uboczne), `{ingredientId}` (przyprawy), `{packagingName, type}` (opakowania), `{}` (wyrob — tylko protokół); lp = max+1 w sekcji, dopisany=True, stanSystemu=0;
  `reszta_zero(spis_id, sekcja) -> int` (ile wierszy ustawiono na 0);
  `roznice(spis_id) -> dict` = `{sekcje: [{sekcja, pozycji, wpisanych, plus, minus, roznicaSuma}], puste: [{sekcja, lp}]}` liczone od **stanu bieżącego** tabel źródłowych.
- Wszystkie trzy edycje → 409 gdy status='zatwierdzony'; policzono < 0 → 400.

- [ ] Testy: `test_wpis_i_roznice` (wpisz 90 przy stanie 100 → minus 1, roznicaSuma −10), `test_reszta_zero_tylko_puste`, `test_dopisz_numeruje_dalej`, `test_edycja_po_zatwierdzeniu_409` (ustaw status ręcznie), `test_ujemne_400`.
- [ ] FAIL → implementacja → PASS. Commit.

### Task 3: Zatwierdzenie

**Files:** Modify `inwentaryzacja_service.py`; Test `test_inwentaryzacja_zatwierdz_db.py`

**Interfaces:**
- Produces: `zatwierdz(spis_id: str, kto: str) -> dict` = `{numer, korekt: int, nowychPartii: int, odpisanychSztuk: int}`.

Reguły per refTyp (w jednej transakcji, ruch przed UPDATE, product_type jak w kodzie: raw→'raw', meat→'meat', seasoned→'seasoned', byproduct→'byproduct', ingredient→'ingredient', packaging→'packaging', units→'finished'):
- raw/meat/ingredient/packaging/seasoned: `nowy = policzono`; |różnica|<0.001 → nic. seasoned z policzono=0 → status='closed', reconciled_at, reconcile_reason=`Inwentaryzacja {numer}`. meat/seasoned: nowy < kg_reserved → 409 `"{partia}: {rez} kg zarezerwowane pod plan — najpierw zwolnij plan"`.
- byproduct_kind: wszystkie open partie rodzaju → status='inventoried' (nowy status, kg zostaje do historii, ruch OUT na kg); policzono>0 → nowa partia `byproduct_lots` (kind, kg=policzono, status='open', raw_batch_no=`INW/…`), ruch IN.
- carton: policzono < packed_qty → odpisz `packed_qty − policzono` sztuk z kartonu (ORDER BY produced_at DESC) status='odpisany'; packed_qty -= n; policzono > → tylko protokół.
- units_group: analogicznie na sztukach luzem grupy.
- dopisane: raw → nowa `raw_batches` (internal_batch_no=`{numer}/{lp}`, kg_received=kg_available=policzono, material_type_id z ref, received_date=data_spisu); meat → nowa `meat_stock` (lot_no=`{numer}/{lp}`, kg_initial=kg_available=policzono, material_type_id/ name); seasoned → nowa `seasoned_meat` (batch_no, recipe_id, kg_produced=kg_available, production_day=data_spisu); ingredient → nowa `ingredient_stock`; packaging → nowa `packaging`; uboczne → jak wyżej; wyrob → nic.
- Na końcu: status='zatwierdzony', zatwierdzono=now, zatwierdzil=kto.

- [ ] `grep -rn "finished_units" backend/app/services | grep -n "status"` — każde zapytanie listujące wyrób na stanie musi filtrować dodatnio (IN produced/packed…); te z `NOT IN`/`<> 'shipped'` dopisać 'odpisany'. Ledger ruchów/raport ubocznych: status 'inventoried' traktować jak zamknięty.
- [ ] Testy: `test_zatwierdz_ustawia_stany` (mięso 100→90, przyprawy 5→7, przyprawione 50→0 zamknięte, ruchy OUT 10 / IN 2 / OUT 50 z source 'inwentaryzacja'); `test_od_stanu_biezacego` (po utworzeniu spisu zdejmij 20 kg, wpisz 90, stan końcowy 90, ruch OUT 10 nie 30… tzn. różnica od 80 → IN 10); `test_dwa_razy_409`; `test_puste_400`; `test_rezerwacja_409`; `test_uboczne_grupa` (3 partie → inventoried, jedna nowa 6 kg); `test_karton_odpisuje_najnowsze` (5 szt, spis 3 → 2 najnowsze 'odpisany', packed_qty 3); `test_dopisane_tworza_partie` (meat INW/1/12/26/4, kg 25).
- [ ] FAIL → implementacja → PASS; potem `pytest -k "inwentaryzacja or seasoned or byproduct or finished or magazyn or carton"` zielone. Commit.

### Task 4: Trasy i klient API

**Files:** Create `backend/app/routes/inwentaryzacja.py`; Modify `backend/app/main.py` (lista routerów); Modify `src/lib/api.ts` (typy + `inwentaryzacjaApi`); Test `backend/tests/test_inwentaryzacja_routes.py`

**Interfaces:**
- Trasy (prefix `/api/inwentaryzacja`): `GET ""` lista; `POST ""` `{dataSpisu, liczacy}`; `GET /{id}`; `PUT /{id}/wiersze/{wid}` `{policzono, uwagi}`; `POST /{id}/wiersze` `{sekcja, nazwa, ilosc, jednostka, ref}`; `POST /{id}/sekcje/{sekcja}/zero`; `GET /{id}/roznice`; `POST /{id}/zatwierdz` (kto = zalogowany użytkownik jak w innych trasach biura).
- `inwentaryzacjaApi`: `lista()`, `utworz(dataSpisu, liczacy)`, `pobierz(id)`, `wpisz(id, wid, policzono, uwagi?)`, `dopisz(id, body)`, `zero(id, sekcja)`, `roznice(id)`, `zatwierdz(id)`; typy `Spis`, `SpisWiersz`, `SpisRoznice`, `Sekcja`.
- [ ] Test `test_trasy_zarejestrowane` przez `tests.trasy_helpers.sciezki_api`. FAIL → impl → PASS. Commit.

### Task 5: Moduł PROTRIMA — lista, przepisywanie, różnice, zatwierdzenie

**Files:** Create `src/protrima/modules/inwentaryzacja/InwentaryzacjaModule.tsx`, `model.ts`, `Inwentaryzacja.test.tsx`; Modify `src/protrima/shell/modules.tsx` (def `inwentaryzacja`, ikona ClipboardList, grupa Magazyn, W_PROTRIMA), `src/protrima/App.tsx` (renderTab), `src/protrima/styles/modules.css` (`.inw-*`).

Zachowanie: lista spisów + „Nowy spis” (dialog: data, kto liczy). Widok spisu: zakładki sekcji z licznikiem „wpisane/razem”; tabela Lp | Partia | Nazwa | Data | Jedn. | Policzono (input) | System | Różnica | Uwagi; Enter → następny input; zapis na blur (`parseLiczba` w model.ts: „12,5”→12.5, „”→null, spacje usuwane); przyciski „Dopisz pozycję…”, „Reszta sekcji = 0” (potwierdzenie), filtr „Tylko różnice”; pasek podsumowania z `roznice`; „Zatwierdź spis…” (dialog z podsumowaniem; przy pustych lista sekcja/Lp i przycisk nieaktywny). Po zatwierdzeniu tylko odczyt.

- [ ] Testy: `parseLiczba` ('12,5'→12.5, ' 1 250 '→1250, ''→null, 'abc'→NaN odrzucone); przepisanie wiersza wywołuje `wpisz(id, wid, 12.5)` i Enter przenosi focus; zatwierdzenie zablokowane przy pustych; po zatwierdzeniu inputy disabled; moduł w `modules.test.ts` (key `inwentaryzacja` w W_PROTRIMA).
- [ ] FAIL → impl → PASS; tsc czysty (poza znanym import.meta.env). Commit.

### Task 6: Wydruki — arkusze i protokół

**Files:** Create `src/protrima/modules/inwentaryzacja/WydrukInwentaryzacji.tsx`; Test w `Inwentaryzacja.test.tsx`.

- Arkusz (per sekcja, A4, `DokumentNadzorowany` tytuł „Arkusz spisu z natury”, symbol `INW`): Lp | Partia | Nazwa | Data | Jedn. | Policzono (puste) | Uwagi; 10 pustych wierszy; `Podpisy` liczący/kontrolujący. **Bez kolumny stanu systemu.**
- Protokół („Protokół inwentaryzacji {numer}”): pola numer/data/liczący/zatwierdził; per sekcja tabela tylko wierszy z różnicą (System | Spis | Różnica) + suma; podpisy komisji.
- Komendy modułu: „Drukuj arkusze” (wszystkie sekcje albo bieżąca), „Drukuj protokół” (tylko zatwierdzony) przez `drukuj` z `@/lib/print`.
- [ ] Testy: arkusz nie zawiera wartości `stanSystemu` (np. 100) ani nagłówka „System”; protokół pokazuje „−10” dla wiersza 100→90 i pomija wiersze bez różnicy. FAIL → impl → PASS. Commit.

### Task 7: Weryfikacja i wydanie

- [ ] Backend: `pytest` dla plików inwentaryzacji + `-k "seasoned or byproduct or finished or magazyn or carton or stock"`; vitest moduł + shell.
- [ ] Zrzuty: kopia bazy prod w lokalnej bazie testowej (tymczasowy użytkownik), lokalny backend :8671 + vite :5671, playwright: lista, nowy spis, przepisywanie, różnice, arkusz, protokół — **bez zatwierdzania na kopii poza testem**; potem usunąć kopię.
- [ ] PROTRIMA wersja → 0.24.0; zrzuty do właściciela; po akceptacji: push, CI zielone, kopia bazy, deploy, build `tauri-protrima.yml`.
