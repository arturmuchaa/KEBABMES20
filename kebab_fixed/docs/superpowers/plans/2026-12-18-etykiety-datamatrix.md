# Etykiety i kartki palet: DataMatrix zamiast QR — plan wdrożenia

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Każdy kod drukowany na etykietach i kartkach palet staje się DataMatrix ECC200 z krótszą treścią (bez `|` tam, gdzie parsery już to przyjmują), w tym samym miejscu na wydruku — większe kwadraciki, szybszy skan DS2278.

**Architecture:** Jeden moduł `src/features/labels/dataMatrix.ts` (treść kodu, rozmiar symbolu, macierz z `bwip-js`, SVG, rysowanie w pdf-lib, pole ZPL `^BX`) i jego odpowiednik w Pythonie `backend/app/utils/kod_etykiety.py` (treść, rozmiar, ZPL, zamiana starego pola `^BQ` po scaleniu szablonu). Każde miejsce druku woła moduł zamiast `qrcode`/`^BQ`. Parsery skanów się nie zmieniają — stare etykiety QR dalej działają.

**Tech Stack:** TypeScript/React (vitest, jsdom), pdf-lib, `bwip-js@4.11.4` (MIT, macierz DataMatrix), `@zxing/library` (tylko testy: dekodowanie), Python/FastAPI (pytest), ZPL II (Zebra GC420t, 203 dpi).

**Spec:** `docs/superpowers/specs/2026-12-18-etykiety-datamatrix-design.md`

## Global Constraints

- Gałąź `feat/etykiety-datamatrix-20261218`, worktree `/opt/kebab/wt-datamatrix` (od prod 6787ac07). Ścieżki niżej względem `kebab_fixed/`.
- Treść na wydruku: `U|<20 hex>` → `U<20 hex>`, `SP|<20 hex>` → `SP<20 hex>`, `SCARTON|<20 hex>` → `SCARTON<20 hex>`. `PAL|<zam>|<nr>` (i `PAL|<zam>|<nr>\r` z kartek) — bez zmian. Wszystko inne — bez zmian.
- Baza danych bez zmian (`finished_units.qr_code` dalej `U|…`). Parsery skanów bez zmian.
- Rozmiar symbolu = najmniejszy kwadrat ECC200, którego pojemność ≥ liczba słów kodowych, licząc 1 słowo na bajt UTF-8 (2 dla bajtu > 127). Tablica (bok → pojemność): 10→3, 12→5, 14→8, 16→12, 18→18, 20→22, 22→30, 24→36, 26→44, 32→62, 36→86, 40→114, 44→144; powyżej — błąd. Ten sam rozmiar wymuszany w `bwip-js` (`columns=n rows=n`) i w ZPL (`^BXN,m,200,n,n`), więc podgląd = wydruk. Wychodzi: `U…`/`SP…` → 20×20, `SCARTON…`/`PAL…` → 22×22.
- Strefa ciszy w obrazach (SVG/PDF): 2 moduły z każdej strony, w obrębie podanego boku (jak dawny margines PNG). W ZPL symbol wypełnia pole, otoczenie zapewnia układ etykiety (jak dotąd przy QR).
- Ślad na wydruku = dokładnie ten sam co dawny QR (pozycja i bok); nie przesuwamy innych elementów etykiet.
- ZPL: dane bez `^`, `~` i znaków sterujących `[\x00-\x1f\x7f]`; format pola: `^FO{x+inset},{y+inset}^BXN,{m},200,{n},{n}^FD{dane}^FS`, `m = max(1, floor(pole/n))`, `inset = max(0, floor((pole − n·m)/2))`. Niedozwolone znaki są usuwane (nie zamieniane na spację).
- Kartki palet, etykiety i podglądy: żadnego `qrcode` w ścieżce druku po zmianie (skaner kamerą `QrScannerModal` zostaje bez zmian).

## Review Focus

