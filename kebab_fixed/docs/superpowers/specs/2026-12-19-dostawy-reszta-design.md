# Część D — dostawy, reszta po niepełnym załadunku, „na magazyn” (19.12.2026)

## Po co
Zamówienia nie zawsze jadą jednym autem (YALCIN Z/4: 19 115 kg — 15 palet jutro,
reszta w poniedziałek). Dziś:
- po niepełnym załadunku zamówienie zostaje otwarte z resztą, a ręcznie zamknąć się
  go nie da („Wydanie częściowe — zamówienie pozostaje niezrealizowane”); nikt nie
  widzi jasno, co jedzie następnym razem;
- podział z wyprzedzeniem istnieje tylko jako „Przenieś palety → nowe zamówienie”
  (całe palety); sztuk do nowego zamówienia przenieść się nie da;
- palet nie da się świadomie odłożyć „na magazyn” — poczekalnia palet
  (`orphan_pallets`) działa tylko przy usunięciu/anulowaniu/edycji zamówienia i
  dołącza wyłącznie przy pełnej zgodności (16.12 kartony ISSA z tuleją 60 nie
  dołączyły do zamówienia na 55).

## Decyzje właściciela (18–19.12)
1. Niepełny załadunek: **program pamięta brak** (wariant B). Zamówienie zamyka się na
   tym, co pojechało; reszta (spakowane palety, które nie pojechały + niewyprodukowane
   sztuki) staje się zamówieniem na następną dostawę.
2. To zamówienie „reszta” powstaje jako **szkic do potwierdzenia**; **datę i
   potwierdzenie robi biuro**. Magazynier niczego nie zakłada.
3. Ostrzeżenie dostaje **magazynier w kiosku** (przy zakończeniu) i **biuro**.
4. Biuro z wyprzedzeniem: podział na dostawy — **całe palety albo sztuki**, do nowego
   zamówienia albo **na magazyn**; towar z magazynu sam dołącza do następnego
   zamówienia tego klienta z biura.
5. Tuleja inna niż w zamówieniu → **wyraźne pytanie „tuleje się różnią — przypisać czy
   nie”** (reguła z części A, obowiązuje też przy dołączaniu z magazynu).
6. Droga budowy: **każda dostawa to osobne zamówienie** (wariant 1) — WZ, kursy,
   rozrachunki, HDI bez zmian. Odrzucone: kilka dostaw wewnątrz jednego zamówienia
   (przebudowa WZ/kursów/pokrycia/kiosku, tygodnie pracy, ryzyko).
7. Wydanie razem z poprawką „dokumenty na żywo” (gałąź fix/dokumenty-na-zywo-20261219,
   PROTRIMA 0.21.4) — część D buduje się na niej.

## Cele
- G1. Potwierdzony niepełny załadunek w kiosku: pozycje zamówienia maleją do tego, co
  wyjechało; reszta → nowy szkic (bez daty) tego klienta; ten sam kurs/WZ/HDI jak dziś.
  Zamówienie NIE przechodzi na `done` w transakcji kursu — zamyka się samo istniejącym
  `zamknij_wyslane_zamowienia` po wystawieniu dokumentów (decyzja budującego po
  kontroli: `done` w kursie blokowałby HDI „zamówienie zamknięte” i zwalniał w puli
  towar, który wyjechał bez WZ).
- G2. Spakowane palety, które nie pojechały, przechodzą do szkicu **z tym samym
  kartonem, miejscem w mroźni i ważeniem**; stara kartka dalej się skanuje (alias) —
  ten sam mechanizm co część A (`przepnij_palete_cx`).
- G3. Niewyprodukowana reszta = pozycje szkicu (ta sama specyfikacja: rodzaj,
  receptura, tuleja, kg/szt, usługa, cena, jeśli jest).
- G4. Kiosk przed potwierdzeniem mówi wprost: „To, co zostaje, biuro dostanie jako
  szkic następnej dostawy” (obok istniejącej listy „Zostaje: …”).
