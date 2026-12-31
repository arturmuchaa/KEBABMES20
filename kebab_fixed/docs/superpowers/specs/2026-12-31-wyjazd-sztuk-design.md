# Wyjazd sztuk i faktura z kilku dostaw — projekt (31.12.2026)

## Po co
Kilku klientów dostaje prawie codziennie po kilka sztuk. Dziś biuro robi z tego zwykłe zamówienie z paletą,
a fakturę wystawia parę dni później z kilku dostaw, licząc ręcznie. System ma prowadzić to od wpisania do faktury.

## Ustalone z właścicielem
- Wpis w Zamówieniach: pozycje kebabu, inne towary (jogurt), towar klienta (bułki).
- HMI magazynu dzwoni i mruga jak przy dostawie, aż wyjazd będzie załadowany.
- Docelowo skan sztuk; do tego czasu magazyn wybiera partię spośród dostępnych albo biuro podaje ją po załadunku.
- WM i HDI od razu po załadunku, na firmę wpisaną przy wyjeździe. Późniejszy podział faktury ich nie zmienia.
- Faktura z kilku dostaw, także podzielona na firmy z jednej grupy odbiorców.
- Towar klienta: osobny stan, na WM „własność klienta”, bez ceny, HDI i faktury.
- Sztuki z wolnego towaru i kartonów tego klienta (grupy); z cudzego kartonu dopiero po zgodzie biura.
- Dotyczy różnych klientów, więc nie ma listy klientów w kodzie. „Powtórz ostatni wyjazd” zamiast szablonów.

## Rozważane drogi
1. **Zamówienie z oznaczeniem „wyjazd sztuk” (wybrane).** Kończy się zapisem kursu (`loadings`), więc WM, HDI, stan,
   Dokumenty i Śledzenie działają tym samym kodem. Koszt: planowanie i palety muszą takie zamówienia omijać.
2. Rozbudowa „Wydania sztuk” (`dispatches`): działa tylko ze skanem i wystawia WZ zamiast WM.
3. Osobny moduł: drugi zestaw dokumentów obok istniejącego; rozjechałby się z pierwszym.

## Dane
- Zapowiedziany wyjazd żyje we własnych tabelach. Zamówienie (`client_orders.rodzaj` = `sztuki`) i kurs powstają dopiero
  przy załadowaniu, w jednej transakcji — planowanie, palety i pokrycie zamówień nie widzą więc zapowiedzi.
- `wyjazdy_sztuk`: order_id, pojazd, numer auta, kiedy wysłano na halę, kto i kiedy załadował, zgoda na cudze kartony.
- `wyjazdy_sztuk_partie`: pozycja zamówienia, wiersz `finished_goods`, karton albo luz, sztuka QR (gdy skan), liczba.
- `towary.wlasciciel`: pusty = nasz; inaczej grupa odbiorców albo klient. Taki towar nie ma cen.
- `faktury_dostawy`: faktura → kurs, zamówienie, rodzaj, receptura, waga sztuki, liczba sztuk; inne towary z ilością.

## Zasady
- Wyjazd bierze towar ze stanu: nie wchodzi do planowania masowania, produkcji ani rozpisu palet.
  Nie przejmuje stempli ani kartonów innych zamówień przy zapisie. Brak na stanie widać już przy wpisywaniu.
- Załadunek jest jedną transakcją z identyfikatorem zapisu: podwójne kliknięcie = jeden kurs, jedno zdjęcie stanu.
- Partia wybrana na HMI musi mieć wolne sztuki tego rodzaju, receptury i wagi. Serwer sprawdza to pod blokadą.
- Sztuka z kartonu zmniejsza karton i unieważnia jego ważenie. Numer kartonu się nie zmienia.
- Skan sztuki złego rodzaju, wagi albo ponad zamówienie = alarm, sztuka nie wchodzi.
- „Partię poda biuro”: auto jedzie, ale WM i HDI czekają, aż biuro wpisze partie. HDI bez partii nie powstaje.
- Niepełny wyjazd wymaga potwierdzenia; dokumenty mają to, co pojechało.
- Papiery drukuje biuro. Hala nie widzi cen ani faktur.
- CMR dla polskiego klienta nie powstaje; zagraniczny idzie zwykłym oknem papierów.
- Poprawka partii w biurze jest możliwa, dopóki nic z dostawy nie jest na fakturze; numery WM i HDI zostają.