1. **Zebra GC420t a wymuszony rozmiar `^BX…,n,n`** — drukarka musi wydrukować symbol, nie pustkę. Nie da się tego sprawdzić testem; strona testowa (Task 2) i próbny wydruk przed wydaniem. Zakaz wydania bez potwierdzenia z hali.
2. **Stare etykiety QR po zmianie** — parsery muszą przyjmować i stary (`U|…`), i nowy (`U…`) zapis. Test akceptacji parserów (Task 1 frontend, Task 6 backend) dla obu form.
3. **Podgląd ≠ wydruk** (CLAUDE.md: „Preview and print must use the same QR margin”) — próbki w podglądach muszą dawać ten sam rozmiar symbolu co prawdziwa sztuka. Test w Task 4: `rozmiarDataMatrix(kodNaEtykiete(SAMPLE_UNIT_QR)) === rozmiarDataMatrix('U' + 20 hex)` i to samo dla `PRZYKLAD.qrCode`.
4. **Kod w PDF obrócony/lustrzany** (pdf-lib liczy y od dołu) — lustrzany DataMatrix się nie czyta. Test argumentów `drawSvgPath` (Task 1) + dekodowanie prawdziwego PDF z pdftoppm (Task 4 krok weryfikacji, Task 7).
5. **CR na końcu kodu kartki palety** — zatwierdza skan jak Enter; musi przetrwać kodowanie. Test dekodowania `PAL|…|12\r` (Task 1) i test treści kartki (Task 5).

---

### Task 1: Moduł DataMatrix (frontend)

**Files:**
- Create: `src/features/labels/dataMatrix.ts`
- Test: `src/features/labels/dataMatrix.test.ts`
- Modify: `package.json`, `package-lock.json`

**Interfaces:**
- Produces (eksporty `src/features/labels/dataMatrix.ts`):
  - `CISZA_DM = 2`
  - `kodNaEtykiete(kod: string): string`
  - `rozmiarDataMatrix(dane: string): number`
  - `macierzDataMatrix(dane: string): { n: number; pixs: number[] }` — wiersz po wierszu, `1` = ciemny, `pixs.length === n*n`
  - `dataMatrixSvg(dane: string): string`
  - `dataMatrixDataUrl(dane: string): string` — `data:image/svg+xml;charset=utf-8,` + `encodeURIComponent(svg)`
  - `dataMatrixZpl(xDots: number, yDots: number, dane: string, poleDots: number): string`
  - `rysujDataMatrixPdf(strona: Pick<PDFPage, 'drawRectangle' | 'drawSvgPath'>, dane: string, x: number, yGora: number, bok: number): void`

- [ ] **Step 1: Zależności.** W worktree: `npm ci`, potem `npm i bwip-js@4.11.4` i `npm i -D @zxing/library`. Import w kodzie: `import bwipjs from 'bwip-js/browser'` (`bwipjs.raw('datamatrix', dane, 'columns=N rows=N')[0]` → `{ pixs, pixx }`).

- [ ] **Step 2: Napisz testy** (`// @vitest-environment node`), stałe: `ID = '6ecfaf91b52e45cb8816'`, `ZAM = '00cfd5a4787a4b7b957f'`.

