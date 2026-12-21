# Planowanie: priorytet, pełne wsady, klienci i palety — plan wdrożenia

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Automatyczne planowanie uwzględnia priorytet zamówienia, masuje wielokrotnościami 200 kg mięsa i układa produkcję kolorami → klientami → całymi paletami.

**Architecture:** Rozbudowa `backend/app/services/planowanie/przydzial.py` (czyste funkcje, testy bez bazy) i `planowanie_service.py` (`potrzeby`, `oblicz`, `utworz_szkic`). Nowa kolumna `client_orders.priorytet`. Frontend: pole priorytetu w zamówieniu, wsady w Planowaniu.

**Tech Stack:** FastAPI + psycopg2, pytest (`TEST_DATABASE_URL`), React/TS + vitest.

**Spec:** `kebab_fixed/docs/superpowers/specs/2026-12-21-planowanie-priorytet-wsady-palety-design.md`

## Global Constraints
- Repo publiczne: w testach tylko fikcyjne dane (klienci „TEST …”).
- Priorytet: 0 = Normalny, 1 = Wysoki, 2 = Najwyższy.
- Wsad = kg mięsa; krok 200 kg; cel dnia 8000, maksimum 9000 (z `ustawienia()`).
- Grupa: 1 białe (BEYAZ), 2 żółte (KIRMIZI/RED), 3 reszta (`domyslna_grupa`).
- Ważność przyprawionego: `PRZYPRAWIONE_WAZNE_DNI = 3`.
- Bez zmian dla hali; PROTRIMA 0.27.0.

## Review Focus
- Priorytetowe zamówienie nie może spowodować, że zamówienie z wcześniejszym wyjazdem, które bez priorytetu zdążało, przestaje zdążać.
- Zamówienie częściowo wyprodukowane: palety już zrobione nie mogą wrócić do planu.
- Pozycja zamówienia z rozpisem palet tylko na część sztuk: reszta sztuk nie może zginąć.
- Zaokrąglenie w dół nie może zostawić zamówienia bez mięsa przed jego wyjazdem.
- Szkic produkcji: suma sztuk na linii = suma sztuk bloków (bez `ceil` z ułamków).

---

### Task 1: Priorytet zamówienia (baza, API, potrzeby)

**Files:** Modify `backend/app/migrations.py`, `backend/app/routes/orders.py`, `backend/app/services/orders_service.py`, `backend/app/services/planowanie/przydzial.py` (`Potrzeba.priorytet: int = 0`), `backend/app/services/planowanie_service.py` (`potrzeby`). Test: `backend/tests/test_planowanie_priorytet_db.py`.

**Interfaces — Produces:** `orders_service.ustaw_priorytet(order_id: str, priorytet: int) -> dict` (400 poza 0–2, 404 brak); `PATCH /api/orders/{id}/priorytet {"priorytet": n}`; `Potrzeba.priorytet`.

- [ ] Test RED: `test_priorytet_zapis_i_w_potrzebach` — zamówienie TEST, `ustaw_priorytet(id, 2)` → `get_order(id)['priorytet'] == 2`, `potrzeby(...)` zwraca Potrzebę z `priorytet == 2`; `ustaw_priorytet(id, 5)` → HTTPException 400.
- [ ] Migracja `ALTER TABLE client_orders ADD COLUMN IF NOT EXISTS priorytet SMALLINT NOT NULL DEFAULT 0`; serwis + trasa; `potrzeby` przenosi `int(o.get('priorytet') or 0)`.
- [ ] GREEN + istniejące `test_planowanie*` zielone. Commit.

### Task 2: Przydział z priorytetem i wykonalnością

**Files:** Modify `planowanie/przydzial.py`. Test: `backend/tests/test_planowanie_przydzial.py`.

**Interfaces — Produces:** `kolejnosc(p: Potrzeba) -> tuple` = `(-p.priorytet, p.wyjazd, 0 if p.grupa == 2 else 1, p.order_no, p.recipe_name)`; `_wykonalne(reszta: List[Tuple[date_ostatni_masowania, kg]], wolne: Dict[date, float], dni: List[date]) -> bool` (EDF do maksimum).

- [ ] Testy RED:
  - `test_priorytet_najpierw_gdy_inni_zdazaja` — A wyjazd 23.12 priorytet 2, 8000 kg; B wyjazd 18.12, 2000 kg → A ma DZIS, B zdąża, brak ostrzeżeń.
  - `test_priorytet_nie_zabiera_terminu_wczesniejszemu` — A priorytet 2, 16000 kg wyjazd 23.12; B 9000 kg z ostatnim dniem masowania WT → B ma pełne 9000 przed WT, brak `nie_zdazy` dla B.
  - `test_remis_zolte_przed_bialym` — ten sam wyjazd i priorytet, pojemność na jedno → żółte (grupa 2) dostaje DZIS.
- [ ] Implementacja: sortuj `kolejnosc`; przy każdym kroku bierz `min(wolne, reszta, luz)`, gdzie `luz` = największe kg (krok 200, potem reszta), po którym `_wykonalne` dla jeszcze nieprzydzielonych potrzeb (z terminem) jest prawdą przy pojemności do `maks`. Gdy pozostałe nie są wykonalne już na starcie — zachowanie jak dziś (bez cięcia priorytetu) i ostrzeżenie `priorytet` dla tych, które nie zdążą, z tekstem `„{order_no}: nie zdąży przez priorytet {order_no_prio}”`.
- [ ] GREEN + cały `test_planowanie_przydzial.py`. Commit.

