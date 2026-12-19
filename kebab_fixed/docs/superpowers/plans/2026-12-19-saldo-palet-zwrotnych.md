# Saldo palet zwrotnych — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Po zakończeniu załadunku palety zwrotne (z ważenia) księgują się klientowi na saldo, a druk „WZ na PALETY” (wydano · zwrot · saldo łączne) pojawia się w dokumentach kursu i zamówienia.

**Architecture:** Rodzaj palety w ustawieniach dostaje `returnable`/`assetType`; ważenie zapisuje je na stałe. `finalize_loading` po zapisie kursu, w SAVEPOINT, liczy kartony per klient i woła nowy serwis `palety_kursu_service`, który tworzy/aktualizuje `container_doc` (kind `palety_kursu`) i księguje pod źródłem `kurs_palety`. PROTRIMA dodaje papier z PDF i akcje „Popraw wydane…”, „Wpisz zwrot…”.

**Tech Stack:** FastAPI + psycopg2 (raw SQL, `app.db` cx_*), pytest z bazą testową; React/TS + vitest (PROTRIMA, stary panel biura).

**Spec:** `docs/superpowers/specs/2026-12-19-saldo-palet-zwrotnych-design.md`

## Global Constraints

- Znak księgi: qty < 0 = wyjechało od nas (klient winny); zwrot pustych = qty > 0.
- Źródło wydania: `source_type='kurs_palety'`, `source_id='{loading_id}:{partner_id}'`; etykieta „Wydanie palet z kursu”.
- Jeden dokument na klienta na kurs; ponowne zakończenie aktualizuje, nie dubluje.
- Błąd palet nigdy nie blokuje kursu (SAVEPOINT `palety_kursu`, uwaga na zamówieniu).
- Klient bez `client_id` → bez księgowania, uwaga na zamówieniu, bez tworzenia kontrahenta.
- Karton bez ważnego ważenia (`invalid_at IS NULL`) i palety bez towaru się nie liczą.
- Zwrotne domyślnie: `euro` → `pallet_euro` (migracja); reszta niezwrotna, dopóki właściciel nie zaznaczy.
- Repo publiczne — fikcyjne dane w testach. Testy DB: `TEST_DATABASE_URL=postgresql://postgres:p@localhost:55437/kebab_mes_test_karton`.
- PROTRIMA 0.21.7; host 3.8 GB RAM (nie łączyć vite+chrome+pytest).

## Review Focus

- Kurs z dwoma zamówieniami tego samego klienta → jeden druk z sumą — test w Task 3.
- Ponowne zakończenie kursu (dogranie kartonu) → ten sam dokument, saldo bez podwójnego wydania — test w Task 3.
- Zwrot po wydaniu zmniejsza dług (znak +), nie pogłębia — test w Task 2.
- Zmiana ustawień po ważeniu nie zmienia liczenia (snapshot) — test w Task 1.
- Błąd w księgowaniu palet → kurs zakończony, uwaga na zamówieniu — test w Task 3.

---

### Task 1: Ustawienia „zwrotna” i snapshot na ważeniu

**Files:**
- Modify: `backend/app/utils/wazenie_mrozni.py` (`normalize_pallet_types`, `DEFAULT_PALLET_TYPES`)
- Modify: `backend/app/services/mroznia_wazenie_service.py` (`zwaz_i_wstaw` INSERT)
- Modify: `backend/app/migrations.py` (kolumny + backfill + ustawienie euro)
- Test: `backend/tests/test_palety_zwrotne_ustawienia_db.py`

**Interfaces:**
- Produces: rodzaj palety `{id, name, tareMinKg, tareMaxKg, marginPct, returnable: bool, assetType: str}` (`assetType` ∈ `pallet_euro|pallet_plastic|pallet_wood|pallet_other`, `''` gdy niezwrotna); kolumny `cold_storage_weighings.pallet_returnable BOOLEAN NOT NULL DEFAULT false`, `pallet_asset_type TEXT NOT NULL DEFAULT ''`.