```ts
it('kodNaEtykiete skraca tylko U|, SP|, SCARTON| z 20 hex', () => {
  expect(kodNaEtykiete(`U|${ID}`)).toBe(`U${ID}`)
  expect(kodNaEtykiete(`SP|${ID}`)).toBe(`SP${ID}`)
  expect(kodNaEtykiete(`SCARTON|${ID}`)).toBe(`SCARTON${ID}`)
  expect(kodNaEtykiete(`PAL|${ZAM}|12\r`)).toBe(`PAL|${ZAM}|12\r`)
  expect(kodNaEtykiete('TEST|a1b2c3d4e5f6a7b8c')).toBe('TEST|a1b2c3d4e5f6a7b8c')
  expect(kodNaEtykiete('U|przyklad')).toBe('U|przyklad')
})
it('nowa treść jest przyjmowana przez skaner MES (stara też)', () => {
  for (const k of [`U|${ID}`, `U${ID}`]) expect(czyKompletnyKodSztuki(k)).toBe(true)
  for (const k of [`SP|${ID}`, `SP${ID}`]) expect(idPaletyMiesa(k)).toBe(ID)
  for (const k of [`SCARTON|${ID}`, `SCARTON${ID}`]) expect(idKartonu(k)).toBe(ID)
  for (const k of [`U${ID}`, `SP${ID}`, `SCARTON${ID}`]) expect(czyKompletnyKod(k)).toBe(true)
})
it('rozmiar: stały dla rodzaju kodu', () => {
  expect(rozmiarDataMatrix(`U${ID}`)).toBe(20)
  expect(rozmiarDataMatrix(`SP${ID}`)).toBe(20)
  expect(rozmiarDataMatrix(`SCARTON${ID}`)).toBe(22)
  expect(rozmiarDataMatrix(`PAL|${ZAM}|12\r`)).toBe(22)
  expect(() => rozmiarDataMatrix('A'.repeat(145))).toThrow()
})
it.each([`U${ID}`, `SP${ID}`, `SCARTON${ID}`, `PAL|${ZAM}|12\r`, `PAL|${ZAM}|7`])(
  'macierz %j dekoduje się do tej samej treści', dane => {
    const { n, pixs } = macierzDataMatrix(dane)
    expect(n).toBe(rozmiarDataMatrix(dane))
    expect(dekoduj(n, pixs)).toBe(dane)   // pomocnik w teście: obraz ×4 px + cisza 2 → @zxing/library DataMatrixReader
  })
it('ZPL: wymuszony rozmiar, wyśrodkowany w polu', () => {
  expect(dataMatrixZpl(100, 200, `U${ID}`, 232)).toBe(`^FO106,206^BXN,11,200,20,20^FDU${ID}^FS`)
  expect(dataMatrixZpl(0, 0, 'U^ab~c\rd', 232)).toBe('^FO2,2^BXN,19,200,12,12^FDUabcd^FS')
  expect(dataMatrixZpl(0, 0, `U${ID}`, 10)).toBe(`^FO0,0^BXN,1,200,20,20^FDU${ID}^FS`)
})
it('SVG: cisza 2 moduły, ostre krawędzie', () => {
  const svg = dataMatrixSvg(`U${ID}`)
  expect(svg).toContain('viewBox="0 0 24 24"')
  expect(svg).toContain('shape-rendering="crispEdges"')
  expect(dataMatrixDataUrl(`U${ID}`).startsWith('data:image/svg+xml;charset=utf-8,')).toBe(true)
})
it('PDF: białe tło pod kodem i ścieżka od górnej krawędzi', () => {
  const strona = { drawRectangle: vi.fn(), drawSvgPath: vi.fn() }
  rysujDataMatrixPdf(strona as never, `U${ID}`, 10, 130, 60)
  expect(strona.drawRectangle).toHaveBeenCalledWith(expect.objectContaining({ x: 10, y: 70, width: 60, height: 60 }))
  expect(strona.drawSvgPath).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ x: 10, y: 130, scale: 60 / 24, borderWidth: 0 }))
})
```

- [ ] **Step 3:** `npx vitest run src/features/labels/dataMatrix.test.ts` → FAIL (brak modułu).

- [ ] **Step 4: Zaimplementuj moduł.** Reguła `kodNaEtykiete`: `/^(U|SP|SCARTON)\|([0-9a-fA-F]{20})$/` → `$1$2`, inaczej bez zmian. `dataMatrixZpl` najpierw czyści dane (Global Constraints), potem liczy rozmiar. Ścieżka SVG/PDF: wspólny wewnętrzny budowniczy — dla każdego wiersza ciągi ciemnych modułów jako `M{x+2} {y+2}h{len}v1h-{len}z`; `N = n + 4`. `rysujDataMatrixPdf`: `drawRectangle({ x, y: yGora - bok, width: bok, height: bok, color: rgb(1,1,1) })`, potem `drawSvgPath(d, { x, y: yGora, scale: bok / N, color: rgb(0,0,0), borderWidth: 0 })` (pdf-lib rysuje ścieżkę od (x, yGora) w dół — sprawdzone dekodowaniem z pdftoppm 18.12).

- [ ] **Step 5:** ten sam test → PASS. Potem `npx vitest run src/features/scan` → PASS (parsery nietknięte).

- [ ] **Step 6: Commit** `feat(etykiety): moduł DataMatrix — treść, rozmiar, SVG, PDF, ZPL`.

