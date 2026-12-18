# Wysłane palety widoczne + saldo na WZ do wyboru (części B+C, 18.12.2026)

## Po co
- **B.** Przy reklamacji biuro musi wiedzieć, ile palet pojechało w zakończonym
  zamówieniu i jakie to były. Dziś zakładka Palety zakończonego zamówienia jest pusta
  (PROTRIMA pobiera palety tylko otwartych zamówień).
- **C.** Właściciel chce przy wydruku WZ wybrać, czy pod dokumentem drukuje się saldo
  klienta. Dziś tabelka salda drukuje się zawsze, gdy klient ma otwarte rozliczenia.

## Decyzje właściciela
- B: tylko podgląd — „ile palet i jakie były i tyle”. Bez ponownego wydruku kartek,
  bez przenoszenia, rozpisywania, edycji.
- C: decyzja przy każdym wydruku (ptaszek), wybór pamiętany dla klienta **na serwerze**
  (wspólny dla wszystkich komputerów biura i dla druku ze starego MES).

## Podejścia
- B: (wybrane) doczytanie palet z serwera przy otwarciu zakończonego zamówienia;
  (odrzucone) pobieranie palet ~200 zakończonych zamówień przy każdym odświeżeniu —
  spowalnia program wszystkim dla rzadkiej potrzeby.
- C: (wybrane) pamięć przy kliencie na serwerze; (odrzucone) pamięć na komputerze —
  każdy komputer pamiętałby inaczej.

## Jak
### B
- Zakończone (`done`) zamówienie: zakładka Palety doczytuje palety na żądanie
  (istniejące API palet zamówienia) i pokazuje listę tylko do odczytu: liczba palet,
  dla każdej numer palety i kartonu, pozycje (sztuki, tuleja), waga netto/brutto,
  z którym kursem/autem pojechała (jeśli wiadomo), oraz ostatnie ważne ważenie z hali
  (netto, brutto, różnica i czy w tolerancji, kto i kiedy) — właściciel 18.12: „przy
  reklamacjach byłoby to przydatne”. Paleta bez ważenia: „nie ważono”.
- Żadnych przycisków akcji na tej liście. Odświeżanie całego programu bez zmian
  (dalej tylko otwarte zamówienia).
- Anulowane zamówienia: bez zmian (nie dotyczy).

### C
- Nowe pole klienta „saldo na WZ” (domyślnie TAK — zachowanie jak dziś).
- Wydruk WZ (`/wz/{id}/pdf` → strona druku → `/rozliczenia/na-wz`) bierze ustawienie
  klienta; adresy wydruku bez zmian (osobny parametr `saldo=0|1` niepotrzebny — wybór
  jest zawsze ustawieniem klienta, właściciel wybrał pamięć na serwerze).
- PROTRIMA: przy każdej WZ (nie WM) w zakładce Dokumenty zamówienia i w papierach
  kursu ptaszek „z saldem”, zaznaczony wg ustawienia klienta. Zmiana ptaszka zapisuje
  ustawienie klienta na serwerze i od razu dotyczy kolejnych wydruków (także „Drukuj
  zaznaczone” i PDF do Pobranych).
- Ptaszek widoczny tylko, gdy klient ma otwarte rozliczenia (inaczej saldo i tak się
  nie drukuje). Kartka „Zestawienie należności” bez zmian.

## Nie robimy
- Ponownego druku kartek starych palet, zmian w kiosku, zmian w części D.

## Zostawione budującemu
- Nazwa i miejsce pola w bazie (migracja), wygląd ptaszka zgodny z istniejącymi
  chipami papierów, układ listy palet tylko do odczytu w stylu obecnej zakładki.
