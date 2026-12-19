# Część D — dostawy, reszta, na magazyn — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Niepełny załadunek zostawia resztę w szkicu następnej dostawy; biuro dzieli zamówienia na dostawy i odkłada palety na magazyn; karton z magazynu z inną tuleją dostaje wyraźne pytanie.

**Architecture:** Jedna funkcja serwera `podziel_na_dostawy_cx` (na logice `przenies_palety` + `przepnij_palete_cx`) używana przez biuro (potwierdzone zamówienie z datą) i przez `finalize_loading` (szkic bez daty). „Na magazyn” = istniejące `_park`; propozycje przy różnej tulei = nowy odczyt poczekalni + przypisanie z regułą tulei z części A. Kiosk dostaje jedno zdanie, PROTRIMA dwa okna i pasek pytania.

**Tech Stack:** FastAPI + psycopg (PostgreSQL), React/TS (PROTRIMA, kiosk magazynu), pytest z bazą, vitest.

**Spec:** `docs/superpowers/specs/2026-12-19-dostawy-reszta-design.md`

## Global Constraints
- Karton nigdy nie dostaje nowego numeru; miejsce w mroźni i ważenie idą za kartonem (`przepnij_palete_cx`).
- Szkic reszty: `status='draft'`, `delivery_date` puste, `notes` = `Reszta z {nr} (kurs {auto}, {dd.mm.rrrr})`; źródło dopisuje do `notes`: `Reszta przeszła do {nr}`.
- Brak automatycznej reszty, gdy źródło ma WZ/WM wystawione przed załadunkiem (`existing`/`wm` w `finalize_loading`) albo `qty_invoice`; komunikat: `WZ była wystawiona na całość, a pojechała część — popraw WZ i podziel zamówienie w biurze`.
- Źródło NIE przechodzi na `done` w transakcji kursu (zamyka je `zamknij_wyslane_zamowienia` po dokumentach).
- Reszta pozycji = `qty − wydane − na innych autach (loaded)`; palety do szkicu = z towarem, status nie `loaded`/`shipped`.
- Plany produkcji niedokończone (`qty_done < qty`) przepinane na pozycję szkicu; nowych planów brak.
- Kiosk: zdanie `To, co zostaje, biuro dostanie jako szkic następnej dostawy.`; magazyn 1.0.31.
- PROTRIMA 0.21.5 (wydanie razem z poprawką „dokumenty na żywo”). Repo publiczne — fikcyjne dane.

## Review Focus
1. Ponowienie zapisu kursu z kiosku (to samo `request_id`) po udanym zapisie — jedna reszta, nie dwie.
2. Zamówienie z kartonem magazynowym (`stock_cartons.linked_order_id`) niezaładowanym przy niepełnym kursie — karton zostaje na magazynie (odłączony), nie trafia do szkicu i nie blokuje kursu.
3. Pozycja usługowa (`usluga=true`) albo pozycja z ceną — szkic reszty i podział kopiują `usluga` i cenę.
4. Podział, który zabrałby wszystko (wszystkie palety i całe ilości) — odmowa „To całe zamówienie — zmień datę wyjazdu zamiast dzielić”.
5. Propozycja z magazynu, gdy pozycja zamówienia ma mniej wolnych sztuk niż karton — „Tak” rozdziela/powiększa pozycję jak w części A, nie przekracza i nie gubi sztuk.

---

### Task 1: Serwer — wspólny podział na dostawy + „Podziel na dostawy” z biura

**Files:**
- Create: `backend/app/services/dostawy_service.py`
- Modify: `backend/app/routes/biuro.py` (POST `/biuro/zamowienia/{order_id}/podziel`)
- Test: `backend/tests/test_dostawy_podzial_db.py`

**Interfaces:**
- Produces: `podziel_na_dostawy_cx(conn, src: dict, pallet_ids: list[str], sztuki: dict[str, int], *, delivery_date: str | None, status: str, notatka: str, dopuszczaj_dokumenty: bool = False) -> dict` (zwraca wiersz nowego zamówienia + `pallets: [{palletId, palletNo, cartonNo}]`); `sztuki` = id pozycji źródła → ile sztuk NIEPALETOWYCH przechodzi dodatkowo. `podziel_zamowienie(order_id, pallet_ids, sztuki, delivery_date, operator) -> {"ok", "targetOrderId", "targetOrderNo", "pallets", "units"}` (biuro: status `confirmed`, data wymagana, dokumenty w źródle → odmowa jak w `przenies_palety`).
- Route body: `{"palletIds": [...], "lines": [{"lineId", "qty"}], "deliveryDate": "YYYY-MM-DD"}`.