### Task 2: Strona testowa dla hali (punkt kontrolny)

**Files:**
- Create: `scripts/kody/strona-testowa.ts` (uruchamiany `npx vite-node`), `scripts/kody/dekoduj.mjs`

**Interfaces:**
- Consumes: wszystkie eksporty z Task 1; `UNIT_QR_OPTIONS`, `CARTON_QR_OPTIONS` (dzisiejszy wygląd QR, do porównania).

- [ ] **Step 1: `dekoduj.mjs <plik.pdf|png> [x y w h]`** — PDF → `pdftoppm -r 300 -png -singlefile`, opcjonalne przycięcie (px), dekodowanie `@zxing/library` `DataMatrixReader` (z `TRY_HARDER`), wypisuje `JSON.stringify(tekst)` albo `NIE ODCZYTANO`. Uwaga: zxing nie znajduje małego DataMatrix na całej stronie A4 — zawsze przycinaj do okolic kodu.

- [ ] **Step 2: `strona-testowa.ts`** zapisuje do katalogu z argumentu: (a) `strona-testowa-A4.pdf` — wiersz „Sztuka, etykieta A4”: dzisiejszy QR 29 mm i 35 mm (`UNIT_QR_OPTIONS`) obok DataMatrix 29, 35, 20, 15 mm z treścią `U` + 20 hex; wiersz „Kartka palety”: QR 60 mm (`CARTON_QR_OPTIONS`) obok DataMatrix 60 i 40 mm z `PAL|<20 hex>|12\r`; pod każdym kodem podpis (rodzaj, mm, treść bez `\r`); (b) `etykieta-testowa-100x150.zpl` — `^XA…^XZ` z nagłówkiem jak w `plan-produkcji/etykiety.ts` (`^CI28`, `^PW812`, `^LL1218`, `^MNY`, `^MTD`, `^LS0`): pary dzisiejszy `^BQN,2,m^FDQA,…` / `dataMatrixZpl` dla m = 8 (29 mm, sztuka), 5 (18 mm, masownia), 3 (dawny projekt Zebry), z podpisami. Identyfikatory fikcyjne.

- [ ] **Step 3: Weryfikacja.** `node scripts/kody/dekoduj.mjs <pdf> <okno wokół DM 29 mm>` → treść `U…`; to samo dla DM 60 mm → `"PAL|…|12\r"`. Opcjonalnie podgląd ZPL w Labelary (tylko fikcyjne dane) — każdy symbol widoczny, nie pusty.

- [ ] **Step 4: Commit** `chore(etykiety): strona testowa QR vs DataMatrix`. Wyślij oba pliki właścicielowi (SendUserFile) z instrukcją: PDF na drukarkę A4 w skali 100 %; ZPL na Zebrę przez Zebra Setup Utilities → Open Printer Tools → Action → Send File. Pytanie: które kody DS2278 łapie od razu, z jakiej odległości.

- [ ] **Step 5: PUNKT KONTROLNY.** Taski 3–6 mogą iść dalej, ale Task 7 (wydanie) czeka na wynik z hali. Jeśli DataMatrix nie czyta się lepiej albo Zebra drukuje pusty symbol — stop i wróć do właściciela.

### Task 3: Etykiety Zebry z PROTRIMA i z hali

**Files:**
- Modify: `src/protrima/modules/etykiety/zpl.ts` (funkcja `blok`, stała `MODULY_QR` do usunięcia), `src/protrima/modules/plan-produkcji/etykiety.ts` (funkcja `qr`, wywołanie w `etykietaSztukiZpl`), `src/features/masownia/mixingLabelZpl.ts` (blok `if (input.palletQr)`), `src/features/magazyn/etykietaWagiZpl.ts` (funkcja `qr`, import `qrcode`)
- Test: `src/protrima/modules/etykiety/zpl.test.ts`, `src/protrima/modules/plan-produkcji/etykiety.test.ts`, `src/features/masownia/mixingLabelZpl.test.ts`, `src/features/magazyn/etykietaWagiZpl.test.ts`
- Bez zmian: `src/features/zebra/composeZpl.ts` — tworzy ZAPISYWANY szablon z `^BQ…[[QR]]`, którego wymaga `label_unit_selection.has_unit_qr`; zamiana następuje przy druku na serwerze (Task 6).

