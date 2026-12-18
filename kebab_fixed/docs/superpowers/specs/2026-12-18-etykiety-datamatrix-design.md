# Etykiety: DataMatrix zamiast QR (krótki projekt)

Data: 18.12.2026 · gałąź `feat/etykiety-datamatrix-20261218` (od prod 6787ac07)

## Po co

Skaner DS2278 źle czyta **małe kody na etykietach** (sztuki kebaba, palety
mięsa, ważenie, kartony). Ma czytać za pierwszym razem i szybko — na produkcji
i przy pakowaniu. Kartki palet czytają się dobrze, ale też przechodzą na
DataMatrix — jeden system kodów w całym zakładzie (decyzja 18.12).

## Cele / nie-cele

- Cel: na tej samej powierzchni etykiety kod z wyraźnie większymi kwadracikami.
- Cel: stare, wydrukowane już etykiety z QR dalej się skanują.
- Nie-cel: skanowanie telefonem (zakład używa tylko skanera — decyzja 18.12).
- Nie-cel: nowe numery w bazie (to była opcja B, odrzucona).

## Podejścia (wybrane: A)

- **A — ta sama treść, DataMatrix ECC200, bez `|`** ← wybrane 18.12.
  `U|<20 hex>` → `U<20 hex>` itd. Dziś QR sztuki na etykiecie A4 to 33×33
  (poziom H), na Zebrze 29×29; DataMatrix z tą treścią ma ok. 18×18–20×20,
  więc kwadraciki ~1,7–1,9× większe. Bez zmian w bazie: backend i tablety już
  dziś przyjmują kody bez separatora (`unit_codes.parse_unit_qr`,
  `seasoned_pallets_service.parse_code`, `dispatches_service._SCARTON_LUZNY`,
  `src/features/scan/skanKodu.ts`).
- B — krótki numer (`U00012345`) + DataMatrix 12×12: największy zysk, ale
  nowe kolumny, backfill i zmiana wszystkich miejsc skanu. Odrzucone.
- C — krótki numer w QR (21×21): sens tylko przy telefonach. Odrzucone.

## Co się zmienia

Treść kodu na etykiecie (jedna funkcja `kodNaEtykiete`):

| Etykieta | Dziś | Po zmianie |
|---|---|---|
| sztuka kebaba | `U\|<id>` QR | `U<id>` DataMatrix |
| paleta mięsa (masownia) | `SP\|<id>` QR | `SP<id>` DataMatrix |
| karton magazynowy | `SCARTON\|<id>` QR | `SCARTON<id>` DataMatrix |
| ważenie w mroźni — paleta zamówienia | `PAL\|<zam>\|<nr>` QR | ta sama treść, DataMatrix |
| kartka palety A4 | `PAL\|<zam>\|<nr>\r` QR 60 mm | ta sama treść (z CR), DataMatrix 60 mm |

`PAL` zachowuje `|` i końcowe CR: parser palety (backend i aplikacje hali)
wymaga separatora między numerem zamówienia a numerem palety, a CR zatwierdza
skan jak Enter. Zmiana treści wymagałaby wydania wszystkich aplikacji hali
PRZED drukiem pierwszej nowej kartki — nie warto. DataMatrix koduje CR.

Miejsca druku:
1. Sztuka: szablony A4 klientów (`LabelPrintPage`, podgląd w
   `LabelTemplateSetupPage`), projektor PROTRIMA (`etykiety/zpl.ts`,
   `etykiety/pdfA4.ts`, podgląd `Plotno.tsx`), wbudowana 100×150
   (`plan-produkcji/etykiety.ts`), szablony Zebry z `[[QR]]`
   (`zebra/composeZpl.ts`, `zebra_designer_service.py`, sprawdzenie
   `label_unit_selection.py` — ma uznawać też pole DataMatrix), dodruk
   (`UnitReprintModal`).
2. Masownia: `masownia/mixingLabelZpl.ts`.
3. Mroźnia: `magazyn/etykietaWagiZpl.ts`.
4. Karton: `StockCartonLabelPage`.
5. Kartki palet: `protrima/modules/orders/druk/KartkiPalet.tsx`,
   `PalletLabelsBatchPrintPage` (stary MES); stała `CARTON_QR_OPTIONS`
   w `features/labels/cartonQr.ts`.

Druk:
- Zebra: natywne `^BX…,200` (drukarka rysuje kod sama — ostre krawędzie).
  Wielkość kwadracika = całe dots, dobrana tak, by kod wypełnił to samo pole
  co dziś QR, ze strefą ciszy 2 moduły.
- A4 / PDF: obraz DataMatrix z biblioteki `bwip-js` (MIT), całe piksele na
  moduł, bez wygładzania.
- Pole w szablonie dalej nazywa się „QR” w danych (`kind: 'qr'`, `[[QR]]`) —
  zmienia się tylko to, co się drukuje; podpis w projektorze: „Kod (DataMatrix)”.

## Kolejność

1. **Strona testowa** (najpierw): A4 + etykieta Zebry z tą samą treścią jako
   dzisiejszy QR i jako DataMatrix w kilku rozmiarach. Skan DS2278 na hali →
   potwierdzenie, że DataMatrix czyta się lepiej. Dopiero potem przełączenie.
2. Przełączenie wszystkich miejsc druku z listy.
3. Wydanie: serwer + web (tablety) + PROTRIMA + aplikacje hali z drukiem
   (magazyn, masowanie). Zrzuty i próbny wydruk przed wdrożeniem.

## Moje decyzje (do sprawdzenia)

- Bez przełącznika QR/DataMatrix w ustawieniach — test z kroku 1 zastępuje
  go; powrót = poprzednia wersja.
- Wielkość liter identyfikatora bez zmian (parsery i tak ignorują wielkość).
- Skaner kamerą (`QrScannerModal`) bez zmian — czyta stare QR, DataMatrix
  nie jest mu potrzebny.

## Ryzyka

- DS2278 ma DataMatrix włączony fabrycznie; jeśli ktoś go wyłączył —
  wyjdzie na stronie testowej (wtedy kod ustawień ze skanera).
- Szablony Zebry zapisane w bazie (np. Vatan) mają pole `^BQ…^FDQA,[[QR]]`.
  Przy druku, PO scaleniu wartości, pole zamieniamy na `^BX` (ta sama pozycja,
  większy moduł). Zapisany szablon zostaje z `^BQ`, więc sprawdzenie
  `label_unit_selection.has_unit_qr` bez zmian, a `unique_unit_qrs` dalej
  sprawdza `qr_code` z bazy (`U|…`), nie treść druku.
