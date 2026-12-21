# Załadunek na żywo — czytelny wygląd (21.12.2026, mała zmiana)

**Po co:** właściciel: widżet na Pulpicie „brzydki, nieczytelny, bardzo ściśnięty, nie wiadomo jaka kolejność”.
Na prod (21.12, 07:59) jedno auto z 6 zamówieniami zajmowało ¼ szerokości panelu, nazwy klientów łamały się,
nie było kg przy zamówieniach ani kolejności, pusty numer rejestracyjny był niewidoczny.

**Podejścia:** (a) przebudowa samego widoku na danych, które już są — wybrane, właściciel zaakceptował szkic;
(b) nowe dane (np. godzina wyjazdu) — niepotrzebne, kolejność już jest (`vehicle_loading_orders.position`).

**Co (zaakceptowane):**
- karta auta na całą szerokość panelu, kolejne auta pod spodem;
- tabela zamówień z kolumnami: Kolejność (1., 2., … wg `position`), Klient (pierwszy, większy, jedna linia),
  Zamówienie (mniejsze, szare, klikalne), Załadowane (szerszy pasek + „x / y”), kg („załadowane / zamówienia”);
- zamówienie z kompletem: zielony ✓ i wyszarzone;
- pusty numer rejestracyjny: „bez numeru rej.”.

**Poza zakresem:** zmiany backendu i danych.