**Interfaces:**
- Consumes: `dataMatrixZpl`, `kodNaEtykiete` (Task 1).

Ślady (pole w dots, pozycja bez zmian):

| Plik | Pole | Treść |
|---|---|---|
| `etykiety/zpl.ts` | `dots(f.qrMm ?? 25, dpi)` | `kodNaEtykiete(wartosc)` |
| `plan-produkcji/etykiety.ts` | `mmToDots(29, dpi)` | `kodNaEtykiete(s.qrCode)` |
| `mixingLabelZpl.ts` | `mmToDots(18, dpi)` | `kodNaEtykiete(input.palletQr)` |
| `etykietaWagiZpl.ts` | `dataMatrixZpl(mm(65), mm(115), …, mm(28))` — 2 mm bieli w dawnej ramce 32 mm od `(mm(63), mm(113))` | `kodNaEtykiete(kod)` |

- [ ] **Step 1: Popraw testy** — w każdym pliku testu zamiast `^BQN…^FDQA,<treść>` oczekuj dokładnego `dataMatrixZpl(…)` dla powyższego pola, np. w `etykiety.test.ts`: `expect(zpl).toContain(dataMatrixZpl(mmToDots(W_MM - M - 40, 203), mmToDots(52, 203), 'U' + id, mmToDots(29, 203)))` i `expect(zpl).not.toContain('^BQ')`. W teście wagi: kod kartonu `SCARTON|<id>` → w ZPL `^FDSCARTON<id>^FS`; kod palety `PAL|<zam>|3` → `^FDPAL|<zam>|3^FS`. Test „nie gorzej niż dotąd”: dla pola `29 * mag` (mag 2…10) moduł DataMatrix ≥ `mag` dla `U…` i `SCARTON…`.

- [ ] **Step 2:** `npx vitest run src/protrima/modules/etykiety src/protrima/modules/plan-produkcji src/features/masownia src/features/magazyn` → FAIL.

- [ ] **Step 3: Podmień generatory** wg tabeli; usuń nieużywane importy (`qrcode` w `etykietaWagiZpl.ts`, `MODULY_QR`).

- [ ] **Step 4:** to samo polecenie → PASS (łącznie z `src/features/zebra` — `composeZpl.test.ts` bez zmian).

- [ ] **Step 5: Commit** `feat(etykiety): Zebra — DataMatrix na etykietach sztuk, masowni i wagi`.

### Task 4: Etykiety A4/PDF i podglądy

**Files:**
- Modify: `src/protrima/modules/etykiety/pdfA4.ts` (pętla pól, `f.kind === 'qr'`), `src/pages/office/LabelPrintPage.tsx` (`buildVectorPdf` — sekcja „QR code”; efekt budujący `map[u.id]`), `src/pages/office/LabelTemplateSetupPage.tsx` (efekt z `SAMPLE_UNIT_QR`), `src/protrima/modules/etykiety/Plotno.tsx` (`qrSrc`), `src/features/labels/unitQr.ts`, `src/protrima/modules/etykiety/model.ts` (`PRZYKLAD.qrCode`)
- Test: `src/protrima/modules/etykiety/pdfA4.test.ts`, `src/pages/office/labelPrintPdf.test.ts`, `src/pages/office/labelTemplateStudio.test.tsx`, `src/pages/office/labelA4History.test.tsx`, `src/features/labels/unitQr.test.ts` (nowy), testy projektora, które sprawdzają `'U|przyklad'`

**Interfaces:**
- Consumes: `rysujDataMatrixPdf`, `dataMatrixDataUrl`, `kodNaEtykiete`, `rozmiarDataMatrix` (Task 1).
- Projektor: nazwa pola w `model.ts` `'Kod QR sztuki'` → `'Kod sztuki (DataMatrix)'`; ostrzeżenie w `PanelPola.tsx` „Kod QR mniejszy niż…” → „Kod mniejszy niż…” (próg `MIN_QR_MM` bez zmian).
- Produces: `SAMPLE_UNIT_QR = 'TESTa1b2c3d4e5f6a7b8c'` (21 bajtów jak `U` + 20 hex, nie da się go wziąć za sztukę); `PRZYKLAD.qrCode = 'U|0123456789abcdef0123'`; `UNIT_QR_OPTIONS` usunięte.

