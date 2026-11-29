# Śledzenie partii — plan wdrożenia

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Moduł PROTRIMA „Śledzenie partii”: jedno pole wyszukiwania, wynik wstecz / do przodu / bilans / klienci, raport A4.

**Architecture:** Backend: pakiet `app/services/sledzenie/` (rozpoznanie wpisu, wstecz, do przodu, bilans), router `/api/sledzenie`. Frontend: `src/protrima/modules/sledzenie/` (wyszukiwarka, widok trzech kolumn, wydruk), klient w `src/lib/api.ts`, moduł `sledzenie` z placeholdera do `W_PROTRIMA`.

**Tech Stack:** jak w planie karty PK (FastAPI, psycopg2 helpery, pytest `_db`; React + vitest).

**Spec:** `docs/superpowers/specs/2026-11-29-sledzenie-partii-design.md`

## Global Constraints

- Tylko odczyt. Dokumenty `anulowany` pomijane.
- Wsad partii wyrobu: `split_part(batch_no,' ',2)` dzielone po `/`; porównanie dokładne (`743` ≠ `1743`).
- kg na HDI dla partii = `qty × item.kg / item.qty`.
- Testy DB jak w planie karty (`TEST_DATABASE_URL=…/kebab_mes_test`, `python3 -m pytest`); dane fikcyjne.
- Teksty po polsku, liczby `pl-PL` (helpery `fmtKg`/`fmtIle`/`dataPl` z `modules/karty-pk/model.ts`).

## Review Focus

1. Wpis pasujący do kilku rodzajów (`743` jako wsad i partia dostawcy) → lista wyboru, nie zgadywanie. Test w Task 1.
2. HDI z datą w formacie `dd.mm.rrrr` (tekst) — sortowanie i wyświetlanie bez przestawienia dnia z miesiącem. Test w Task 3.
3. Partia wyrobu bez żadnego HDI → do przodu pusto, bilans: całość „w mroźni” albo różnica, bez błędu. Test w Task 3.
4. Bardzo popularny wsad (wiele dni produkcji) → odpowiedź w jednym zapytaniu na tabelę, nie N+1. Test liczy wynik na 30 partiach w Task 3.
5. Wyszukiwanie z białymi znakami / małymi literami (`df/3/11 `) → to samo trafienie. Test w Task 1.

---

### Task 1: Rozpoznanie wpisu i wyszukiwanie
**Files:** Create `kebab_fixed/backend/app/services/sledzenie/__init__.py`, `.../sledzenie/szukaj.py`; Test `kebab_fixed/backend/tests/test_sledzenie_szukaj_db.py`
**Produces:** `szukaj(q: str) -> list[dict]` — `[{typ, klucz, opis}]`, typy: `partia_wyrobu`, `wsad`, `przyjecie`, `partia_dostawcy`, `dostawa_df`, `karta_pk`, `hdi`, `wydanie`. Normalizacja: `strip()`, wielkie litery dla prefiksów DF/PK/WZ/WM.
- [ ] Testy: każdy rodzaj trafia; `df/3/11 ` = `DF/3/11`; `743` przy wsadzie 743 i partii dostawcy `743` → 2 trafienia; brak → `[]`; partia wyrobu `271126 743` szukana też po samym wsadzie zwraca typ `wsad`.
- [ ] RED → implementacja → GREEN → commit `feat(sledzenie): rozpoznanie wpisu i wyszukiwanie`.

### Task 2: Wstecz
**Files:** Create `.../sledzenie/wstecz.py`; Test `tests/test_sledzenie_wstecz_db.py`
**Produces:** `partie_ze_startu(typ, klucz) -> list[str]` (partie wyrobu dla startu: partia_wyrobu → [ona]; hdi/wydanie → partie z dokumentu; karta_pk → partie wyrobów dnia × receptury); `wstecz(partie: list[str]) -> dict` — `{surowiec: [{wsad, material, reception_no, received_date, supplier, document_no, supplier_batches[], rozbior: {dni[], kg_miesa}}], karty: [{card_no|None, date, recipe, status, dostawy: [{name, unit, df_no, qty}]}]}`.
- [ ] Testy: partia `a/b` → dwa wsady; karta zatwierdzona → dostawy z rozpisu; niezatwierdzona → `status 'szkic'`, `dostawy []`; rozbiór sumuje `kg_meat` po dniach `created_at::date`.
- [ ] RED → GREEN → commit `feat(sledzenie): śledzenie wstecz`.