- [ ] **Step 1: Testy (RED)**
  - `test_podzial_paletami_trzyma_karton_mroznie_wazenie` (P2 → nowe zamówienie: ten sam `carton_no`, slot, ważenie ważne; alias starej kartki)
  - `test_podzial_sztukami_bez_palet` (pozycja 25 szt., 10 na palecie P1 zostaje, `lines=[{lineId,qty:15}]` → nowe zamówienie ma 15, źródło 10)
  - `test_podzial_kopiuje_usluge_i_cene` (Review Focus 3)
  - `test_podzial_calosci_odmowa` (Review Focus 4: 409 „To całe zamówienie — zmień datę wyjazdu zamiast dzielić”)
  - `test_podzial_wymaga_daty` (400 „Podaj datę wyjazdu następnej dostawy”)
  - `test_podzial_przepina_niedokonczony_plan` (plan line qty 25, qty_done 10 na pozycji; podział 15 szt. → plan line `client_order_line_id` = nowa pozycja, `client_order_no` = nowy numer)
- [ ] **Step 2:** pytest pliku → FAIL (brak modułu).
- [ ] **Step 3:** Implementacja: mapowanie pozycji jak w `przenies_palety` (po `_spec`, kopiuje `usluga`, `price`/cena jeśli kolumna istnieje), palety przez `przepnij_palete_cx`, przestemplowanie `przestempluj_wyrob_cx`, źródło maleje (pusta pozycja znika, chyba że trzyma plan), `_przelicz_sumy`, `pilnuj_cx`, `check_order_reservations_cx`; nowe zamówienie przez rozszerzone `_nowe_zamowienie_cx(conn, src, delivery_date, status, notes)`.
- [ ] **Step 4:** pytest pliku + `tests/test_przeniesienie_palet_db.py tests/test_karton_trzyma_numer_db.py` → PASS.
- [ ] **Step 5: Commit** `feat(dostawy): podział zamówienia na dostawy (palety i sztuki)`

### Task 2: Serwer — reszta po niepełnym załadunku

**Files:**
- Modify: `backend/app/services/loading_service.py` (`finalize_loading`, po wydaniu towaru zamówienia)
- Test: `backend/tests/test_reszta_po_zaladunku_db.py` (fixture jak `tests/test_finalize_loading_db.py::_przygotuj`, `tests/partial_loading_helpers.py`)

**Interfaces:**
- Consumes: Task 1 `podziel_na_dostawy_cx(..., status='draft', delivery_date=None, dopuszczaj_dokumenty=True)`.
- Produces: w odpowiedzi kursu każde zamówienie ma `"reszta": {"orderId", "orderNo"} | None` i `"resztaPominieta": str | None` (tekst z Global Constraints).

- [ ] **Step 1: Testy (RED)**
  - `test_niepelny_zaladunek_robi_szkic_reszty` (23 szt. w 3 paletach, załadowana 1 → szkic: 2 palety z tymi samymi kartonami + pozycje; źródło: pozycje = wydane; `notes` obu jak w Global Constraints; źródło nie `done`)
  - `test_reszta_zawiera_niewyprodukowane_sztuki` (pozycja 30, na paletach 20, załadowane 20 → szkic 10 szt., bez palet)
  - `test_po_wystawieniu_dokumentow_zrodlo_sie_zamyka` (wystawienie WZ z kursu → `zamknij_wyslane_zamowienia` zamyka źródło)
  - `test_pelny_zaladunek_bez_reszty`
  - `test_wz_wczesniej_bez_reszty_z_komunikatem` (WZ wystawiona przed załadunkiem → `reszta None`, `resztaPominieta` = tekst; brak szkicu)
  - `test_palety_na_innym_aucie_zostaja` (P3 `loaded` na aucie v2 → nie w szkicu, reszta pomniejszona)
  - `test_ponowienie_kursu_jedna_reszta` (Review Focus 1: drugie wywołanie z tym samym `request_id` → jeden szkic)
  - `test_karton_magazynowy_niezaladowany_wraca_na_magazyn` (Review Focus 2: `linked_order_id` NULL po kursie, brak w szkicu)
- [ ] **Step 2:** pytest pliku → FAIL.
- [ ] **Step 3:** Implementacja w gałęzi niepełnej (`partial` i potwierdzenie zgodne), tylko gdy `existing is None` i brak `qty_invoice`: policz resztę per pozycja (pozycje palet `shipped` + karty magazynowe wydane dopasowane po specyfikacji; minus `loaded` na innych autach), odłącz niezaładowane kartony magazynowe, wywołaj Task 1, dopisz `notes`. Wszystko w tej samej transakcji przed `_zapisz_kurs`.
- [ ] **Step 4:** pytest pliku + `tests/test_finalize_loading_db.py tests/test_vehicle_loading_sync_db.py tests/test_pusty_karton_db.py` → PASS.
- [ ] **Step 5: Commit** `feat(dostawy): reszta po niepełnym załadunku jako szkic następnej dostawy`

### Task 3: Serwer — „Na magazyn” i propozycje kartonów z inną tuleją

**Files:**
- Modify: `backend/app/services/dostawy_service.py`, `backend/app/routes/biuro.py`
- Test: `backend/tests/test_na_magazyn_db.py`