- [ ] **Step 1: Testy.**
  - `unitQr.test.ts`: `rozmiarDataMatrix(kodNaEtykiete(SAMPLE_UNIT_QR)) === rozmiarDataMatrix('U' + '6ecfaf91b52e45cb8816')`; to samo dla `PRZYKLAD.qrCode`; `czyKompletnyKodSztuki(SAMPLE_UNIT_QR) === false`.
  - `pdfA4.test.ts`: `vi.spyOn(PDFPage.prototype, 'drawSvgPath')` — jedno wywołanie na sztukę, `y` = górna krawędź pola (`punktPola(f, t).yPt + bok`), `scale = bok / 24` dla `U…`; brak `embedPng` dla pola kodu.
  - `labelPrintPdf.test.ts`: jak wyżej dla `buildVectorPdf` (górna krawędź = dotychczasowe `yTopEdge`, bok = dotychczasowe `qpt`).
  - Testy stron (`labelTemplateStudio`, `labelA4History`): usuń mock `qrcode`; podgląd `<img>` kodu ma `src === dataMatrixDataUrl(kodNaEtykiete(<qrCode sztuki>))`.

- [ ] **Step 2:** `npx vitest run src/protrima/modules/etykiety src/pages/office src/features/labels` → FAIL.

- [ ] **Step 3: Podmień rysowanie.** PDF: w miejscu `embedPng`+`drawImage` — `rysujDataMatrixPdf(strona, kodNaEtykiete(<qrCode>), x, góra, bok)` z tym samym `x`/bokiem co dotąd. `LabelPrintPage`: mapa `qrMap` zostaje (bramka „wszystkie gotowe” i `<img>` podglądu), ale jej wartości to `dataMatrixDataUrl(kodNaEtykiete(u.qrCode))`, liczone synchronicznie; `buildVectorPdf` rysuje z `unit.qrCode`, nie z obrazka. Sprawdzenie `u.qrCode?.startsWith('U|')` zostaje (to wartość z bazy). Podglądy (`Plotno`, `LabelTemplateSetupPage`) — `dataMatrixDataUrl(kodNaEtykiete(próbka))` przez `useMemo`, bez `import('qrcode')`.

- [ ] **Step 4:** to samo polecenie → PASS.

- [ ] **Step 5: Weryfikacja prawdziwego PDF.** Wygeneruj w teście/skrypcie PDF jednej etykiety A4 z sztuką `U|6ecfaf91b52e45cb8816` (np. `pdfA4` z szablonem testowym), zapisz do scratchpada, `node scripts/kody/dekoduj.mjs <pdf> <okno wokół pola kodu>` → `"U6ecfaf91b52e45cb8816"`.

- [ ] **Step 6: Commit** `feat(etykiety): A4 i podglądy — DataMatrix rysowany wektorowo`.

### Task 5: Kartki palet i etykieta kartonu (HTML)

**Files:**
- Modify: `src/protrima/modules/orders/druk/KartkiPalet.tsx` (`useDrukKartek`), `src/pages/office/PalletLabelsBatchPrintPage.tsx` (efekt `qrByCode`), `src/pages/office/StockCartonLabelPage.tsx` (efekt `qrUrl`), `src/features/labels/cartonQr.ts` (usuń `CARTON_QR_OPTIONS`; `palletQrPayload` bez zmian)
- Test: `src/protrima/modules/orders/druk/KartkiPalet.test.tsx`, `src/pages/office/palletLabelsBatchPrintPage.test.tsx`, `src/pages/office/stockCartonLabelPage.test.tsx`, `src/features/labels/cartonQr.test.ts`, `src/protrima/modules/stock/kartony/Kartony.test.tsx` (jeśli mockuje `qrcode`)

**Interfaces:**
- Consumes: `dataMatrixDataUrl`, `kodNaEtykiete` (Task 1); `palletQrPayload(orderId, palletNo)` → `PAL|<id>|<nr>\r` (bez zmian).

