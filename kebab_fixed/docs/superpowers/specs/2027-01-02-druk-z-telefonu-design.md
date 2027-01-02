# Druk z telefonu na drukarce w biurze (2.01.2027)

**Po co:** właściciel jest poza biurem i chce, żeby papier wyszedł na biurowej drukarce. Zaakceptowane 2.01.2027.

**Jak działa**
1. Przy komputerze: Narzędzia → „Drukowanie z telefonu…” → nazwa komputera → „Potwierdź ten komputer”.
2. PROTRIMA (Windows, otwarta i zalogowana kontem biura) co 15 s i na sygnał `druk` pyta serwer o zlecenie dla swojego komputera. To samo pytanie mówi serwerowi, że komputer jest gotowy.
3. Telefon: „Drukuj w biurze” przy dokumentach → lista potwierdzonych komputerów (domyślnie ten z Subiektem albo ostatnio wybrany) → liczba kopii → Drukuj. Stan każdego dokumentu widać na telefonie.
4. Komputer pobiera PDF z serwera własnym kontem i oddaje go sterownikowi z ustawieniami zapamiętanymi dla rodzaju dokumentu. Bez zapamiętanych: drukarka innych dokumentów, zasobnik 1, czarno-biało. Nigdy domyślna drukarka Windows (bywa nią Zebra).

**Zasady**
- Jedno zlecenie = jeden dokument; paczka trzyma je razem i w kolejności.
- Zlecenie wydawane jest raz. Brak wyniku przez 3 min = „nie wiadomo”: człowiek mówi, czy papier wyszedł. Nic nie drukuje się drugi raz samo.
- Nieodebrane przez 10 min wygasa (żeby rano nie wyszły wczorajsze papiery).
- Zleca i odbiera tylko konto biura; konto „podgląd” nie zleca. Etykiety i kartki palet drukuje tylko biuro na miejscu.
- Serwer przyjmuje wyłącznie adresy PDF dokumentów z listy.

**Poza zakresem:** zmiana zasobnika z telefonu, podgląd kolejki Windows, budzenie uśpionego komputera.

**Rozważone:** wysyłanie gotowego PDF z telefonu (więcej danych, a biuro i tak ma te same dokumenty) i druk z serwera (drukarka jest w sieci biura, serwer jej nie widzi).
