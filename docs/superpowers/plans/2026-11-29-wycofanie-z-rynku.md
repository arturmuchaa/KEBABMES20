# Wycofanie z rynku — plan wdrożenia

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Moduł PROTRIMA „Wycofanie z rynku”: sprawa (wycofanie / test) z migawką śledzenia, odbiorcy z potwierdzeniami i ilościami, PLW, komunikat, bilans, zakończenie, raport końcowy.

**Architecture:** Backend `app/recall_schema.py` (DDL), `app/services/wycofanie/` (sprawy, odbiorcy, bilans, komunikat), router `/api/wycofanie`. Frontend `src/protrima/modules/wycofanie/` + przyciski w module śledzenia.

**Spec:** `docs/superpowers/specs/2026-11-29-wycofanie-z-rynku-design.md`

## Global Constraints
- Testy DB na `kebab_mes_test_sledzenie` dopóki pełny zestaw testów zajmuje `kebab_mes_test`; nowe tabele w `_TRUNCATE`.
- Ostrzega, nie blokuje: zakończenie przy nierozliczonych wymaga `uwagi` (≥ 3 znaki).
- Numer `W/N/RR` / `T/N/RR`, sekwencja `recall_w_YYYY` / `recall_t_YYYY` (`next_seq`).

## Review Focus
1. Odbiorca bez telefonu i e-maila → widoczne „brak kontaktu”, komunikat nadal do skopiowania. Test w Task 4.
2. Potwierdzenie po 24 h — granica liczona od `notified_at`, nie od założenia sprawy. Test w Task 2.
3. Dane systemu zmieniają się po założeniu sprawy (nowe HDI) → sprawa bez zmian (migawka). Test w Task 1.
4. Ilości ujemne / tekst w polu ilości → 422 z komunikatem przy polu. Test w Task 2.
5. Test wycofania: czas liczony do rozliczenia (zakończenia), wynik ≤ 4 h. Test w Task 3.

### Task 1: Schemat i założenie sprawy
Files: `app/recall_schema.py`, `app/migrations.py`, `tests/conftest.py`, `app/services/wycofanie/{__init__,sprawy}.py`, `tests/test_wycofanie_sprawy_db.py`.
Produces: `zaloz(typ, klucz, kind, kto) -> dict`, `sprawa(case_id) -> dict` (pola + odbiorcy + zdarzenia + bilans + `po_terminie` per odbiorca), `lista() -> list`. Migawka = wynik `/api/sledzenie/wynik`; odbiorcy z `do_przodu.klienci`; product_name/tps/packaging z pierwszej partii.
Tests: numer W/1/26 i T/1/26 osobno; odbiorcy z migawki z kontaktem; dopisanie HDI po założeniu nie zmienia sprawy; zdarzenie „Założono”.

### Task 2: Edycja, odbiorcy, bilans, 24 h
Files: `sprawy.py` (+ `bilans.py`), `app/models/wycofanie.py`, `tests/test_wycofanie_odbiorcy_db.py`.
Produces: `zmien(case_id, dto, kto)`, `zmien_odbiorce(case_id, rid, dto, kto)`, `dopisz_odbiorce(case_id, dto, kto)`, `bilans(sprawa) -> {wyprodukowano, u_odbiorcow_zwrocono, u_odbiorcow_zutylizowano, nieodzyskiwalne, w_zakladzie_zablokowano, w_zakladzie_zutylizowano, nierozliczone}`; `po_terminie` = notified_at + 24 h < teraz i brak confirmed_at.
Tests: bilans liczy się z pól; ujemne ilości → 422; po_terminie granica; każda zmiana → zdarzenie z opisem pola.

### Task 3: Zakończenie, test 4 h
Files: `sprawy.py`, `tests/test_wycofanie_zakonczenie_db.py`.
Produces: `zakoncz(case_id, uwagi, kto)` — nierozliczone > 0 i brak uwag → 409 `{'nierozliczone': n, 'wymaga_uwag': True}`; zapis closed_at, status; `czas_testu_min`, `w_terminie` (≤ 240) w `sprawa()`.
Tests: zakończenie rozliczonej; nierozliczone bez/z uwag; czas testu; zakończona sprawa — edycja 409.

### Task 4: Router + komunikat
Files: `app/routes/wycofanie.py`, `app/main.py`, `app/services/wycofanie/komunikat.py`, `tests/test_wycofanie_router.py`, `tests/test_wycofanie_komunikat.py`.
Produces: `komunikat(sprawa, odbiorca) -> str` (treść z 2.7; dopisek TEST w teście); trasy z specu.
Tests: komunikat zawiera nazwę, partię, TPS, opakowanie, telefon 24 h, „PILNE WYCOFANIE PRODUKTU SPOŻYWCZEGO”; test → „TEST”; trasy w OpenAPI.

### Task 5: Ekran PROTRIMA
Files: `src/lib/api.ts` (`wycofanieApi`), `src/protrima/modules/wycofanie/{WycofanieModule,Sprawa,wycofanie.css}.tsx`, test; `shell/modules.tsx` (nowy moduł `wycofanie` w obszarze jakość, W_PROTRIMA, nawigacja Jakość po `sledzenie`), `App.tsx`; przyciski „Wycofanie” / „Test wycofania” w `sledzenie/SledzenieModule.tsx`.
Tests: lista spraw; założenie z wyniku śledzenia otwiera sprawę; potwierdzenie odbiorcy (data teraz jednym kliknięciem); po terminie na czerwono; bilans; zakończenie z wyjaśnieniem; komunikat do skopiowania; przypomnienie o teście > 11 mies.

### Task 6: Raport końcowy A4 + zrzuty
Files: `src/protrima/modules/wycofanie/RaportWycofania.tsx` (+ test), `lib/druk/rodzaje.ts` (`raport-wycofania`, `komunikat-wycofania`).
Tests: raport zawiera numer, przyczynę, chronologię, odbiorców z potwierdzeniami, bilans, wynik testu 4 h; druk komunikatu dla odbiorcy.