- [ ] **Step 1: Failing tests:**
  - `test_normalize_zachowuje_zwrotna` — `normalize_pallet_types([{..., 'returnable': True, 'assetType': 'pallet_plastic'}])[0]` ma `returnable is True`, `assetType == 'pallet_plastic'`; bez pól → `False`, `''`; `returnable` z nieznanym `assetType` → `ValueError`; `returnable=True` bez `assetType` → `assetType='pallet_other'`.
  - `test_wazenie_zapisuje_zwrotnosc` — ustawienia z `euro` returnable; `zwaz_i_wstaw(code, 'euro', ...)` → wiersz ma `pallet_returnable=True`, `pallet_asset_type='pallet_euro'`; potem zmiana ustawień na niezwrotną nie zmienia wiersza.
  - `test_migracja_backfill_euro` — wiersz ważenia `pallet_type_id='euro'`, `invalid_at NULL`, flagi false → po `run_migrations()` `pallet_returnable=True`, `pallet_asset_type='pallet_euro'`; `jednorazowa` bez zmian; migracja dwa razy = ten sam wynik; ustawienia `euro` dostają `returnable: true, assetType: 'pallet_euro'` tylko gdy pola `returnable` brak.
- [ ] **Step 2: Run** `cd backend && TEST_DATABASE_URL=... python -m pytest tests/test_palety_zwrotne_ustawienia_db.py -q` — Expected: FAIL.
- [ ] **Step 3: Implement.** Migracja: `ALTER ... ADD COLUMN IF NOT EXISTS`; backfill `UPDATE cold_storage_weighings SET pallet_returnable=true, pallet_asset_type='pallet_euro' WHERE pallet_type_id='euro' AND NOT pallet_returnable AND pallet_asset_type=''`; ustawienia — `UPDATE app_settings` z `jsonb` tylko dla elementu `id='euro'` bez klucza `returnable`.
- [ ] **Step 4: Run** test + `tests/test_mroznia_wazenie*.py` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(palety): rodzaj palety zwrotna i zapis na ważeniu`.

### Task 2: Serwis druku palet z kursu

**Files:**
- Create: `backend/app/services/palety_kursu_service.py`
- Modify: `backend/app/migrations.py` (`container_docs.kind TEXT NOT NULL DEFAULT ''`, `container_docs.source_key TEXT`, unikalny indeks częściowy `(source_key) WHERE kind='palety_kursu' AND status<>'anulowany'`)
- Modify: `backend/app/services/container_ledger_service.py` (`SOURCE_LABELS['kurs_palety'] = 'Wydanie palet z kursu'`)
- Modify: `backend/app/services/container_docs_service.py` (`settle_doc`: dla `kind='palety_kursu'` znak +1; `cancel_doc`: zeruje też źródło `kurs_palety` dokumentu)
- Test: `backend/tests/test_palety_kursu_db.py`

**Interfaces:**
- Produces:
  - `wystaw_palety_kursu(conn, *, loading_id: str, partner_id: str, liczby: Dict[str, int], bez_wazenia: int, vehicle: str, data: str, kto: str = '') -> Optional[Dict]` — `source_key = f'{loading_id}:{partner_id}'`; brak dokumentu i suma>0 → nowy (numer z istniejącej sekwencji `format_container_doc_number`, status `oczekuje`, lines `[{asset_type, in_qty: n, out_qty: 0}]`, notes z „{bez_wazenia} kart. bez ważenia — nie policzone” gdy >0); istnieje → aktualizuje lines/notes; zawsze `book_assets(source_type='kurs_palety', source_id=source_key, targets={a: -n})` i przelicza `balance_after` (saldo partnera po księgowaniu). Suma 0 i brak dokumentu → `None`.
  - `popraw_wydane(doc_id: str, liczby: Dict[str, int], kto: str) -> Dict` — tylko `kind='palety_kursu'` i status `oczekuje` (inaczej 409 „Dokument rozliczony — popraw saldo wpisem ręcznym”), dalej jak wyżej.
  - DTO dokumentu (`_doc_dto`) zwraca też `kind`.

- [ ] **Step 1: Failing tests:**
  - `test_wystawienie_ksieguje_minus` — partner P, `liczby={'pallet_euro': 15}` → saldo P `pallet_euro == -15`, dokument `oczekuje`, `balance_after['pallet_euro'] == -15`.
  - `test_ponowne_wystawienie_aktualizuje` — drugi raz `{'pallet_euro': 17}` → nadal 1 dokument (ten sam id), saldo −17.
  - `test_zwrot_zmniejsza_dlug` — po wydaniu 15 `settle_doc(doc, {'pallet_euro': 10})` → saldo −5, status `rozliczony`.
  - `test_popraw_wydane` — 15 → `popraw_wydane(doc, {'pallet_euro': 12})` → saldo −12; po rozliczeniu → 409.
  - `test_anulowanie_cofa` — `cancel_doc` → saldo 0.
  - `test_bez_wazenia_w_uwagach` — `bez_wazenia=2` → `notes` zawiera „2 kart. bez ważenia”.
  - `test_zero_bez_dokumentu` — `liczby={}` → `None`, brak dokumentu.
- [ ] **Step 2: Run** `pytest tests/test_palety_kursu_db.py -q` — Expected: FAIL.
- [ ] **Step 3: Implement** per Interfaces.
- [ ] **Step 4: Run** test + `tests/test_container_*` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(palety): druk palet z kursu i księgowanie salda`.

