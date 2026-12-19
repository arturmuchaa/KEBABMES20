# Śledzenie partii wstecz i do przodu w PROTRIMA

Data: 29.11.2026 · Gałąź: `feat/protrima-karta-pk-20261129` (krok 2 z 3; krok 1 = Karta PK, krok 3 = Wycofanie z rynku)

## Po co

Właściciel: „musi być od A do Z, wstecz i do przodu, zgodnie z rozporządzeniem UE, zasadami inspekcji weterynaryjnej i moim HACCP”. Rozporządzenie 178/2002 art. 18 i 931/2011 wymagają, żeby zakład w każdej chwili wskazał: od kogo dostał surowiec (krok wstecz) i komu wysłał wyrób (krok do przodu), z ilościami, partiami i datami. Instrukcja 2.6 (identyfikacja) opisuje łańcuch: numer przyjęcia (N/MM, DF/N/MM) → rozbiór → produkcja PK → numer partii wyrobu → WZ/HDI. Instrukcja 2.7 (wycofanie) potrzebuje z tego: ilość wyprodukowanej partii, miejsca sprzedaży, stany magazynowe — i testu wycofania w ≤ 4 godziny. Ten moduł ma odpowiadać na takie pytanie w kilka sekund.

Właściciel 29.11: „nie kombinujmy … zrób kartę i śledzenie i resztę” — projekt bez dalszych pytań; decyzje poniżej są decyzjami projektanta.

## Jak naprawdę płyną dane (kopia produkcji 29.11)

- **Surowiec**: `receptions` (nr `42/11`, dostawca, dokument) ← `raw_batches` (wsad `743`, materiał) ← `reception_supplier_batches` (partie dostawcy, data uboju, kg). Rozbiór: `deboning_entries` (5 996 wpisów, `raw_batch_id`, kg mięsa, data, pracownik).
- **Wyrób**: `finished_goods` z partią `ddmmrr wsad` (wsad = partia surowca, czasem `723/728`), `qty`, `qty_available` (w mroźni), receptura, klient.
- **Wysyłka**: `hdi_documents.items[].batches[]` = `{partia, qty, termin}` — każde z 223 HDI ma partie (status `wstepny` = wystawione; `anulowany` pomijamy). `wz_documents` typu WM ma w liniach `batch_no` i `stock_id` (= id `finished_goods`); WZ sprzedażowe zwykle bez partii. Klient: `hdi_documents.order_id` → `client_orders.client_id` → `clients` (adres, telefon, e-mail, osoba kontaktowa).
- **Przyprawy i opakowania**: tylko przez zatwierdzone karty PK (krok 1): `production_card_allocations` → karta (dzień × receptura) → wyroby.

Masowanie z tabletu i plan produkcji są dziś prawie puste, więc łańcuch idzie przez numer partii wyrobu — ten sam, który stoi na etykiecie i HDI. Gdy hala zacznie prowadzić masowanie (nowe HMI), dojdzie on jako dodatkowe ogniwo bez zmiany ekranu.

## Co zbudować

### Wyszukiwanie (jedno pole)

Wpisujesz cokolwiek z dokumentów, program rozpoznaje rodzaj:

| Wpis | Rodzaj | Źródło |
|---|---|---|
| `271126 743`, `201126 723/728` | partia wyrobu | `finished_goods.batch_no` |
| `743` | partia surowca (wsad) | `raw_batches.internal_batch_no` |
| `42/11` | przyjęcie surowca | `receptions.reception_no` |
| `113695`, `241126-01` | partia dostawcy | `reception_supplier_batches.supplier_batch_no` |
| `DF/3/11` | dostawa przypraw/opakowań | `ingredient_receptions.reception_no` |
| `PK/2/11/26` | karta realizacji produkcji | `production_cards.card_no` |
| `52/11/26` | HDI | `hdi_documents.number` |
| `WM/46/11/26`, `WZ/57/11/26` | dokument wydania | `wz_documents.number` |

Kilka trafień (np. `743` jako wsad i jako fragment partii dostawcy) → lista do wyboru. Brak trafień → komunikat, co sprawdzono.

### Wynik: trzy kolumny i bilans

```
WSTECZ (skąd)              │ PARTIA                │ DO PRZODU (dokąd)
przyjęcie 42/11 26.11      │ 271126 743            │ HDI 52/11/26 · VATAN · 27.11 · 104 szt
PS INWEST · partie …       │ VATAN · 104 szt       │ WM/…  (gdy jest)
rozbiór 26.11: 3 200 kg    │ 2 220 kg · TPS …      │ w mroźni: 0 szt
karta PK/2/11/26 →         │                       │
  BERG SERHAT DF/5/10 …    │                       │
──────────────────────────────────────────────────────────────────────
BILANS: wyprodukowano 104 szt / 2 220 kg = na HDI 104 szt + w mroźni 0 szt · różnica 0
```