**Interfaces:**
- Produces: `odloz_na_magazyn(order_id, pallet_ids, zrodlo: 'zmniejsz'|'dorob', operator) -> {"ok", "parked": int}` (POST `/biuro/zamowienia/{id}/na-magazyn` body `{"palletIds", "zrodlo"}`); `propozycje_z_magazynu(order_id) -> [{"orphanId","cartonNo","palletNo","sourceOrderNo","items":[{recipeName,kgPerUnit,qty,packagingName}],"lineId","linePackaging"}]` (GET `/biuro/zamowienia/{id}/magazyn-propozycje`; tylko ta sama pula klienta, różnica wyłącznie w tulei, pozycja zamówienia o tej samej recepturze/rodzaju/kg); `przypisz_z_magazynu(order_id, orphan_id, line_id, operator) -> {"ok","palletNo","cartonNo"}` (POST `/biuro/zamowienia/{id}/magazyn-przypisz`).

- [ ] **Step 1: Testy (RED)**
  - `test_na_magazyn_trzyma_karton_i_mroznie` (paleta → `orphan_pallets`, slot przechodzi na `orphan_id`)
  - `test_na_magazyn_zmniejsz_i_dorob` (zmniejsz: pozycja maleje; dorob: bez zmian)
  - `test_odlozona_dolacza_do_nastepnego_zamowienia` (nowe zamówienie klienta z tą samą specyfikacją → paleta przypięta, ten sam karton)
  - `test_propozycja_tylko_przy_innej_tulei` (tuleja 60 vs 55 → propozycja; inna waga → brak)
  - `test_przypisz_zmienia_tuleje_albo_rozdziela` (Review Focus 5: pozycja 4 szt. 55CM, karton 10 szt. 60CM → pozycja rośnie/rozdziela tak, by 10 szt. 60CM było na kartonie, karton przypięty z tym samym numerem)
- [ ] **Step 2:** pytest → FAIL.
- [ ] **Step 3:** Implementacja (`_park` z `pallet_transfer_service`; przypisanie: reguła tulei z `biuro_zamowienia_service.przenies_sztuki` — `ile >= qty` zmiana tulei, inaczej rozdział; potem wstawienie palety jak w `attach_orphans_cx`).
- [ ] **Step 4:** pytest pliku + `tests/test_pallet_transfer*_db.py` → PASS.
- [ ] **Step 5: Commit** `feat(dostawy): na magazyn i przypisanie kartonu z inną tuleją`

### Task 4: Kiosk magazynu 1.0.31 — zdanie o reszcie

**Files:**
- Modify: `src/features/magazyn/EkranZaladunku.tsx`, `src/lib/api.ts` (typ wyniku kursu: `reszta`, `resztaPominieta`), `src-tauri/tauri.magazyn.conf.json` (1.0.31)
- Test: istniejący test ekranu załadunku (`src/features/magazyn/*.test.tsx` z partial) — nowe przypadki

- [ ] **Step 1: Testy (RED)**: w oknie przy `partial` widać `To, co zostaje, biuro dostanie jako szkic następnej dostawy.`; po zapisie z `reszta` alarm zawiera `Reszta: {orderNo} — szkic w biurze`; z `resztaPominieta` alarm zawiera ten tekst.
- [ ] **Step 2–4:** vitest pliku → FAIL → implementacja → PASS.
- [ ] **Step 5: Commit** `feat(magazyn): kiosk mówi, że reszta idzie do szkicu następnej dostawy`

### Task 5: PROTRIMA — Podziel na dostawy, Odłóż na magazyn, pytanie o tuleję

**Files:**
- Create: `src/protrima/modules/orders/biuro/PodzielDostawy.tsx`, `src/protrima/modules/orders/biuro/NaMagazyn.tsx`, `src/protrima/modules/orders/biuro/PropozycjeMagazynu.tsx`, test `src/protrima/modules/orders/biuro/dostawy.test.tsx`
- Modify: `src/lib/api.ts` (`biuroApi.podziel`, `naMagazyn`, `propozycjeMagazynu`, `przypiszZMagazynu`), `src/protrima/modules/orders/tabs/Pallets.tsx` (przyciski „Podziel na dostawy…”, „Odłóż na magazyn…” obok „Przenieś palety…”; pasek propozycji nad listą), `src-tauri/tauri.protrima.conf.json` (0.21.5)

**Interfaces:** Consumes Task 1/3 endpointy.

- [ ] **Step 1: Testy (RED)**
  - `podział: zaznaczone palety + sztuki + data → jedno wywołanie podziel z palletIds, lines, deliveryDate`; bez daty przycisk nieaktywny; domyślnie sztuki = nierozpisane pozycji (edytowalne)
  - `na magazyn: wybór „zmniejsz/dorob” obowiązkowy; wywołanie naMagazyn`
  - `pytanie o tuleję: pasek „Na magazynie czeka karton 001174: tuleja METAL 60CM, w zamówieniu METAL 55CM — przypisać?”; „Tak, przypisz” woła przypiszZMagazynu; „Nie” chowa pasek do odświeżenia`
  - `odmowa serwera pokazana jego słowami`
- [ ] **Step 2–4:** vitest orders → FAIL → implementacja (styl okien `PrzeniesPalety`/`PrzeniesSztuki`) → PASS; scoped tsc 0.
- [ ] **Step 5: Commit** `feat(protrima): podziel na dostawy, odłóż na magazyn, pytanie o tuleję`