- [ ] **Step 1: Testy.** Kartka palety: `img` kodu ma `src === dataMatrixDataUrl(palletQrPayload(order.id, 3))` (CR w treści). Etykieta kartonu: `src === dataMatrixDataUrl('SCARTON' + id)`. Gotowość druku kartek (`gotowe`) zależy już tylko od dopasowania pisma — kod jest od razu. Usuń mocki `qrcode`. `cartonQr.test.ts`: zostaje test `palletQrPayload`, znikają testy opcji QR.

- [ ] **Step 2:** `npx vitest run src/protrima/modules/orders src/pages/office src/features/labels src/protrima/modules/stock` → FAIL.

- [ ] **Step 3: Podmień generowanie** na synchroniczne `dataMatrixDataUrl(kodNaEtykiete(kod))` (`useMemo`), zachowaj rozmiar slotu 60 mm i istniejące klasy CSS; `image-rendering: pixelated` może zostać (SVG go nie potrzebuje).

- [ ] **Step 4:** to samo polecenie → PASS.

- [ ] **Step 5: Commit** `feat(etykiety): kartki palet i karton — DataMatrix`.

### Task 6: Serwer — szablony Zebry z `[[QR]]` i stary projektant

**Files:**
- Create: `backend/app/utils/kod_etykiety.py`, `backend/tests/test_kod_etykiety.py`
- Modify: `backend/app/services/zebra_designer_service.py` (`design_to_zpl`, element `qr`; `_SAMPLE["QR"]`), `backend/app/services/zebra_labels_service.py` (druk: `blocks = (… merge_zpl(…) …)`), `backend/app/services/label_print_jobs.py` (`render = lambda values: merge_zpl(…)` dla szablonów `zpl`)
- Test: `backend/tests/test_zebra_designer.py`, `backend/tests/test_label_reprints.py`, `backend/tests/test_label_print_jobs_db.py`
- Bez zmian: `label_unit_selection.has_unit_qr` (zapisany szablon dalej ma `^BQ…[[QR]]`; zamiana jest po scaleniu), `unique_unit_qrs` (sprawdza `qr_code` z bazy).

**Interfaces:**
- Produces (`app/utils/kod_etykiety.py`): `kod_na_etykiete(kod: str) -> str`, `rozmiar_datamatrix(dane: str) -> int`, `datamatrix_zpl(x: int, y: int, dane: str, pole_dots: int) -> str`, `qr_na_datamatrix(zpl: str) -> str` — reguły identyczne z Task 1 (Global Constraints).

- [ ] **Step 1: Testy** (`test_kod_etykiety.py`, czyste, bez bazy):

```python
ID = "6ecfaf91b52e45cb8816"
def test_zgodnosc_z_frontendem():
    assert datamatrix_zpl(100, 200, f"U{ID}", 232) == f"^FO106,206^BXN,11,200,20,20^FDU{ID}^FS"
def test_kod_na_etykiete():
    assert kod_na_etykiete(f"U|{ID}") == f"U{ID}"
    assert kod_na_etykiete(f"PAL|{ID}|3") == f"PAL|{ID}|3"
def test_parsery_przyjmuja_nowa_tresc():
    assert parse_unit_qr(kod_na_etykiete(f"U|{ID}")) == ID
    assert seasoned_pallets_service.parse_code(kod_na_etykiete(f"SP|{ID}")) == ID
    assert dispatches_service._parse_stock_carton(kod_na_etykiete(f"SCARTON|{ID}")) == ID
def test_qr_na_datamatrix_po_scaleniu():
    zpl = f"^XA\n^FO50,60^BQN,2,4^FDQA,U|{ID}^FS\n^FO10,10^A0N,30,30^FDPARTIA^FS\n^XZ"
    assert qr_na_datamatrix(zpl) == f"^XA\n^FO58,68^BXN,5,200,20,20^FDU{ID}^FS\n^FO10,10^A0N,30,30^FDPARTIA^FS\n^XZ"
def test_qr_z_ft_zostaje():
    zpl = f"^FT50,60^BQN,2,4^FDQA,U|{ID}^FS"
    assert qr_na_datamatrix(zpl) == zpl
```

