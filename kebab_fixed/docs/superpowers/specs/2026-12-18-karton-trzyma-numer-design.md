# Karton trzyma numer przy przenoszeniu (część A) — projekt

Data: 18.12.2026 · Gałąź: `feat/karton-trzyma-numer-20261218` (z wydania 9696c763)
Zgłoszenie właściciela 18.12 — część A z czterech (A: numer kartonu, B: wysłane palety
w zakończonym zamówieniu, C: WZ z saldem albo bez, D: podział i rotacja).

## Po co

Karton spakowany i zważony, przeniesiony z biura do innego zamówienia, dostaje dziś nowy
numer. Fizyczny karton ma starą kartkę, więc gubi się w mroźni, trzeba przeklejać kartki
i ważyć od nowa, a przy pełnej mroźni nie da się do kartonu dojść.

Dane z produkcji (logi od 27.11, baza 18.12):

- „Przenieś sztuki” (`biuro_zamowienia_service.przenies_sztuki`) **zawsze** zakłada nowy
  karton (`next_seq('carton_seq')`) i zostawia źródło z 0 szt. Użyte 11 razy od 30.11,
  prawie zawsze na cały karton (np. 000995 → 001069 → 001070 przy powrocie).
- „Przenieś palety” (`order_pallet_move_service`) zachowała numery kartonów przy każdym
  zapisanym użyciu (YALCIN 27.11, TRUVA 9.12).
- **Łańcuch kartonów-widm**: stara kartka wskazuje pusty karton źródłowy → magazyn go
  skanuje na auto → kiosk ukrywa puste palety (poprawka 30.11), a `finalize_loading`
  porównuje `expected_ids` z WSZYSTKIMI paletami na aucie → 409 „Zawartość auta zmieniła
  się” przy każdej próbie; kurs zamyka dopiero biuro (bez `expected_ids`). Dowód: ISSA
  Z/6/11/26, 4.12, karton 001002. Widma: 000951, 001002, 001013, 001027 (wydane, 0 szt.),
  001014 (SIDLO-MEPA, w mroźni, 0 szt.; towar żyje jako 001038 w SIDLO-MEPA/Z/2/12/26).

## Cele

1. Przeniesienie CAŁEJ zawartości kartonu przenosi ten sam karton: id, numer kartonu,
   status, miejsce w mroźni i ważne ważenie zostają; stara kartka skanuje się dalej.
2. Nigdy nie powstaje karton z 0 szt.
3. Skan pustego kartonu jest odrzucany z informacją, gdzie są jego sztuki.
4. Kiosk i serwer liczą zawartość auta tak samo — koniec wiecznej odmowy zakończenia.
5. Inna tuleja niż w zamówieniu = wyraźne pytanie „tuleje się różnią — przypisać czy nie”
   (reguła właściciela 18.12, obowiązuje też w części D).

## Poza zakresem

- Podział zamówienia, „na magazyn”, nowe zamówienie z okna, kiosk przy niepełnym
  załadunku, luźniejsze łączenie kartonów magazynowych — część D.
- Widok wysłanych palet (B), saldo na WZ (C).
- Kartony magazynowe (`stock_cartons`) — ich przypinanie już zachowuje numer.

## Podejścia

1. **„Przenieś sztuki” sama rozpoznaje cały karton — WYBRANE (rekomendacja; właściciel
   zaakceptował kolejność prac i dopisał regułę tulei, wariant do potwierdzenia razem
   z tym projektem).** To samo okno, do którego biuro jest przyzwyczajone (logi). Wszystkie
   sztuki → przenosi się karton; część sztuk → przeniesiona część dostaje nowy karton
   (fizycznie to nowe pudło), źródło trzyma numer i resztę.
2. Osobny przycisk „Przenieś cały karton” — odrzucone: dodatkowy wybór, a biuro i tak
   sięga po „Przenieś sztuki”.
3. Numer zostaje także przy części sztuk — odrzucone: dwa fizyczne pudła z jednym numerem.

## Jak to działa

### Serwer: `przenies_sztuki`

