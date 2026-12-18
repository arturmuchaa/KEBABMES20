# Wysłane palety widoczne + saldo na WZ do wyboru — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Zakończone zamówienie pokazuje swoje palety (tylko podgląd), a biuro ptaszkiem decyduje, czy WZ klienta drukuje się z saldem.

**Architecture:** B dostaje też ważenie z hali: `list_pallets` dokłada do każdej palety ostatnie ważne ważenie (`cold_storage_weighings`, `invalid_at IS NULL`). C: nowa kolumna klienta `rozl_saldo_na_wz` (domyślnie true) w istniejących ustawieniach rozrachunków; `zestawienie_dla_wz` zwraca None, gdy false — wydruk WZ (serwerowy PDF i stary MES, oba przez `/rozliczenia/na-wz`) słucha bez zmian adresów. PROTRIMA dostaje `saldo_na_wz` w liście dokumentów zamówienia i w pozycjach kursu, a ptaszek zapisuje ustawienie klienta. B: osobny komponent tylko do odczytu, który doczytuje palety zakończonego zamówienia z istniejącego API.

**Tech Stack:** FastAPI + psycopg (PostgreSQL), React + TS (PROTRIMA), pytest z bazą, vitest.

**Spec:** `docs/superpowers/specs/2026-12-18-palety-historia-saldo-wz-design.md`

## Global Constraints
- Domyślnie saldo na WZ TAK — zachowanie jak dziś dla wszystkich istniejących klientów.
- Ptaszek tylko przy kliencie z otwartymi rozrachunkami (`rozliczenia_otwarte`); kartka „Zestawienie należności” bez zmian.
- B: tylko podgląd — żadnych przycisków akcji, bez ponownego druku kartek („ile palet i jakie były i tyle”).
- Odświeżanie całego programu dalej pobiera palety tylko otwartych zamówień.
- Repo publiczne: tylko fikcyjne dane w testach. Teksty UI po polsku.
- PROTRIMA wersja 0.21.3 (`src-tauri/tauri.protrima.conf.json`).

## Review Focus
1. Przełączenie ptaszka przy kliencie, który ma kilka WZ w jednym kursie — wszystkie WZ tego klienta w widoku pokazują nowy stan od razu (jeden stan na klienta, nie na dokument).
2. Zapis ptaszka odrzucony przez serwer — ptaszek wraca do poprzedniego stanu i jest komunikat, nie „udaje” zmiany.
3. Zakończone zamówienie bez palet albo z samymi pustymi rekordami (sztuki przeniesione) — „Brak palet w tym zamówieniu”, nie pusta tabela; puste rekordy nie liczą się do „ile palet”.
3a. Paleta, której ważenie unieważniono (przeniesienie części sztuk) albo sprzed wagi (przed 29.09.2026) — „nie ważono”, nie zero kg i nie stare ważenie.
4. Błąd pobrania palet zakończonego zamówienia — komunikat w zakładce, nie wieczne „Wczytuję…”.
5. Zamówienie anulowane — zakładka Palety bez zmian (nie doczytuje palet).

---

### Task 1: Serwer — ustawienie „saldo na WZ” przy kliencie

**Files:**
- Modify: `backend/app/migrations.py` (obok `rozl_wylaczony`)
- Modify: `backend/app/services/rozliczenia_service.py` (`_POLA_KLIENTA`, `_OPIS_KLIENTA`, `_wartosc_opisu`, `ustaw_klienta`, `zestawienie_dla_wz`, odczyt karty klienta ~l.64/359)
- Modify: `backend/app/services/orders_service.py:814-823` (`order_documents`)
- Modify: `backend/app/services/loading_service.py:745-775` (pozycje kursu)
- Test: `backend/tests/test_saldo_na_wz_db.py` (nowy; helpery jak w `tests/test_rozliczenia_poprawki_db.py`: `_klient`, `_wz`, `_otworz`, `przywroc_start`)