### Task 3: Do przodu, bilans, klienci
**Files:** Create `.../sledzenie/do_przodu.py`; Test `tests/test_sledzenie_do_przodu_db.py`
**Produces:** `partie_w_przod(typ, klucz) -> list[str]` (wsad/przyjecie/partia_dostawcy → partie wyrobu z tymi wsadami; dostawa_df → partie z kart, które wzięły tę dostawę; karta_pk/partia_wyrobu/hdi → jak w Task 2); `do_przodu(partie) -> dict` — `{partie: [{batch_no, recipe, produced_date, szt, kg, w_mrozni_szt, hdi: [{number, client, client_id, date_iso, szt, kg}], wydania: [{number, date, szt}]}], klienci: [{client_id, name, address, phone, email, contact, szt, kg, dokumenty[]}], bilans: {wyprodukowano_szt, wyprodukowano_kg, na_hdi_szt, na_hdi_kg, w_mrozni_szt, roznica_szt}}`.
- [ ] Testy: wsad w dwóch partiach → obie; `743` nie łapie `1743`; HDI anulowane pominięte; data HDI `27.11.2026` → `date_iso '2026-11-27'`; partia bez HDI → bilans różnica = wyprodukowano − w mroźni; DF przez zatwierdzoną kartę → partie tej karty; klienci zsumowani z kontaktem z `clients`; 30 partii → wynik poprawny.
- [ ] RED → GREEN → commit `feat(sledzenie): do przodu, bilans, klienci`.

### Task 4: Router
**Files:** Create `app/routes/sledzenie.py`; Modify `app/main.py` (oba miejsca listy modułów); Test `tests/test_sledzenie_router.py` (ścieżki w OpenAPI).
**Produces:** `GET /api/sledzenie/szukaj?q=`, `GET /api/sledzenie/wynik?typ=&klucz=` → `{start, wstecz, do_przodu, czas_ms}` (klucz w query, bo zawiera `/`).
- [ ] RED → GREEN → sprawdzenie na kopii produkcji (`271126 743` → 42/11 → HDI 52/11/26 VATAN 104 szt; `42/11` → partie z 743) → commit `feat(sledzenie): API`.

### Task 5: Ekran PROTRIMA
**Files:** Modify `src/lib/api.ts` (`sledzenieApi` + typy, mapper `kartyCamel`); Create `src/protrima/modules/sledzenie/SledzenieModule.tsx`, `Wynik.tsx`, `sledzenie.css`, `Sledzenie.test.tsx`; Modify `shell/modules.tsx` (`W_PROTRIMA` += `sledzenie`, bez `info`), `App.tsx`, `shell/modules.test.ts`.
- [ ] Testy: wpis + Enter → `szukaj`; jedno trafienie otwiera wynik od razu, kilka → lista wyboru; wynik pokazuje przyjęcie, HDI i klienta, bilans z różnicą na żółto; puste trafienie → komunikat; Ctrl+F fokus w polu.
- [ ] RED → GREEN → tsc → commit `feat(sledzenie): moduł Śledzenie partii`.

### Task 6: Raport A4 i sprawdzenie
**Files:** Create `src/protrima/modules/sledzenie/RaportIdentyfikowalnosci.tsx` (+ test); `lib/druk/rodzaje.ts` += `raport-sledzenia`; print.css.
- [ ] Testy: raport zawiera szukany wpis, przyjęcia, HDI, klientów z telefonem, bilans, datę wydruku; druk `rodzaj: 'raport-sledzenia'`.
- [ ] Zrzuty na kopii produkcji (skrypt w scratchpad), commit `feat(sledzenie): raport identyfikowalności A4`.