- **Cały karton** (każda pozycja kartonu w `items` z pełną ilością): zamiast nowego kartonu
  przepięcie tego samego wiersza `order_pallets`, jak w `order_pallet_move_service`:
  - `order_id` → zamówienie docelowe; `pallet_no` zostaje, jeśli w celu wolny, inaczej
    następny wolny (numer kartonu nie zmienia się nigdy);
  - `pallet_label_aliases` (stara kartka `PAL|<źródło>|<nr>` → nowy adres);
  - pozycje kartonu (`order_pallet_items.order_line_id`) → pozycje docelowe wybrane
    w oknie (istniejąca / nowa / zmiana tulei — jak dziś);
  - status, `cold_storage_at`, miejsce w mroźni **zostają**; ważenie **zostaje ważne**
    (zawartość ta sama), `cold_storage_weighings.order_no` → numer docelowy;
  - `finished_units.order_id` → cel (dzięki temu karton ze sztukami QR też da się
    przenieść — dziś odmowa „przenieś je na pakowaniu”);
  - wyrób gotowy przestemplowany jak dziś (`przestempluj_wyrob_cx`), źródło „zmniejsz”
    albo „dorób” jak dziś;
  - inny klient dozwolony (jak dziś w „Przenieś sztuki”); odpowiedź mówi, że kartka ma
    starego odbiorcę → okno podpowiada wydruk kartki (ten sam numer, nowy odbiorca).
- **Część sztuk**: jak dziś (nowy karton dla przeniesionej części; źródło traci ważenie
  i wyjeżdża z mroźni, bo zawartość się zmieniła), ale źródło nigdy nie zostaje puste —
  pełna ilość wszystkich pozycji zawsze idzie ścieżką „cały karton”.
- Blokady jak dziś: karton na aucie/wydany, dokumenty, zakończone zamówienie, limity
  rozpisu i rezerwacji.

### Tuleja (reguła właściciela)

Gdy pozycja docelowa ma inną tuleję niż karton, okno pokazuje wyraźny blok zamiast małego
pola wyboru:

```
⚠ Tuleje się różnią
  W kartonie: METAL 60CM · W zamówieniu ISSA Z/1/12/26: METAL 55CM
  ( ) Tak, przypisz — w zamówieniu zostanie METAL 60CM (tak jak w kartonie)
  ( ) Nie — dopisz jako nową pozycję
```

Bez odpowiedzi przycisk „Przenieś” jest nieaktywny. Decyzja budowniczego (moja): gdy karton
pokrywa tylko część ilości pozycji docelowej, „Tak” rozdziela pozycję — sztuki z kartonu
dostają tuleję kartonu, reszta zostaje z zamówioną; dziś zmiana tulei przestawia całą
pozycję, co dla pozostałych sztuk byłoby nieprawdą.

### Skan i zakończenie załadunku

- Skan kartonu bez sztuk (`order_pallet_items` z qty > 0 brak) do załadunku/mroźni →
  odmowa z komunikatem: „Karton 001014 jest pusty — jego sztuki są w kartonie 001038
  (SIDLO-MEPA/Z/2/12/26). Zeskanuj właściwą kartkę albo wydrukuj nową.” (cel z notatki
  „z kartonu …” albo z logu; gdy nieznany — sama informacja „pusty”).
- `finalize_loading`: porównanie `expected_ids` pomija puste palety, tak jak lista kiosku.
- Wszystko po stronie serwera — kiosk magazynu nie potrzebuje nowej wersji.

### Sprzątanie danych (za zgodą, przy wdrożeniu)

- 000951, 001002, 001013, 001027: zostają w historii (wydane, 0 szt.), ukryte jak dziś.
- 001014 / 001038 (SIDLO-MEPA): po potwierdzeniu przez właściciela, jaka kartka wisi na
  fizycznym kartonie — przywrócenie numeru 001014 prawdziwemu kartonowi (stan mroźni
  z widma) i usunięcie widma; bez potwierdzenia nic nie ruszamy.

## Wydanie

Serwer + PROTRIMA (okno przenoszenia). Hala bez zmian. Testy: przeniesienie całego kartonu
(numer, mroźnia, ważenie, alias, QR, inny klient), części (źródło trzyma numer), tuleja
(tak / nie / rozdział pozycji), skan pustego kartonu, `finalize_loading` z pustą paletą
na aucie (RED dziś → GREEN). Zrzuty okna do akceptacji przed wdrożeniem.