**Interfaces:**
- Produces: kolumna `clients.rozl_saldo_na_wz BOOLEAN NOT NULL DEFAULT true`; pole ustawień `"saldo_na_wz"` (bool) w `PUT /rozliczenia/klient/{id}/ustawienia`; klucz `"saldo_na_wz": bool` w `order_documents(...)` i w każdej pozycji kursu obok `rozliczenia_otwarte`; w karcie klienta `"saldo_na_wz"` obok `"wylaczony"`.

- [ ] **Step 1: Testy (RED)**
```python
def test_domyslnie_saldo_na_wz(db):            # nowy klient → zestawienie_dla_wz("w1") is not None
def test_bez_salda_wz_nie_ma_tabelki(db):      # ustaw_klienta("k", {"saldo_na_wz": False}, "biuro") → zestawienie_dla_wz("w1") is None,
                                               # rozliczenia_otwarte("k") is True (klient dalej w rozrachunkach)
def test_powrot_do_salda(db):                  # False potem True → znowu not None
def test_saldo_na_wz_musi_byc_tak_albo_nie(db):  # {"saldo_na_wz": "nie"} → HTTPException 400
def test_zmiana_salda_na_wz_w_historii(db):    # rozl_historia: opis "saldo na WZ: drukowane → bez salda"
def test_dokumenty_zamowienia_niosa_saldo_na_wz(db):  # order_documents(oid)["saldo_na_wz"] True, po ustawieniu False → False
def test_pozycja_kursu_niesie_saldo_na_wz(db): # zaladunek(...) pozycja ["saldo_na_wz"] False po ustawieniu (wzór: test_wylaczony_klient_nie_ma_salda_w_papierach_kursu)
```
- [ ] **Step 2:** `TEST_DATABASE_URL=… python3 -m pytest -rA tests/test_saldo_na_wz_db.py` → Expected: FAIL (nieznane pole / brak klucza).
- [ ] **Step 3: Implementacja.** Migracja `ALTER TABLE clients ADD COLUMN IF NOT EXISTS rozl_saldo_na_wz BOOLEAN NOT NULL DEFAULT true`. `_POLA_KLIENTA["saldo_na_wz"]="rozl_saldo_na_wz"`, `_OPIS_KLIENTA["saldo_na_wz"]="saldo na WZ"`, opis wartości `drukowane`/`bez salda`, walidacja bool z komunikatem „Saldo na WZ: tak albo nie”. `zestawienie_dla_wz`: dociągnij `c.rozl_saldo_na_wz` w istniejącym SELECT i zwróć None, gdy false. `order_documents` i pozycje kursu: `saldo_na_wz` = `COALESCE(rc.rozl_saldo_na_wz, true)`.
- [ ] **Step 4:** ten sam pytest + `tests/test_rozliczenia_poprawki_db.py tests/test_rozliczenia_wydruki_db.py tests/test_order_documents_db.py tests/test_rozliczenia_wz_db.py` → Expected: wszystkie PASSED.
- [ ] **Step 5: Commit** `feat(rozliczenia): saldo na WZ do wyłączenia przy kliencie`

### Task 2: PROTRIMA — ptaszek „z saldem” przy WZ

**Files:**
- Modify: `src/lib/api.ts` (`OrderDocuments`, typ pozycji kursu ~l.2000: `saldo_na_wz?: boolean`)
- Modify: `src/protrima/modules/wysylki/kurs.ts` (`ZrodloPapierow` + `saldo_na_wz`)
- Create: `src/protrima/modules/wysylki/SaldoNaWz.tsx`
- Modify: `src/protrima/modules/orders/tabs/Documents.tsx`, `src/protrima/modules/wysylki/PapieryKursu.tsx`
- Test: `src/protrima/modules/wysylki/SaldoNaWz.test.tsx`
- Modify: `src-tauri/tauri.protrima.conf.json` → 0.21.3