- **Wstecz** od partii wyrobu / HDI / WM / karty: wsady → przyjęcie, dostawca, partie dostawcy, data uboju, rozbiór (dni, kg mięsa); karta PK dnia × receptury: numer, status, dostawy DF każdej przyprawy i opakowania (z zatwierdzonej karty; dla niezatwierdzonej „karta niezatwierdzona”).
- **Do przodu** od przyjęcia / partii surowca / partii dostawcy / DF / karty: wszystkie partie wyrobu z tym wsadem (albo z kart, które wzięły tę dostawę DF) → dla każdej: wyprodukowano, w mroźni, dokumenty HDI (klient, data, szt, kg = szt × kg/szt pozycji) i WM; zestawienie po klientach (do wycofania: kto, ile, kontakt).
- **Bilans** (wymóg 2.7: „czy firma jest w stanie się rozliczyć z ilości”): wyprodukowano = na HDI + w mroźni + różnica; różnica ≠ 0 na żółto z wyjaśnieniem (np. wyrób wydany bez HDI albo HDI na partię spoza systemu).
- Czas odpowiedzi pokazany na ekranie („odpowiedź w 0,4 s”) — wspiera test wycofania (≤ 4 h).

### Raport identyfikowalności (A4)

Wydruk dla PLW: nagłówek zakładu z WNI, czego szukano, data i godzina, kto; sekcje wstecz / do przodu / bilans / klienci z adresem i telefonem. Ten sam układ dokumentu co karta PK.

## Zasady

- **HDI liczone raz** (sprawdzone na kopii produkcji): w jednym zamówieniu HDI `fv` to wariant do faktury tych samych sztuk co HDI `calosc` — liczony tylko, gdy całości brak. Ponownie wystawione HDI bez anulowania starego: każdy załadunek (`loading_id`) liczy się osobno (najnowsze HDI danego załadunku), HDI bez załadunku liczy się tylko, gdy zamówienie nie ma HDI z załadunkiem (wtedy najnowsze). Pominięte dokumenty zostają na liście z powodem („wariant do faktury”, „zastąpione przez 50/11/26”).
- **Bilans** = wyprodukowano = wysłano (`qty_shipped`) + w mroźni (`qty_available`) — na produkcji zawsze się zgadza. HDI porównujemy osobno: więcej na HDI niż wysłano = towar z HDI czeka w mroźni; mniej = wydano bez HDI.
- **Odbiorcy bez HDI**: wydania WM/WZ, których nie pokrywa liczone HDI tego zamówienia i partii (także WZ ręczne), dopisujemy do klientów z oznaczeniem „bez HDI” — przy wycofaniu muszą być na liście. Kopia 29.11: 12 partii listopada, 342 szt wydane bez ważnego HDI (np. `051126 683`: WM/17/11/26 OKAYTEKIN 120 szt, HDI 19/11/26 anulowane i niewystawione ponownie).

- Tylko odczyt — moduł niczego nie zmienia.
- Dokumenty anulowane pomijamy; HDI `wstepny` liczymy (tak wychodzą do klienta).
- Partie porównujemy dokładnie po wsadzie (`743` nie łapie `1743`): wsady z `split_part(batch_no,' ',2)` dzielone po `/`.
- Repo publiczne: testy na danych fikcyjnych.

## Rozważone sposoby

| Sposób | Dlaczego tak / nie |
|---|---|
| **Nowy serwis `sledzenie` na prawdziwym łańcuchu (wybrany)** | Opiera się na tym, co zakład naprawdę zapisuje (partia wyrobu, HDI, karty PK). |
| Ekran na istniejącym `traceability_service` | Stary serwis idzie przez masowanie (`seasoned_meat`, `mixing_*`), które na produkcji jest puste — wynik byłby pusty albo mylący. |
| Grafowa wizualizacja drzewa | Ładna, ale trudniejsza do czytania i druku niż trzy kolumny z bilansem; kontrola chce listy i liczb. |

## API

- `GET /api/sledzenie/szukaj?q=` → `[{typ, klucz, opis}]`
- `GET /api/sledzenie/{typ}/{klucz}` → `{start, wstecz, do_przodu, bilans, klienci, czas_ms}`

## Testy

- Rozpoznawanie wpisów (czyste funkcje).
- Wstecz i do przodu na danych fikcyjnych: wsad w dwóch partiach wyrobu, partia `a/b`, HDI anulowane pominięte, DF przez zatwierdzoną kartę, `743` ≠ `1743`, bilans z różnicą.
- Sprawdzenie na kopii produkcji: partia `271126 743` → przyjęcie 42/11 → HDI 52/11/26 VATAN 104 szt.
