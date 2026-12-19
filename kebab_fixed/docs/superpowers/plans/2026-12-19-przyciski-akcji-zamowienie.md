# Porządek przycisków akcji — okno zamówienia — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Jeden spójny układ akcji we wszystkich zakładkach okna zamówienia PROTRIMY + menu „Działania ▾” w nagłówku.

**Architecture:** Trzy wspólne klocki w `src/protrima/ui/Akcje.tsx` (pasek zakładki, pasek zaznaczenia ze zwijaniem, akcje rzeczy) na jednym typie `Akcja`. Zakładki zgłaszają swoje akcje przez kontekst `DzialaniaCtx`; nagłówek `OrderDetail` składa menu z `orderCommands` + akcji bieżącej zakładki. Same akcje (dialogi, API) bez zmian — przenosimy tylko przyciski.

**Tech Stack:** React 18 + TS, vitest + @testing-library/react (jsdom), Playwright do zrzutów, lucide-react, istniejący `Menu`/`MenuItem` z `shell/context.tsx`.

**Spec:** `docs/superpowers/specs/2026-12-19-przyciski-akcji-zamowienie-design.md`

## Global Constraints

- Bez zmian backendu i zachowania akcji; te same dialogi i wywołania API.
- Pasek zakładki: najwyżej 3 widoczne przyciski; główny (`btn sm primary`) ostatni z prawej; reszta w „Więcej ▾”; przy ≤3 akcjach brak „Więcej ▾”.
- Pasek zaznaczenia tylko gdy coś zaznaczone; nigdy drugi rząd, nigdy ucięty tekst; poziom w `data-poziom` = `pelny` | `krotki` | `menu`.
- Akcje rzeczy: nagłówek „Działania na …”, kolejność przenoszenie → stan → edycja → odstęp → czerwone Usuń/Odłącz z prawej.
- „Działania ▾” zwykły przycisk (nie primary), grupy w kolejności: Zamówienie · Ta zakładka: <nazwa> · Drukuj · Dokumenty · Niebezpieczne.
- Repo publiczne — tylko fikcyjne dane w testach.
- Wersja PROTRIMA 0.21.6 (`src-tauri/tauri.protrima.conf.json`).
- Pamięć hosta 3.8 GB: nie uruchamiać vite + chrome + vitest naraz; tsc z `--max-old-space-size=1200`.

## Review Focus

- Panel boczny ~520 px: pasek zakładki Palety (3 przyciski) nie zawija się — zrzut w Task 5 przy 520 px.
- Zaznaczenie znika po akcji (np. po przeniesieniu palet) → pasek zaznaczenia znika, menu „Ta zakładka” odświeża stan disabled — test w Task 3.
- Zamówienie zamknięte (done/cancelled) i szkic: akcje, które dziś są ukryte, nadal ukryte (paski i menu) — test w Task 3 i Task 2.
- Przełączenie zakładki: „Ta zakładka” w menu nie pokazuje akcji poprzedniej zakładki (wyrejestrowanie przy odmontowaniu) — test w Task 2.
- Skróty i focus: „Więcej ▾” i „Działania ▾” zamykają się Esc i nawigują strzałkami (z `Menu`) — sprawdzane w Task 1 (Esc).

---

### Task 1: Wspólne klocki akcji

**Files:**
- Create: `src/protrima/ui/Akcje.tsx`
- Modify: `src/protrima/styles/modules.css` (klasy `.akcje-pasek`, `.zazn-pasek`, `.akcje-rzeczy`)
- Test: `src/protrima/ui/Akcje.test.tsx`

