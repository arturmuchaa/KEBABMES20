# Zamknięcie dnia + info o zmianie partii — projekt (20.12.2026)

Punkt 3 z listy „pełny przepływ od 1.01.2027” (1 inwentaryzacja ✔, 2 przyprawione schodzi przy skanie ✔,
3 zamknięcie dnia — ten dokument, 4 bilans kg + Karta PK — później).

## Po co
Stany przechodzą między etapami dopiero, gdy ktoś coś „zamknie”, a dziś nikt tego nie robi
systematycznie: plany wiszą od października, zlecenia masowania tygodniami „w trakcie”,
przyprawione dalej „na stanie”. Od 1.01 program ma odpowiadać rzeczywistości każdego wieczoru.
Do tego od pkt 2 przyprawione schodzi przy skanie po wadze z etykiety — ubytek (różnica między
tym, co weszło, a tym, co poszło w kebaby) musi się gdzieś ujawnić. Tu.

Drugi wątek: partie przyprawionego (ćwiartkę dzielimy na dwie partie, żeby przy salmonelli
wycofać pół dostawy, nie całą) nie mogą się mieszać na hali. Hala potrzebuje sygnału, że
zaczęła się nowa partia — żeby sprzątnąć stół.

## Ustalenia z właścicielem
1. **Info o zmianie partii na HMI produkcji — tylko komunikat.** Gdy zeskanowany kebab ma inną
   partię niż poprzedni na tym stanowisku, ekran pokazuje duży komunikat „Zmiana partii: 778 → 779”,
   zamykany jednym dotknięciem. Nic nie blokuje, **nic nie zapisuje, brak śladu na Karcie PK**.
2. **Bez skanowania palet przyprawionego przy wyjeździe na halę.** Za dużo roboty.
3. **Reszta przyprawionego wieczorem:** na ekranie Zamknięcie dnia przy każdej partii, która dziś
   szła do produkcji, kierownik albo biuro wpisuje **„skończona”** (nic nie zostało, różnica = ubytek)
   albo **„zostało X kg”** (z wagi; reszta zostaje na stanie na jutro). Program liczy ubytek kg i %.
4. **Na tym samym ekranie** — wszystko, co zostało otwarte, z przyciskami: plany z niezrobionymi
   sztukami, zlecenia masowania, rozbiór, załadunki → zamknij / przenieś na jutro / anuluj.

Odrzucone w rozmowie: skan palety przy wyjeździe i ważenie końcówki palety (dokładne, za dużo pracy);
zapis „zmiany partii” przy sztukach (dwie partie w PK = weterynaria wycofa obie — sprzeczne z celem
podziału ćwiartki); skan palety przy każdym kebabie.

## Cele
- Jeden ekran w PROTRIMA, wieczorem: co dziś zostało otwarte, i domknięcie tego w kilka minut.
- Prawdziwy stan przyprawionego na rano: partie zamknięte albo z resztą z wagi.
- Ubytek każdej partii przyprawionego (kg, %) zapisany — dane do wariantu B (pkt 4, % straty receptury).
- Hala dostaje sygnał zmiany partii bez dodatkowej czynności.

## Nie-cele
- Bilans kg wszystkich etapów i spinanie Karty PK (pkt 4).
- % straty receptury przy skanie (wariant B, po miesiącu danych).
- Śledzenie palet przyprawionego na hali (moduł palet zostaje jak jest, nieużywany).
- Zmiany w masowaniu, rozbiorze, załadunku poza wywołaniem ich istniejących akcji.

## Anty-cele (porażka mimo działania)
- Hala musi coś dodatkowo klikać/skanować poza zamknięciem komunikatu.
- Komunikat zmiany partii wyskakuje przy każdym kebabie albo przy ponownym skanie tej samej partii.
- Zamknięcie dnia blokuje pracę następnego dnia (np. nie da się skanować, bo dzień niezamknięty).
- Ekran z 50 pozycjami, w którym trzeba klikać każdą osobno, żeby cokolwiek zrobić.

## Podejścia (rozważone)
- **A — wybrane:** wieczorny wpis per partia („skończona” / „zostało X kg”) + komunikat na HMI.
  Minimum pracy, ubytek per partia dziennie.
- B — skan palety przy wyjeździe + ważenie końcówki (moduł palet już jest). Dokładniejsze
  (wiadomo, co było na hali), ale dwie czynności na paletę dziennie — odrzucone przez właściciela.