- G5. Biuro widzi: w zamówieniu źródłowym „Reszta przeszła do {nr}”, w szkicu „Reszta
  z {nr} (kurs {auto}, {data}) — ustaw datę i potwierdź”; szkic liczy się w kafelku
  „Potwierdź” na Pulpicie; toast/ostrzeżenie w PROTRIMIE przy pojawieniu się szkicu
  reszty nie jest wymagany (szkic + kafelek wystarczą — decyzja budującego, patrz niżej).
- G6. „Podziel na dostawy” w zamówieniu (biuro, przed załadunkiem): zaznaczasz palety
  i/lub wpisujesz sztuki pozycji na następną dostawę, podajesz datę → nowe zamówienie
  (potwierdzone, z tą datą). Zastępuje w UI dzisiejsze „Przenieś palety → nowe
  zamówienie” (stare okno do istniejącego zamówienia zostaje).
- G7. „Na magazyn”: zaznaczone palety odkładasz do poczekalni (z wyborem „zamówienie
  zostaje — dorobimy” / „zmniejsz zamówienie o te sztuki”, jak w „Przenieś sztuki”).
- G8. Dołączanie z magazynu: dziś automatycznie przy pełnej zgodności (bez zmian).
  Nowe: gdy w poczekalni jest paleta tego klienta różniąca się **tylko tuleją**
  (receptura, rodzaj i kg/szt zgodne), otwarte zamówienie w biurze pokazuje pytanie
  „Na magazynie czeka karton {nr}: tuleja {X}, w zamówieniu {Y} — przypisać?”
  z „Tak, przypisz (pozycja dostanie tuleję z kartonu / rozdzieli się)” i „Nie”.

## Przypadki brzegowe (ustalone 19.12)
- **WZ/WM wystawione przed załadunkiem** (ścieżka „potwierdzony”/`existing`/`wm` w
  `finalize_loading`; 37 z 93 zamówień w kursach od listopada) albo zapisany podział
  WZ/faktura (`qty_invoice`): **bez automatycznej reszty** (decyzja właściciela „a”).
  Kurs zapisuje się jak dziś (rozjazd); kiosk i biuro dostają komunikat „WZ była
  wystawiona na całość, a pojechała część — popraw WZ i podziel zamówienie w biurze”.
  Nic nie schodzi ze stanu dwa razy.
- **Palety tego zamówienia na innym aucie w trakcie załadunku** zostają przy źródle
  (nie idą do reszty): reszta = `qty − wydane − na innych autach (loaded)`; palety do
  szkicu = z towarem, nie `loaded`/`shipped`. (decyzja budującego)
- **Istniejące plany produkcji** dla niewyprodukowanej reszty przechodzą do pozycji
  szkicu (przepięcie `client_order_line_id`/`client_order_id`); nowych planów program
  nie zakłada. (decyzja budującego)
- **Szkic w kiosku**: bez nowych filtrów — szkic widać jak każdy szkic dziś; poczekalnia
  może dołączać do szkicu reszty (istniejące `attach_to_pool_cx`). (decyzja budującego)
- **Ponowienie zapisu kursu** (to samo `request_id`) zwraca zapisaną odpowiedź — reszta
  nie powstaje drugi raz.

## Nie robimy
- Kilku dostaw wewnątrz jednego numeru zamówienia.
- Zakładania zamówień przez magazyniera.
- Zmian w WZ/HDI/CMR/rozrachunkach.
- Automatycznej daty szkicu reszty.
- Dołączania z magazynu przy innej wadze sztuki albo recepturze (tylko tuleja).
- Kartonów magazynowych (`stock_cartons`) — mają własne łączenie; niezaładowany karton
  magazynowy przypisany do zamówienia wraca na magazyn (odłączenie) i nie idzie do szkicu.

## Antycele (porażka mimo „działa”)
- Karton dostaje nowy numer albo traci miejsce w mroźni/ważenie przy przejściu do
  reszty, podziale albo odłożeniu.