W `test_zebra_designer.py`: element `{type:'qr', mag:4, value:'[[QR]]'}` z `QR = 'U|'+ID` → wynik zawiera `^BXN,5,200,20,20^FDU{ID}^FS`, nie zawiera `^BQ`. `_SAMPLE["QR"] = "TESTa1b2c3d4e5f6a7b8c"`. Dostosuj istniejące asercje `^BQ` w `test_label_reprints.py` / `test_label_print_jobs_db.py` (nowe zadania druku → `^BX`; zapisane historyczne ładunki dodruku — bez zmian).

- [ ] **Step 2:** `cd backend && python3 -m pytest -q tests/test_kod_etykiety.py tests/test_zebra_designer.py tests/test_label_reprints.py` → FAIL.

- [ ] **Step 3: Zaimplementuj** `kod_etykiety.py`; `qr_na_datamatrix` zamienia wyłącznie pola `^FO(x),(y)^BQ[NRIB],2,(mag)[^^]*^FD[HQML]A,(dane)^FS` na `datamatrix_zpl(x, y, kod_na_etykiete(dane), 29 * mag)` (29 = moduły dawnego QR sztuki — ten sam ślad); `^FT` i inne pola bez zmian. `design_to_zpl`: element `qr` → `datamatrix_zpl(x, y, kod_na_etykiete(data), 29 * mag)`. Druk szablonów `zpl`: `qr_na_datamatrix(merge_zpl(...))` w obu ścieżkach.

- [ ] **Step 4:** to samo polecenie → PASS; potem testy DB etykiet na osobnej bazie: `TEST_DATABASE_URL=postgresql://postgres:p@localhost:55437/kebab_mes_test_datamatrix python3 -m pytest -q tests/test_label_print_jobs_db.py` → PASS (nigdy dwa przebiegi pytest naraz — brak pamięci).

- [ ] **Step 5: Commit** `feat(etykiety): serwer — DataMatrix w szablonach Zebry i projektancie`.

### Task 7: Weryfikacja całości, wersje, zrzuty

**Files:**
- Modify: `src-tauri/tauri.protrima.conf.json` (0.21.0 → 0.21.1), `src-tauri/tauri.magazyn.conf.json` (1.0.29 → 1.0.30), `src-tauri/tauri.masowanie.conf.json` (1.1.7 → 1.1.8); inne aplikacje hali tylko, jeśli krok 3 pokaże w ich paczce `BXN`.

- [ ] **Step 1:** `grep -rn "from 'qrcode'\|import('qrcode')\|\^BQ" src --include=*.ts --include=*.tsx | grep -v "\.test\.\|composeZpl\|QrScannerModal"` → pusto.
- [ ] **Step 2:** `npx tsc --noEmit` (osobno, 4 GB RAM) → 0 błędów; `npx vitest run` → wszystko PASS; pełny `pytest` przez `setsid nohup` z `TEST_DATABASE_URL` na `kebab_mes_test_datamatrix` → PASS (znany czerwony test tempa — odnotować, nie naprawiać).
- [ ] **Step 3:** `npm run build`; `grep -l "BXN" dist/assets/*.js` → wypisz, które wejścia (protrima, magazyn, masowanie, produkcja, index) mają nowy kod; podbij wersje odpowiadających aplikacji.
- [ ] **Step 4: Zrzuty do akceptacji** (Playwright na lokalnym stosie zrzutów): podgląd projektora etykiet, okno druku kartek palet, etykieta kartonu, podgląd etykiety A4 klienta. Opublikuj jako artefakt, czekaj na akceptację właściciela.
- [ ] **Step 5: Commit** `chore(etykiety): PROTRIMA 0.21.1, magazyn 1.0.30, masowanie 1.1.8 — DataMatrix`.
- [ ] **Step 6:** Wydanie TYLKO po: wyniku strony testowej z hali (Task 2), akceptacji zrzutów i zgodzie właściciela na wdrożenie — przez SSH na Falkenstein wg pamięci „deploy-sh-gotchas” (kopia bazy, diff prod vs repo, `deploy.sh`, `smoke.sh`), potem buildy aplikacji (≤ 3 tagi naraz).