**Interfaces:**
- Consumes: Task 1 `saldo_na_wz`; `rozliczeniaApi.ustawKlienta(clientId, { saldo_na_wz })`.
- Produces: `export function SaldoNaWz(props: { clientId: string; klient: string; wlaczone: boolean; onZmiana: (v: boolean) => void; zablokowany?: boolean }): JSX.Element` — checkbox z etykietą „z saldem” (aria-label `Saldo klienta na WZ: {klient}`), data-tip „Pod WZ tego klienta drukuje się tabelka salda. Wybór zapamiętany dla klienta na wszystkich komputerach.” Zapis: optymistycznie `onZmiana(v)`, wywołanie API; przy błędzie `onZmiana(!v)` + toast warn „Nie zapisano wyboru salda” ze słowami serwera; przy sukcesie toast ok „{klient}: WZ z saldem” / „{klient}: WZ bez salda”.

- [ ] **Step 1: Testy (RED)** w `SaldoNaWz.test.tsx`:
  - `zaznaczony wg ustawienia klienta` (wlaczone=true → checked)
  - `odznaczenie zapisuje ustawienie klienta` (mock `rozliczeniaApi.ustawKlienta` wywołany z `('c1', { saldo_na_wz: false })`, onZmiana(false))
  - `odmowa serwera cofa ptaszek` (reject → onZmiana wywołane kolejno false, true)
  - w teście Documents (istniejący plik testów zakładki albo nowy przypadek): `ptaszek tylko gdy rozliczenia otwarte i jest WZ` — dok z `rozliczenia_otwarte:false` → brak checkboxa „Saldo klienta na WZ”; z true i WZ → jest.
- [ ] **Step 2:** `npx vitest run src/protrima/modules/wysylki src/protrima/modules/orders` → Expected: FAIL (brak modułu).
- [ ] **Step 3: Implementacja.** Komponent jak w Interfaces. Documents.tsx: w nagłówku listy „Wszystkie dokumenty zamówienia” obok przycisków druku, gdy `dok.client_id && dok.rozliczenia_otwarte && dok.wz.some(d => d.doc_series !== 'WM')`; stan lokalny `saldo` z `dok.saldo_na_wz ?? true`. PapieryKursu.tsx: w komórce Dokumenty każdej pozycji z tym samym warunkiem; stan per `client_id` (mapa), żeby kilka pozycji jednego klienta miało jeden stan (Review Focus 1) — test: dwie pozycje tego samego klienta, odznaczenie w jednej odznacza drugą.
- [ ] **Step 4:** vitest jak wyżej → Expected: PASS; scoped tsc (tsconfig.scope.json z nowymi plikami) → 0 błędów.
- [ ] **Step 5: Commit** `feat(protrima): ptaszek „z saldem” przy WZ (pamiętany dla klienta)`

### Task 3: Wysłane palety zakończonego zamówienia (podgląd + ważenie z hali)

**Files:**
- Modify: `backend/app/services/pallets_service.py:86` (`list_pallets`: klucz `wazenie` = ostatnie ważne ważenie palety albo None)
- Test: `backend/tests/test_lista_palet_wazenie_db.py` (nowy)
- Modify: `src/lib/api.ts` (`OrderPallet.weighing?: { grossKg: number; netKg: number; diffKg: number; ok: boolean; palletType: string; operator: string; at: string } | null`, mapowanie w `mapPallet`)
- Create: `src/protrima/modules/orders/tabs/WyslanePalety.tsx`
- Modify: `src/protrima/modules/orders/tabs/Pallets.tsx` (na początku `PalletsTab`: `if (order.status === 'done') return <WyslanePalety order={order} />` — przed hookami nie wolno: wydziel do komponentu-rozdzielacza albo wstaw warunek w JSX)
- Modify: `src/protrima/modules/orders/tabs/Documents.tsx` (kafel „Kartki palet” dla zakończonego: opis „palety — zakładka Palety” zamiast „palet zamkniętego zamówienia nie wczytujemy”)
- Test: `src/protrima/modules/orders/tabs/WyslanePalety.test.tsx`