## Powiadom magazyn o aucie (właściciel 31.12.2026)
- Podjeżdża TIR: biuro wybiera auto, zamówienia i ich kolejność załadunku (np. 1. ALFA, 2. BETA, 3. GAMMA) i klika „Powiadom magazyn”. Zamówienia trafiają na listę auta
  (`vehicle_loading_orders`), a HMI dzwoni i mruga tak samo jak przy wyjeździe sztuk.
- „Pokaż” otwiera załadunek tego auta. Mruganie kończy się, gdy magazyn otworzy załadunek („przyjęte”) albo kurs się zamknie;
  biuro widzi, czy magazyn odebrał. Załadunek i papiery działają bez zmian.

## Do wyfakturowania
- Pokazuje sztuki wydane minus sztuki na fakturach, które zajmują (`czeka`, `w_toku`, `wystawiona`, `do_sprawdzenia`).
- Kontrola liczby sztuk pod blokadą: ta sama sztuka nie trafi na dwie faktury.
- Podział tylko między firmy tej samej grupy. Jedna firma = jedna faktura, jedna waluta, ceny z cennika tej firmy.
- Reszta niezafakturowana zostaje na liście. Należność powstaje dopiero z faktury; WM jej nie tworzy.
- Istniejące zasady Subiekta bez zmian: brak automatycznego ponawiania, wątpliwość rozstrzyga człowiek, bez skutku magazynowego.
- Dostawy z dwóch miesięcy na jednej fakturze: ostrzeżenie. Data wystawienia = dzień wystawienia faktury, data zakończenia dostawy = data ostatniej WM z tej faktury (właściciel 31.12.2026).

- W uwagach faktury są numery WM, których dotyczy („Dotyczy: WM/3/01/27, WM/5/01/27”; dla firm zagranicznych także „Refers to”). Gdy Subiekt nie przyjmie uwag, faktura powstaje, a biuro widzi, co dopisać. Starsza PROTRIMA przy Subiekcie nie dostaje takich zleceń.
- Faktura usunięta w Subiekcie: „Usunięta w Subiekcie…” oddaje sztuki na listę i zdejmuje kwotę z salda. Następna może mieć ten sam numer.

## Zmiana ilości po wysłaniu
Biuro i magazyn mogą zmienić ilość. Zmiana biura dzwoni na HMI jeszcze raz, zmiana magazynu wymaga powodu i jest widoczna w biurze.

## Sztuka wyjęta z kartonu (właściciel 31.12.2026)
- Skan: system zna karton albo pyta, z którego sztukę wyjęto (gdy pasuje tylko jedno miejsce, nie pyta). Bez skanu magazyn wybiera partię razem z numerem kartonu albo „luzem”.
- Po „Załadowane” karton jest do poprawy w obu drogach tak samo: stare ważenie nieważne, w kartonie „brakuje 2 szt.”. Magazyn dokłada sztuki i waży albo zmniejsza karton, biuro drukuje nową kartkę i karton jest ważony. Numer kartonu się nie zmienia.
- Dotyczy też kartonów tego samego klienta. Karton opróżniony do zera znika.

## Miejsce w PROTRIMIE
- Wyjazd sztuk: w Zamówieniach (przycisk „Nowy wyjazd sztuk” i widok na liście).
- Nowy dział „Faktury” pod „Wysyłka”: zakładki „Do wyfakturowania” i „Wystawione” (wszystkie nasze faktury).
- „Kosztowe” (z KSeF, pod koszt produktu) dojdą jako trzecia zakładka w osobnym projekcie; do tego czasu jej nie pokazujemy.
- Rozrachunki zostają w dziale Klienci.

## Kolejność
1. Wyjazd w Zamówieniach, HMI, WM i HDI, towar klienta.
2. Do wyfakturowania i faktura z kilku dostaw.
Każdy etap: testy na kopii bazy, zrzuty do akceptacji, wydanie po zgodzie.

## Poza zakresem
Trasy na wiele adresów, zamawianie przez klienta, automatyczne wystawianie faktur.
