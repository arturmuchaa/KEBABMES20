# Karta identyfikowalności dostawy — pełny przepływ

Data: 29.11.2026 · Gałąź: `feat/protrima-karta-pk-20261129` · Wzór zatwierdzony przez właściciela 29.11 (kierunek A, dostawa 11/11): https://claude.ai/artifact/Bb1NGZ6xnNuwHdYgeusoBE

## Po co

Właściciel: „docelowo wszystko będzie szło przez system, więc chcę mieć cały przepływ gotowy, aby było czarno na białym, gdzie co poszło”. Dokument dla inspekcji weterynaryjnej: jedna dostawa (przyjęcie), jej podział na partie surowca i dla każdej partii rozbiór → palety mięsa → masowanie (wsady, przyprawy) → produkcja → odbiorcy, z bilansem masy na każdym etapie.

## Jednostka dokumentu

Dostawa (`receptions.reception_no`). Podział na partie zaczyna się przy przyjęciu, więc dokument zaczyna się tam. Start z dowolnego numeru (partia surowca, partia wyrobu, HDI, WM/WZ) prowadzi do dostaw, z których pochodzi.

## Źródła danych — najpierw zapis docelowy, potem zapis zastępczy

| Etap | Zapis docelowy (hala w systemie) | Zapis zastępczy (dziś) |
|---|---|---|
| Przyjęcie | `receptions`, `raw_batches`, `reception_supplier_batches`, `reception_checks` | — |
| Rozbiór | `deboning_entries` (dzień, kg ćwiartki, kg mięsa), `batch_byproducts` (grzbiety, kości) | suma `kg_backs`/`kg_bones` z wpisów |
| Palety mięsa | `meat_pallets` + `meat_pallet_lots` (lot = partia), `consumed_charge_id` | — |
| Uboczne | linie `wz_documents` z `stock_type='byproduct'` i `batch_no` partii | — |
| Masowanie | `mixing_charges` (wsad: zlecenie, receptura, start/koniec, kg mięsa, woda, kg wyjścia) przez `mixing_charge_pallets.lot_no` albo `meat_pallets.consumed_charge_id`; `mixing_spice_carts` (odważone przyprawy); `seasoned_pallets` (palety mięsa przyprawionego M) | `mixing_sessions` + `mixing_session_lots` + `seasoned_meat` (stary tablet) |
| Przyprawy — dostawa DF | zatwierdzona karta PK dnia produkcji × receptura | „—” (karta niewystawiona) |
| Produkcja | `finished_goods` (dzień, receptura, wyrób, partia `ddmmrr wsad`, szt, kg); powiązanie z masowaniem: wsad partii wyrobu = numer partii M i ta sama receptura | — |
| Odbiorcy | śledzenie do przodu (HDI liczone raz, wydania WM/WZ bez HDI) — per partia wyrobu | — |

Każdy etap ma znacznik źródła: `zapis` albo `brak` (wtedy dokument pisze wprost „brak zapisu”, a strzałka na schemacie jest przerywana).

## Bilans mięsa partii

mięso z/s z rozbioru = do masowania (z zapisu) + w wyrobach bez zapisu masowania (z receptury) + udział we wspólnych wyrobach z innymi partiami (podział po równo, oznaczony jako szacunek) + nierozliczone. Bilans partii M: kg wyjścia z masowania − kg wyrobów z tej partii M = pozostało (końcówka bez zapisu).

## Zasady

- Tylko odczyt. Rozbieżności (nadwyżka frakcji, różnica ważenia do rozbioru, nierozliczone mięso) na czerwono — dokument niczego nie ukrywa.
- Wygląd jak wzór A: logo zakładu, Fira Sans / Archivo (dołączone do programu), cienkie linie, panel sum, schemat w stylu diagramu HACCP; strona 1 = przebieg dostawy, kolejne strony = jedna partia na stronę.
- Repo publiczne: testy na danych fikcyjnych.

## API

`GET /api/sledzenie/karta-dostawy?przyjecie=11/11` → pełna struktura dokumentu; `GET /api/sledzenie/dostawy?typ=&klucz=` → numery dostaw dla startu śledzenia.