**Interfaces:**
- Produces:
  - `type Akcja = { id: string; label: string; krotko?: string; icon?: React.ReactNode; run: () => void; disabled?: boolean; tip?: string; glowna?: boolean; danger?: boolean; ukryta?: boolean }`
  - `PasekAkcji({ akcje }: { akcje: Akcja[] })` — filtruje `ukryta`; główna (pierwsza z `glowna`) ostatnia; do 2 zwykłych widocznych przed nią (w kolejności tablicy), reszta w „Więcej ▾” (`Menu`, align right).
  - `poziomPaska(dostepne: number, szerPelna: number, szerKrotka: number): 'pelny' | 'krotki' | 'menu'`
  - `PasekZaznaczenia({ ile, rzeczownik, akcje, onOdznacz, poziom? }: { ile: number; rzeczownik: [string, string, string]; akcje: Akcja[]; onOdznacz: () => void; poziom?: 'pelny'|'krotki'|'menu' })` — `ile === 0` → `null`; tekst „Zaznaczono {ile} {odmiana}”; poziom z `ResizeObserver` (gdy brak — `pelny`), prop `poziom` wymusza; w `menu` widoczne pierwsze 2 akcje, reszta w „Więcej ▾”; ✕ z `aria-label="Odznacz wszystko"`.
  - `AkcjeRzeczy({ tytul, akcje }: { tytul: string; akcje: Akcja[] })` — `danger` renderowane osobno z prawej (`btn sm danger`).

- [ ] **Step 1: Write failing tests** in `Akcje.test.tsx`:
  - `PasekAkcji: główna ostatnia, max 3 widoczne, reszta w Więcej` — 5 akcji (1 `glowna`) → widoczne przyciski w kolejności `[a1, a2, główna]` + przycisk „Więcej”; klik „Więcej” → menu zawiera a3, a4.
  - `PasekAkcji: 3 akcje bez Więcej` → brak przycisku „Więcej”.
  - `PasekAkcji: ukryte pominięte`.
  - `poziomPaska` — `(800,600,400)→'pelny'`, `(500,600,400)→'krotki'`, `(300,600,400)→'menu'`.
  - `PasekZaznaczenia: ile 0 → nic`, `ile 2 → "Zaznaczono 2 palety"`, `ile 5 → "Zaznaczono 5 palet"`, `ile 1 → "Zaznaczono 1 paletę"` (rzeczownik `['paletę','palety','palet']`).
  - `PasekZaznaczenia poziom krotki → etykiety krotko`, `poziom menu → 2 widoczne + Więcej`; `data-poziom` ustawione.
  - `PasekZaznaczenia ✕ woła onOdznacz`.
  - `AkcjeRzeczy: danger ostatni, z klasą danger, w osobnym kontenerze .akcje-rzeczy-danger`.
  - `Więcej: Esc zamyka menu`.
- [ ] **Step 2: Run** `npx vitest run src/protrima/ui/Akcje.test.tsx` — Expected: FAIL (moduł nie istnieje).
- [ ] **Step 3: Implement** `Akcje.tsx` per Interfaces; odmiana przez istniejące `ile()` jeśli jest w `data/model` (inaczej lokalna `odm(n, [1, 2-4, 5+])`). CSS: `.zazn-pasek` flex, `flex-wrap: nowrap`, `white-space: nowrap`, tło `var(--accent-tint-2)`, ramka `var(--accent)`; `.akcje-rzeczy` grid `repeat(auto-fill,minmax(150px,1fr))` + separator u góry.
- [ ] **Step 4: Run** test — Expected: PASS.
- [ ] **Step 5: Commit** `feat(protrima): wspólne klocki akcji (pasek, zaznaczenie, akcje rzeczy)`.

### Task 2: Menu „Działania ▾” w nagłówku zamówienia

**Files:**
- Create: `src/protrima/modules/orders/dzialania.tsx`
- Modify: `src/protrima/modules/orders/OrderDetail.tsx` (dock-actions + Provider wokół treści zakładki)
- Test: `src/protrima/modules/orders/dzialania.test.tsx`

**Interfaces:**
- Consumes: `Akcja` (Task 1), `orderCommands(order, app, onTab, akcja): Cmd[]`, `Menu`, `MenuItem`.
- Produces:
  - `DzialaniaProvider({ children })`, `useDzialaniaZakladki(nazwa: string, akcje: Akcja[]): void` — rejestruje przy montowaniu/zmianie, czyści przy odmontowaniu.
  - `menuDzialan(cmds: Cmd[], zakladka: { nazwa: string; akcje: Akcja[] } | null): MenuItem[]` — czysta funkcja.
  - `PrzyciskDzialan({ order, onTab })` w `OrderDetail` — `btn` z ikoną `MoreHorizontal`, etykieta „Działania” (klasa `hide-m` na etykiecie), `aria-label="Działania zamówienia"`.