### Task 3: Księgowanie przy zakończeniu załadunku

**Files:**
- Modify: `backend/app/services/loading_service.py` (`finalize_loading` — zbieranie po `_loaded_pallets`, wywołanie po `_zapisz_kurs`)
- Modify: `backend/app/services/palety_kursu_service.py` (`policz_palety_zwrotne_cx`)
- Test: `backend/tests/test_palety_po_zaladunku_db.py` (fixture'y wzorowane na `test_reszta_po_zaladunku_db.py`)

**Interfaces:**
- Consumes: `wystaw_palety_kursu` (Task 2), kolumny Task 1.
- Produces: `policz_palety_zwrotne_cx(conn, container_ids: List[str]) -> Tuple[Dict[str, int], int]` — dla kontenerów z towarem (`sql_paleta_z_towarem`/jednostki w `finished_units`): ostatnie ważenie `invalid_at IS NULL` po `container_id`; zwrotne → +1 do `pallet_asset_type`; bez ważenia → +1 do drugiego wyniku. Odpowiedź `finalize_loading` per zamówienie dostaje `palety: {doc_id, number} | None` i `paletyUwaga: str | None`.

- [ ] **Step 1: Failing tests:**
  - `test_kurs_ksieguje_palety_klienta` — 3 kartony zważone na `euro`, 1 na `jednorazowa` → po `finalize_loading` saldo klienta `pallet_euro == -3`, 1 dokument `palety_kursu`.
  - `test_dwa_zamowienia_jednego_klienta_jeden_druk` — 2 zamówienia klienta A w jednym kursie (2+3 euro) → 1 dokument, `in_qty == 5`.
  - `test_ponowne_zakonczenie_bez_podwojenia` — zakończenie, dogranie 1 kartonu euro tym samym autem/kursem → saldo −4 (nie −7), 1 dokument.
  - `test_karton_bez_wazenia_nie_liczy_sie` — 2 euro + 1 niezważony → saldo −2, notes „1 kart. bez ważenia”.
  - `test_blad_palet_nie_blokuje_kursu` — `monkeypatch` `wystaw_palety_kursu` rzuca `HTTPException(500)` → kurs zakończony (`loading_id` w odpowiedzi), uwaga na zamówieniu zawiera „Palety zwrotne nie zaksięgowane”.
  - `test_zamowienie_bez_client_id` — `client_id NULL` → brak dokumentu, uwaga „Palety zwrotne: zamówienie bez kontrahenta”.
- [ ] **Step 2: Run** `pytest tests/test_palety_po_zaladunku_db.py -q` — Expected: FAIL.
- [ ] **Step 3: Implement** — w pętli zamówień zaraz po `pallets = _loaded_pallets(...)` zapamiętaj `(order_id, client_id, [ids])` (przed gałęziami `continue`); po `_zapisz_kurs` gdy `kurs`: grupuj po `resolve_partner(conn, 'client', client_id)`, sumuj `policz_palety_zwrotne_cx`, w `SAVEPOINT palety_kursu` wołaj `wystaw_palety_kursu(loading_id=kurs, vehicle=effective_plate, data=dziś)`; wyjątek → ROLLBACK TO, `dopisz_uwage_cx` na każdym zamówieniu klienta. Uwaga: ponowne zakończenie — `kurs` musi być tym samym loading_id; jeśli `_zapisz_kurs` tworzy nowy kurs przy dograniu, klucz to (vehicle, dzień) — sprawdź i zapisz Ruling.
- [ ] **Step 4: Run** test + `tests/test_reszta_po_zaladunku_db.py tests/test_partial_shipment_documents_db.py tests/test_vehicle_loading_sync_db.py` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(palety): księgowanie palet zwrotnych po załadunku`.

### Task 4: API, PDF i druk

**Files:**
- Modify: `backend/app/routes/containers.py` (`GET /containers/docs/{id}/pdf`, `POST /containers/docs/{id}/wydane` body `{liczby: {asset: int}}`)
- Modify: `backend/app/services/loading_service.py` (`zaladunek`: pozycja dostaje `palety: [...]`)
- Modify: endpoint `/client-orders/{id}/documents` (serwis zwracający `wz/hdi/cmr`) — dodaj `palety`
- Modify: `src/pages/office/ContainerDocPrintPage.tsx` (tytuł „WZ na PALETY”, gdy wszystkie linie to palety)
- Test: `backend/tests/test_palety_kursu_routes_db.py`

**Interfaces:**
- Produces: `palety: Array<{ id: string; number: string; date: string; status: string; kind: 'palety_kursu'; lines: Array<{asset_type: string; in_qty: number; out_qty: number}>; balance_after: Record<string, number> }>` w obu endpointach (druki powiązane z kursem/zamówieniem przez `source_key` = kurs + partner klienta zamówienia).

- [ ] **Step 1: Failing tests:** `test_dokumenty_zamowienia_maja_palety`, `test_zaladunek_ma_palety`, `test_popraw_wydane_route` (200 i 409), `test_pdf_route_404_dla_nieistniejacego`.
- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement**; PDF jak `routes/wz.py::pdf` (`render_url_to_pdf(f'{settings.self_base_url}/office/pojemniki/{id}/druk?pdf=1')`, nazwa `PALETY_<klient>_<nr>.pdf`).
- [ ] **Step 4: Run** test + `tests/test_containers_routes.py` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(palety): dokumenty kursu i zamówienia z drukiem palet`.

### Task 5: PROTRIMA i ustawienia w panelu biura

**Files:**
- Modify: `src/lib/api.ts` (`OrderDocuments.palety`, `containersApi.poprawWydane`, `containersApi.pdfUrl`)
- Modify: `src/protrima/modules/wysylki/kurs.ts` (`papieryPozycji` dodaje `palety-{id}`, etykieta „WZ na palety”)
- Modify: `src/protrima/modules/orders/tabs/Documents.tsx` (wiersz palet: „Popraw wydane…”, „Wpisz zwrot…” — dialogi z liczbą per rodzaj; tylko status `oczekuje`)
- Modify: `src/features/magazyn/PaletyMrozniCard.tsx` (ptaszek „zwrotna” + wybór „rodzaj w saldzie”: EURO / plastikowa / drewniana / inna; zapis zachowuje pola)
- Modify: `src-tauri/tauri.protrima.conf.json` → 0.21.7
- Test: `src/protrima/modules/wysylki/kurs.test.ts` (lub istniejący), `Documents.test.tsx`, `src/features/magazyn/PaletyMrozniCard.test.tsx`

- [ ] **Step 1: Failing tests:** `papieryPozycji: druk palet jako papier z URL PDF`; `Documents: wiersz WZ na palety z akcjami tylko gdy oczekuje`; `Popraw wydane wysyła liczby`; `PaletyMrozniCard: ptaszek zwrotna i rodzaj idą w zapisie`.
- [ ] **Step 2: Run** `TZ=UTC npx vitest run <pliki>` — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `TZ=UTC npx vitest run src/protrima src/features/magazyn` + tsc scoped — Expected: PASS, 0 błędów.
- [ ] **Step 5: Commit** `feat(protrima): druk palet w dokumentach, poprawka i zwrot; 0.21.7`.

### Task 6: Zrzuty

- [ ] Seed testowy (kurs z kartonami euro dla klienta testowego), zrzuty: ustawienia palet, dokumenty kursu z „WZ na palety”, sam druk (strona `/office/pojemniki/{id}/druk?pdf=1`), dialog „Popraw wydane”. Expected: druk pokazuje wydano 15, zwrot puste, saldo łączne.
