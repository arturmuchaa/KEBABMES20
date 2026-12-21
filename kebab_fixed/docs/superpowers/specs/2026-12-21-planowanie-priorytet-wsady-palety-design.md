# Planowanie: priorytet zamówień, pełne wsady masowania, produkcja klientami i paletami

Zaakceptowane przez właściciela 21.12.2026.

## Po co
Automatyczne planowanie bierze dziś zamówienia wyłącznie wg daty wyjazdu, masowanie planuje
na dokładne kg (np. 611 kg), a szkic produkcji tnie zamówienia ułamkami, więc paleta potrafi
wyjść 10×40 jednego dnia i 10×40 drugiego — magazyn nie może wtedy od razu zamknąć i zważyć
kartonu. Właściciel chce: ustawić priorytet przy zamówieniu (np. MEGA DÖNER najwyższy),
masować pełnymi wsadami i produkować klientami i całymi paletami.

## Ustalenia właściciela
- Priorytet przy zamówieniu: Normalny / Wysoki / Najwyższy. Zamówienie o wyższym priorytecie
  planowane pierwsze, ALE tylko na tyle, by zamówienia z wcześniejszym wyjazdem dalej zdążyły
  (wariant A). Gdy przez priorytet ktoś nie zdąży — ostrzeżenie z nazwą zamówienia.
- Masownice: 2 × 200 kg i 1 × 600 kg wsadu, ok. 1000 kg/h. Wsad = kg SAMEGO MIĘSA.
  Masowanie receptury na dzień zawsze w wielokrotności 200 kg mięsa; widoczny rozkład na wsady
  (np. „800 kg = 1 × 600 + 1 × 200”).
- Zaokrąglanie w górę (611 → 800); nadwyżka przyprawionego idzie na następne zamówienia tej
  receptury. Gdy przez 3 dni (ważność przyprawionego) nie ma na nią zamówienia — w dół, a
  brakujące kg dorabia następne masowanie.
- Produkcja w ciągu dnia: najpierw wszystkie białe, klient po kliencie, potem wszystkie żółte,
  klient po kliencie (wariant 1). Kolejność klientów: priorytet, potem wcześniejszy wyjazd.
  Masowanie w ciągu dnia też: białe, potem żółte.
- Żółte (KIRMIZI/RED) ma większy priorytet przy rozdzielaniu dni, bo idzie go więcej — chyba że
  zamówienia mówią inaczej.
- Dzień dzielony tylko na granicy palet z rozpisu biura. Paleta, która nie mieści się w celu
  8000 kg: do 9000 kg albo w całości na następny dzień — to, przy którym zamówienie zdąży.
  Bez rozpisu palet — całe pozycje zamówienia razem. Podział palety tylko, gdy inaczej nie zdąży,
  z ostrzeżeniem „paleta P3 podzielona na 2 dni”.
- Bez zmian: przycisk szkicu, ręczne poprawki, PILNE. Wydanie PROTRIMA 0.27.0 + serwer, hala bez zmian.

## Podejścia
Jedno sensowne: rozbudować istniejące planowanie (`planowanie/przydzial.py`, `potrzeby()`,
`utworz_szkic()`). Pisanie planisty od nowa (solver) odrzucone — kalendarz, cele, terminy, bilans
mięsa i szkice już działają i są przetestowane.

## Decyzje wykonawcy (do sprawdzenia)
- Priorytet = kolumna `client_orders.priorytet SMALLINT` 0/1/2, osobny PATCH (edycja zamówienia
  się nie zmienia). Remis: żółte przed białym, potem order_no.
- „Zdąży” sprawdzane symulacją wg najbliższego terminu (EDF) na pozostałej pojemności dni
  (do maksimum 9000 kg) — priorytetowe bierze tylko tyle, ile zostawia wykonalny plan reszty.
- Palety zrobione: wyprodukowane sztuki pozycji (qty_done) zapełniają palety rozpisu od najniższego
  numeru; sztuki pozycji spoza rozpisu tworzą blok „bez palety” per pozycja.
- Zaokrąglanie w dół tylko gdy następne masowanie tej receptury istnieje i jest przed terminem
  zamówienia, którego dotyczy brak; inaczej zostaje w górę.
- Rozkład na wsady: najwięcej 600, reszta 200 (800 = 1×600 + 1×200; 400 = 2×200).