**Interfaces:**
- Consumes: `orderPalletsApi.list(orderId): Promise<OrderPallet[]>` (pola `palletNo, cartonNo, items[{qty, kgPerUnit, productTypeName, recipeName, packagingName}], totalKg, loadedAt, status, weighing`).
- Produces (serwer): `list_pallets(order_id)[i]["wazenie"]: {"gross_kg","net_kg","diff_kg","ok","pallet_type_name","operator","weighed_at"} | None` — jedno zapytanie `DISTINCT ON (container_id) … WHERE container_id = ANY(ids) AND invalid_at IS NULL ORDER BY container_id, weighed_at DESC`.
- Produces: `export function WyslanePalety({ order }: { order: Order }): JSX.Element`.

Widok: nagłówek „Wysłane palety” + podtytuł „{N} palet · {szt} szt. · {kg}” (+ „auto {plate}” gdy `order.zaladunek?.plate`); tabela tylko do odczytu: Paleta (P{n}), Karton (`code`), Zawartość (każda pozycja w linii: „{szt} × {produkt} {kg/szt} kg · {tuleja}”), Sztuk, kg (z zamówienia), Ważenie na hali („netto {net} · brutto {gross}”, pod spodem różnica „+/-{diff} kg” z oznaczeniem „w normie”/„poza tolerancją” wg `ok`, oraz „{operator}, {dd.mm HH:MM}”; brak ważenia → „nie ważono”), Załadowano (data/godz. z `loadedAt` albo „—”). Palety bez sztuk (qty>0 nigdzie) pominięte. Żadnych przycisków.

- [ ] **Step 0: Serwer (RED→GREEN)** `test_lista_palet_niesie_ostatnie_wazne_wazenie` (dwa ważenia, starsze ważne + nowsze ważne → nowsze; netto/brutto/operator), `test_unieważnione_wazenie_nie_liczy_sie` (jedyne ważenie z `invalid_at` → `wazenie is None`), `test_paleta_bez_wazenia` (→ None). Run pytest na pliku + `tests/test_pallet_scan_db.py tests/test_pallet_identity_db.py` → PASS.
- [ ] **Step 1: Testy (RED)**
  - `pokazuje ważenie z hali` (weighing net 351.2, gross 378.4, diff 2.4 ok, operator „Jan”) → „netto 351,2 kg”, „w normie”; paleta bez weighing → „nie ważono”
  - `pokazuje ile palet i co w nich było` (2 palety: nagłówek zawiera „2 palety”, wiersz z „000001”, „10 × KIRMIZI 30 kg · METAL 65CM”)
  - `pomija puste rekordy palet` (paleta z qty 0 nie liczy się i nie ma wiersza)
  - `brak palet → komunikat` („Brak palet w tym zamówieniu”)
  - `błąd pobrania → komunikat` (reject → tekst „Nie udało się wczytać palet”)
  - `bez przycisków akcji` (`queryAllByRole('button')` w tabeli = 0)
  - w `Pallets.test.tsx`: `zakończone zamówienie pokazuje wysłane palety` i `anulowane bez zmian` (nie woła `orderPalletsApi.list`)
- [ ] **Step 2:** `npx vitest run src/protrima/modules/orders` → Expected: FAIL.
- [ ] **Step 3: Implementacja** wg opisu widoku; stan `null | 'blad' | OrderPallet[]`, porzucenie odpowiedzi po zmianie `order.id`.
- [ ] **Step 4:** vitest orders → PASS; scoped tsc → 0.
- [ ] **Step 5: Commit** `feat(protrima): wysłane palety widoczne w zakończonym zamówieniu`