### Task 3: Bloki palet (całe palety w jednym dniu)

**Files:** Modify `planowanie/przydzial.py` (`Blok`, przydział blokami), `planowanie_service.py` (`potrzeby` buduje bloki). Test: `test_planowanie_przydzial.py`, `test_planowanie_db.py`.

**Interfaces — Produces:** `@dataclass Blok(etykieta: str, pallet_no: Optional[int], kg_wyrobu: float, kg_miesa: float, linie: List[dict])`; `Potrzeba.bloki: List[Blok]` (pusta → jeden blok z całej potrzeby, zgodność wsteczna); `Przydzial.bloki: List[Blok]`; ostrzeżenie typu `podzial_palety`.

- [ ] Testy RED (czyste):
  - `test_paleta_nie_dzieli_sie_przez_cel` — wolne do celu 500 kg, blok 800 kg, maks pozwala → blok cały DZIS (`ponad_cel`), lub gdy maks nie pozwala a termin tak → cały na następny dzień.
  - `test_paleta_dzielona_tylko_gdy_inaczej_nie_zdazy` — ostatni dzień masowania, blok nie mieści się w maks → podział + ostrzeżenie `podzial_palety` z tekstem zawierającym `P3`.
- [ ] Test RED (baza) `test_bloki_z_rozpisu_palet` — pozycja 40×20 kg, rozpis P1 20 szt, P2 20 szt, qty_done 20 → jeden blok P2 (20 szt); pozycja z rozpisem 10 z 30 szt → blok paleta + blok „bez palety” 20 szt; zamówienie bez rozpisu → blok na pozycję.
- [ ] Implementacja: wyprodukowane sztuki (`qty_done`) zapełniają palety od najniższego numeru; pokrycie z puli (`pula`) zdejmuje całe bloki od końca kolejności, a ostatni częściowo; przydział iteruje bloki w kolejności palet.
- [ ] GREEN + `test_planowanie*`. Commit.

### Task 4: Pełne wsady i kolejność szkiców

**Files:** Modify `planowanie/przydzial.py` (`zaokraglij_wsady`), `planowanie_service.py` (`oblicz`, `utworz_szkic`, `_przydzial_json`). Test: `test_planowanie_przydzial.py`, `test_planowanie_szkic_db.py`.

**Interfaces — Produces:** `zaokraglij_wsady(prz: List[Przydzial], kal: Kalendarz, waznosc: int = 3) -> Tuple[Dict[Tuple[date, str], float], List[dict]]` — kg mięsa do zamasowania per (dzień, recipe_id), zawsze wielokrotność 200; JSON przydziału dostaje nic nowego, a `widok()` zwraca `masowanieDnia: [{dzien, recipeId, recipeName, grupa, kgMiesa}]`.

- [ ] Testy RED:
  - `test_611_w_gore_do_800_gdy_nadwyzka_ma_zamowienie` — KIRMIZI 611 DZIS i 300 WT → DZIS 800, WT 200 (nadwyżka 189 pokrywa część WT).
  - `test_w_dol_gdy_nadwyzka_bez_zamowienia_a_nastepne_masowanie_zdazy` — 611 DZIS, kolejne masowanie receptury w 3 dni przed wyjazdem → DZIS 600, brak dopisany do następnego.
  - `test_w_gore_gdy_w_dol_zabraloby_mieso` — jedyne masowanie przed wyjazdem → 800.
  - db `test_szkic_kolejnosc_kolorow_klientow_palet` — szkic produkcji: linie białe przed żółtymi, w kolorze klient z priorytetem przed innym, palety rosnąco; zlecenia masowania z `day_seq` białe przed żółtymi; `meat_kg` wielokrotność 200; sumy sztuk = sumy bloków.
- [ ] Implementacja: `utworz_szkic` bierze kg z `zaokraglij_wsady`, linie planu z `Przydzial.bloki` (sztuki całkowite z bloków), sortuje `(grupa, -priorytet, wyjazd, klient, pallet_no)`, `day_seq` 1..n w kolejności `(grupa, nazwa)`.
- [ ] GREEN + wszystkie `test_planowanie*` + `test_production_plans*`. Commit.

### Task 5: PROTRIMA — priorytet w zamówieniu, wsady w Planowaniu

**Files:** Modify `src/lib/api.ts` (`ClientOrder.priorytet`, `ordersApi.ustawPriorytet`, `PlanowanieWidok.masowanieDnia`), `src/protrima/modules/orders/tabs/Overview.tsx` (pole „Priorytet” — select), `src/protrima/modules/orders/OrdersModule.tsx` (znaczek „Wysoki”/„Najwyższy” przy kliencie), `src/protrima/modules/planowanie/PlanowanieModule.tsx` (dzień masowania: receptura, kg, `opisWsadow`), `src-tauri/tauri.protrima.conf.json` 0.27.0. Testy: `OrderDetail.test.tsx`, `Planowanie.test.tsx`.

- [ ] Testy RED: zmiana selecta wywołuje `ustawPriorytet(id, 2)`; lista pokazuje „Najwyższy”; Planowanie pokazuje „KIRMIZI 6 000 kg · 10×600”.
- [ ] Implementacja; `opisWsadow` z `plan-masowania/model.ts`.
- [ ] GREEN: testy modułów orders, planowanie, plan-masowania. Commit, push, CI.