- C — bez wpisu wieczornego, ubytek dopiero przy spisie. Zero pracy, ale stan fałszywy cały miesiąc.

## Jak działa

### 1. HMI produkcji — komunikat „Zmiana partii”
- Stanowisko pamięta (lokalnie, w pamięci ekranu + localStorage, żeby przeżyć odświeżenie)
  partię ostatnio zeskanowanego kebaba. Partia = `batch_no` z etykiety; dla PM — posortowany
  zestaw partii z rozpisu (np. „778+781”).
- Skan kebaba z inną partią niż zapamiętana → pełnoekranowy komunikat „Zmiana partii: 778 → 779”
  (duży, kontrastowy, czytelny z 2 m), przycisk „OK”. Skan i tak się zapisał wcześniej — komunikat
  niczego nie wstrzymuje.
- Pierwszy skan dnia / po uruchomieniu bez zapamiętanej partii — bez komunikatu.
- Cofnięcie skanu nie zmienia zapamiętanej partii.
- Nic nie idzie do serwera. Nowa wersja HMI produkcji (1.0.15).

### 2. Ekran „Zamknięcie dnia” w PROTRIMA
Nowy moduł (albo zakładka w Planowaniu — decyzja wykonawcy, preferowany osobny moduł w menu
produkcji). Wybór dnia (domyślnie dziś; wczorajszy, jeśli dziś jeszcze nic). Sekcje od góry,
każda z licznikiem „do zrobienia”; sekcja bez pozycji zwija się do jednej linii „✓ nic otwartego”.

**a) Przyprawione — reszta z dnia.** Partie przyprawionego, z których w danym dniu zeszło mięso przy
skanie (`finished_units.seasoned_alloc` sztuk z `produced_at` tego dnia) **oraz** partie z ostrzeżeniem
`seasoned_brak_kg > 0`. Kolumny: partia, receptura, zeszło dziś przy skanie (kg, szt.), stan w programie
(kg), brak przy skanie (kg, jeśli był). Akcja w wierszu:
- **„Skończona”** → stan partii = 0; całe pozostałe kg idzie ruchem „ubytek” (straty).
- **„Zostało … kg”** (pole liczbowe) → stan = X; różnica (stan w programie − X) to ubytek, gdy dodatnia;
  gdy X > stan w programie — nadwyżka, zapisana ruchem korekty z dopiskiem (bez blokady,
  bo pkt 2 dopuszcza skan przy braku kg).
- Wynik wiersza po zapisie: „ubytek 12,4 kg (2,1%)”, gdzie % liczony od kg, które zeszły przy skanie
  w tym dniu + ubytek (czyli od zużycia dnia). Wpis można poprawić tego samego dnia (cofa poprzedni
  ruch i zapisuje nowy).
- Partia nieruszona dziś (zostaje na jutro bez zmian) — można zostawić bez wpisu; ekran nie wymaga
  wpisu do zamknięcia innych sekcji.

**b) Plany produkcji** z niezrobionymi sztukami w tym dniu lub wcześniej (status `active`,
`qty > qty_done`). Wiersz: numer, dzień, receptury, „25 z 30 szt.”. Akcje: **Przenieś resztę na jutro**
(istniejące `przenies-reszte`), **Zamknij** (istniejące ustawienie statusu zakończony — zwalnia
rezerwację reszty), **Anuluj/Usuń** tylko gdy nic niezrobione (istniejące usuwanie planu).
Zbiorczo: „Przenieś wszystkie na jutro”.

**c) Zlecenia masowania** `planned/confirmed/in_progress` z datą ≤ wybrany dzień: **Przenieś na jutro**
(istniejące `move`), **Anuluj** (istniejące `cancel`). Zakończenie zlecenia „w trakcie” zostaje na HMI
masowni — tu tylko informacja „w trakcie na masownicy N od …” z przyciskiem przeniesienia/anulowania.

**d) Rozbiór** — otwarte rozbiory/pobrania z dnia: tylko lista z informacją i odnośnikiem do modułu
rozbioru (zamykanie rozbioru ma własne rozliczenie i zostaje tam).

**e) Załadunki** — kursy rozpoczęte, niezakończone: lista + odnośnik do modułu załadunku.