- [ ] **Step 1: Write failing tests:**
  - `menuDzialan: kolejność grup` — nagłówki `['Zamówienie','Ta zakładka: Palety','Drukuj','Dokumenty','Niebezpieczne']`; Zamówienie = cmds z `group` 2 i 8 (bez `menu`), Drukuj = pozycje `menu` cmd `print`, Dokumenty = pozycje `menu` cmd `docs`, Niebezpieczne = cmds `danger` (`cancel`, `delete`) z `danger: true`.
  - `menuDzialan: bez zakładki brak grupy "Ta zakładka"`; `akcje ukryte pominięte, disabled zachowane`; `duplikaty id raz`.
  - `useDzialaniaZakladki: po odmontowaniu zakładki grupa znika` (render Provider + komponent rejestrujący, potem unmount, menu bez grupy).
- [ ] **Step 2: Run** `npx vitest run src/protrima/modules/orders/dzialania.test.tsx` — Expected: FAIL.
- [ ] **Step 3: Implement** `dzialania.tsx`; w `OrderDetail` dodaj `PrzyciskDzialan` po `{primary}` (w trybie dock i page), owiń treść zakładek w `DzialaniaProvider`. Grupy pomijane, gdy puste.
- [ ] **Step 4: Run** test + `npx vitest run src/protrima/modules/orders` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(protrima): menu Działania w nagłówku zamówienia`.

### Task 3: Zakładka Palety

**Files:**
- Modify: `src/protrima/modules/orders/tabs/Pallets.tsx` (sect-h tools 94-~110; panel palety ~183-~230)
- Test: `src/protrima/modules/orders/tabs/Pallets.test.tsx`

**Interfaces:**
- Consumes: `PasekAkcji`, `PasekZaznaczenia`, `AkcjeRzeczy`, `useDzialaniaZakladki` (Task 1–2).

Rozpiska (ze spec): pasek = `Drukuj wszystkie kartki` · **`Załaduj na auto…`** (`glowna` tylko gdy `unassignedQty === 0`; widoczny przy dzisiejszym warunku: `!closed && pallets.some(p => p.status !== 'shipped' && palletQty(p) > 0)`); Więcej = `Nowa paleta` · `Rozpisz automatycznie` · `Podziel na dostawy…` · `Odłóż na magazyn…`. Zaznaczenie (`marked`) = `Drukuj kartki (N)` · `Przenieś…` · `Podziel na dostawy…` · `Odłóż na magazyn…` (krotko: `Drukuj`, `Przenieś`, `Podziel`, `Na magazyn`), rzeczownik `['paletę','palety','palet']`, ✕ czyści `marked`. Akcje rzeczy „Działania na palecie {no}” pod `dl.kv`: `Przenieś sztuki…` · `Wyjedź z mroźni…` · `Zmień zawartość` · danger `Usuń paletę` — każda z dzisiejszym warunkiem widoczności (`ukryta`). Pasek „Rozpisanie” bez zmian. Rejestracja w menu: wszystkie powyższe akcje paska i zaznaczenia (zaznaczenia `disabled` + `tip: 'Zaznacz palety ptaszkiem'` gdy `marked` puste).

- [ ] **Step 1: Update/write failing tests** w `Pallets.test.tsx`:
  - `pasek: Załaduj na auto ostatni i primary gdy wszystko rozpisane`; `nie primary gdy są nierozpisane sztuki`.
  - `bez zaznaczenia brak paska zaznaczenia; po zaznaczeniu 2 → "Zaznaczono 2 palety" z akcjami`; `✕ odznacza`.
  - `akcje palety: Usuń paletę osobno z klasą danger, pod danymi`.
  - `zamówienie zamknięte: brak Załaduj na auto i Więcej` (spójne z dziś).
  - Istniejące testy szukające starych etykiet („Przenieś palety (2)…”) zaktualizuj do nowych.
- [ ] **Step 2: Run** `npx vitest run src/protrima/modules/orders/tabs/Pallets.test.tsx` — Expected: FAIL na nowych.
- [ ] **Step 3: Implement** — zamień ręczne przyciski na klocki; dialogi (`setDlg`) bez zmian.
- [ ] **Step 4: Run** test + cały katalog `src/protrima` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(protrima): palety — jeden układ akcji`.