- Kurs zapisany, a reszta nie powstała (albo odwrotnie) — wszystko w jednej transakcji.
- Towar zdjęty ze stanu dwa razy (WZ wystawiona wcześniej + WZ szkicu reszty).
- Podwójna reszta przy ponowieniu zapisu kursu z kiosku (to samo `request_id`).
- Produkcja dostaje zlecenie na resztę bez decyzji biura (szkic nie trafia do planów).
- Kiosk znów „odmawia” zakończenia przez nowe sprawdzenia.

## Ograniczenia
- Prod: Falkenstein; wdrożenie razem z 0.21.4; kopia bazy przed wdrożeniem; zrzuty do
  akceptacji przed wdrożeniem UI.
- Kiosk magazynu: nowy tekst wymaga nowej wersji magazynu (1.0.31); stary kiosk 1.0.30
  dalej działa (serwer robi resztę niezależnie od wersji kiosku).
- Repo publiczne: tylko fikcyjne dane w testach.
- Serwer: 3,8 GB RAM na maszynie budującej — bez pełnego tsc/pełnego testu na raz.

## Jak (ustalone)
### Serwer
- Jedna funkcja podziału, używana przez kiosk (reszta) i biuro (podział):
  `podziel_na_dostawy_cx(conn, src, palety, sztuki_per_linia, delivery_date|None,
  status 'draft'|'confirmed', notatka) -> nowe zamówienie`. Buduje na logice
  `przenies_palety` (mapowanie pozycji po specyfikacji, `przepnij_palete_cx`,
  przestemplowanie wyrobu, przeliczenie sum), z różnicami: dopuszcza wystawione
  dokumenty w źródle (WZ już obejmuje tylko to, co pojechało) i przenosi też sztuki bez
  palet (pozycje bez rozpisu).
- `finalize_loading` z potwierdzonym niepełnym wydaniem (tylko ścieżka bez dokumentu
  wystawionego wcześniej): w tej samej transakcji, po wydaniu towaru: reszta = dla
  każdej pozycji `qty − wydane − na innych autach`; niezaładowane palety z towarem tego
  zamówienia → szkic; pozycje źródła maleją; zamknięcie źródła — po dokumentach.
  Idempotencja przez istniejące `request_id` (odpowiedź zapisana w `loadings`).
  Odpowiedź kursu dostaje `reszta: {order_id, order_no}` per zamówienie.
- Szkic reszty: `status='draft'`, `delivery_date` puste, `notes` „Reszta z {nr} (kurs
  {auto}, {data})”; źródło dostaje dopisek „Reszta przeszła do {nr}”.
- Pusta reszta (wszystko wyjechało albo braki zerowe po zaokrągleniu) → bez szkicu.
- „Na magazyn”: istniejące `_park` + zmniejszenie/pozostawienie pozycji źródła.
- Dołączanie z różną tuleją: endpoint listy „propozycji” dla zamówienia (palety
  poczekalni tej puli klienta, różnica tylko w tulei) + endpoint „przypisz” (zmiana
  tulei pozycji albo rozdział jak w części A, potem przypięcie jak `attach_orphans_cx`).

### Kiosk magazynu (1.0.31)
- W oknie „Zakończyć załadunek?” przy niepełnym: zdanie G4. Bez nowych przycisków.

### PROTRIMA (0.21.4 → razem)
- Zakładka Palety: przycisk „Podziel na dostawy…” (okno: palety z ptaszkami + tabela
  pozycji „na następną dostawę: N szt.” + data) i „Odłóż na magazyn…”.
- Zamówienie: pasek z pytaniem o karton z magazynu z inną tuleją (G8).
- Szkic reszty i źródło: dopiski widoczne w nagłówku/Przeglądzie.

## Zostawione budującemu
- Dokładny układ okien i pasków (styl istniejących okien „Przenieś sztuki/palety”).
- Czy „Podziel na dostawy” domyślnie wstawia na następną dostawę sztuki
  niezaznaczonych palet i nierozpisane (propozycja: tak, edytowalne).
- Nazwy endpointów i pól odpowiedzi.