**f) Ostrzeżenia** z Planowania dla tego dnia (stary plan, szkic masowania itp.) — powtórzone tu,
żeby wieczorem było jedno miejsce.

U góry: **„Dzień zamknięty”** — przycisk dostępny zawsze (nie wymaga zera w sekcjach), zapisuje kto
i kiedy zamknął dzień oraz ile pozycji zostało otwartych. Nic nie blokuje (anty-cel). Służy temu, by
rano było widać „wczoraj zamknięty przez X o 18:40, 2 pozycje otwarte”.

### 3. Serwer
- Odczyt: jeden endpoint zbierający sekcje dla dnia.
- Zapis reszty partii przyprawionego: ruch magazynowy na partii (`stock_movements`, źródło
  `zamkniecie_dnia`, typ ubytek / korekta), aktualizacja `seasoned_meat.kg_available`, wpis w nowej
  tabeli wpisów dnia (dzień, partia, kg w programie przed, kg wpisane, ubytek, kto, kiedy) — z niej
  pkt 4 policzy % straty receptury.
- Zapis „dzień zamknięty”: nowa tabela (dzień, kto, kiedy, liczba otwartych).
- Akcje planów/masowania — wywołanie istniejących usług, bez nowej logiki.
- Ogłoszenie zmian (na żywo), żeby drugi komputer biura widział wpisy.

### 4. Reguły rozstrzygnięte przy przeglądzie (decyzje wykonawcy-projektanta, do oceny właściciela)
- **Dzień** = data kalendarzowa w strefie Europe/Warsaw z `produced_at` (produkcja nie przechodzi
  przez północ). „Wczoraj, jeśli dziś nic” = ostatni dzień ze skanem, nie starszy niż 7 dni.
- **„Skończona”** = stan 0 i partia zamknięta (`status='closed'`), jak przy spisie. Rezerwacje tej
  partii w planach z dnia i wcześniejszych zwalniamy. Jeśli plan na następne dni (np. przeniesiona
  reszta) ma sztuki z etykietą tej partii, wiersz pokazuje ostrzeżenie „PL/… ma 10 szt. z partii 778 —
  po zamknięciu te etykiety nie mają mięsa” — zapis dozwolony (hala nie stoi; skan takich sztuk
  pójdzie ścieżką „brak przyprawionego” z pkt 2).
- **„Zostało X kg”** < zarezerwowane: rezerwacje przyszłych planów zostają, wiersz ostrzega
  „zarezerwowane 300 kg, zostało 120 kg”. Bez blokady.
- **Nadwyżka** (X > stan w programie): rośnie `kg_available` i `kg_produced` (jak przy spisie — na produkcji
  CHECK `seasoned_balance_ck`: wyprodukowane − zużyte − dostępne = 0), ruch korekty; ubytek zapisany ze znakiem
  (ujemny = nadwyżka). Ubytek dopisuje się do `kg_used`. Pkt 4 liczy % od zużycia.
- **Wpis rozlicza ostrzeżenia „brak przyprawionego”** tej partii do tego dnia włącznie (znacznik przy
  sztukach / we wpisie), więc znikają z Planowania i z sekcji f. Sekcja a pokazuje też partie z
  nierozliczonym brakiem z wcześniejszych dni (max 7 dni wstecz).
- **Poprawka wpisu** (tego samego dnia): cofa poprzedni ruch, potem nowy X liczony względem
  aktualnego stanu (z uwzględnieniem skanów po pierwszym wpisie).
- **Uprawnienia**: jak inne zapisy biura w PROTRIMA (te same role co Planowanie); kto i kiedy w każdym wpisie.

## Ograniczenia
- Termin: przed 1.01.2027 (święta).
- Serwer hel1 ma mało pamięci — testy długie przez `setsid nohup`.
- Repo publiczne — w testach tylko fikcyjne dane.
- UI PROTRIMA: zasady z „porządku przycisków” (≤3 przyciski w pasku, reszta w „Więcej ▾”),
  zrzuty do akceptacji przed wdrożeniem.

## Dla wykonawcy
Nazwy tabel/kolumn i endpointów; dokładne kryterium „otwarty rozbiór” i „otwarty załadunek”
w istniejących statusach; czy % ubytku liczyć też od kg wejścia partii (podać oba, jeśli łatwe);
umiejscowienie modułu w menu PROTRIMA; wersja PROTRIMA (następna po 0.24.0).