### Task 4: Pozostałe zakładki

**Files:**
- Modify: `tabs/Documents.tsx`, `tabs/Shipping.tsx`, `tabs/Lines.tsx`, `tabs/Production.tsx`, `tabs/Kartony.tsx`, `tabs/Coverage.tsx` (rejestracja)
- Test: odpowiednie `*.test.tsx` (Documents, Shipping, Lines, Kartony)

Rozpiska (ze spec):
- Dokumenty → „Dokumenty wydania”: pasek **`Wystaw HDI`**, Więcej = `HDI wstępne (bez skanów)` · `HDI usługowe` (te same `onConfirm(true)` / `onConfirm(true, true)` i ich warunki). „Wszystkie dokumenty”: pasek `Zaznacz wszystkie`/`Odznacz wszystkie`; pasek zaznaczenia (rzeczownik `['dokument','dokumenty','dokumentów']`) = ptaszek salda (gdy `ptaszekSalda(dok)`, jako dziecko po lewej akcji — dodaj prop `dodatki?: React.ReactNode` do `PasekZaznaczenia`) · `Zapisz PDF` · **`Drukuj`** (istniejące `ZapiszZaznaczone`/`DrukujZaznaczone` logiki). Wiersz WZ: `Dopisz pozycję…` bez zmian.
- Wysyłka: pasek `Podział wysyłki…` · **`Wystaw WZ…`**.
- Pozycje: jeden **`Edytuj zamówienie`** (F2), usuń „Dodaj pozycję”.
- Produkcja: `Otwórz plan produkcji` przez `PasekAkcji`.
- Kartony (sekcja w Pokryciu): pasek `Odśwież`; w wierszu `Odłącz` jako ostatni, `btn sm danger`, wyrównany do prawej.
- Każda zakładka z akcjami woła `useDzialaniaZakladki(<nazwa zakładki>, akcje)`.

- [ ] **Step 1: Failing tests:** `Documents: brak paska zaznaczenia bez zaznaczenia; po zaznaczeniu "Zaznaczono 1 dokument" z Drukuj primary`; `Documents: Wystaw HDI primary ostatni, warianty w Więcej`; `Shipping: Wystaw WZ ostatni primary`; `Lines: jeden przycisk Edytuj zamówienie, brak Dodaj pozycję`; `Kartony: Odłącz ostatni w wierszu, danger`. Zaktualizuj stare asercje etykiet.
- [ ] **Step 2: Run** `npx vitest run src/protrima/modules/orders` — Expected: FAIL na nowych.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npx vitest run src/protrima` i tsc PROTRIMA (`node --max-old-space-size=1200 node_modules/typescript/bin/tsc -p <tsconfig.protrima.json z workspace>`) — Expected: PASS, 0 błędów.
- [ ] **Step 5: Commit** `feat(protrima): dokumenty, wysyłka, pozycje, kartony — jeden układ akcji`.

### Task 5: Zrzuty, e2e, wersja

**Files:**
- Modify: `src-tauri/tauri.protrima.conf.json` (0.21.6), `protrima-preview/e2e/*` lub `e2e/*` gdzie szukają starych etykiet (grep „Przenieś palety”, „Dodaj pozycję”, „Wystaw HDI”).

- [ ] **Step 1:** `grep -rn "Przenieś palety\|Dodaj pozycję\|Drukuj kartki (" e2e protrima-preview/e2e` — zaktualizuj selektory.
- [ ] **Step 2:** Zrzuty (środowisko zrzutów: baza `kebab_mes_test_zrzuty_d`, backend :8669, vite :5669, `zrzut.mjs`): każda zakładka z akcjami, szeroko (1500×950, panel powiększony) i wąsko (panel boczny ~520 px); Palety z 2 zaznaczonymi, otwarte „Więcej ▾” i „Działania ▾”. Expected: brak zawijania i ucięć; `data-poziom` w wąskim = `krotki` lub `menu`.
- [ ] **Step 3:** Bump wersji 0.21.6; `npx vitest run src/protrima` — PASS.
- [ ] **Step 4: Commit** `chore(protrima): 0.21.6 — porządek przycisków akcji`.
