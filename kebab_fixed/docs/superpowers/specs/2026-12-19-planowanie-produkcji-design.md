# Planowanie produkcji i masowania na kilka dni — projekt

Data: 19.12.2026 · gałąź `feat/planowanie-produkcji-20261219` (od 01ca7faf)

## Po co

Biuro układa dziś masowanie i produkcję z zamówień „w głowie”, dzień po dniu. Właściciel chce,
żeby system pomagał planować 1–3 (do 5) dni do przodu: z zamówień i dat wyjazdu wyliczał,
co i kiedy trzeba zamasować i wyprodukować, pilnował limitu masowni, przygotowywał szkice
planów, a biuro je poprawiało i zatwierdzało.

## Zasady zakładu (od właściciela, 19.12)

- Łańcuch: **masowanie D → produkcja D+1 → wyjazd najwcześniej D+2**.
  `client_orders.delivery_date` = dzień wyjazdu z zakładu.
- **Skrót**: wyjątkowo masowanie i produkcja tego samego dnia, z mniejszą ilością wody
  (przy dużym ciśnieniu). System skrótu sam NIE planuje — tylko ostrzega „tylko skrótem”.
- **Limit dnia = masownia**: standardowo 7000–8000 kg mięsa, maks. 9000 kg.
  Ustawienia: cel dzienny **8000 kg**, twarde maks. **9000 kg**.
- Przepełniony dzień → masować wcześniej, gotowy kebab czeka w mroźni.
- **Kolejność na produkcji**: najpierw receptury białe (BEYAZ…), potem KIRMIZI, potem reszta.
- **Kalendarz**:
  - masownia: pon–pt oraz niedziela (pod produkcję w poniedziałek); sobota wolna,
    czasem pracuje (np. zamówienie ISSA DISTRIB) — dzień do włączenia ręcznie;
  - produkcja: pon–sob;
  - wyjazdy: codziennie;
  - pakowanie na magazynie: pon–sob → wyjazd w niedzielę musi być spakowany w sobotę,
    więc jego produkcja najpóźniej w piątek (potwierdzone 19.12).

- **Niedokończona produkcja** (19.12): masownia może wymasować 8000 kg, a produkcja przy
  mniejszej obsadzie nie zrobi wszystkiego. Niezrobione przechodzi na kolejny dzień produkcji
  (mięso czeka w chłodni). Jeśli wyjazd jest następnego dnia po dniu produkcji, pozycja
  dostaje **priorytet PILNE** i idzie na górę planu produkcji.

## Cele

1. Ekran „Planowanie” w PROTRIMA: kalendarz 3–5 dni — wyjazdy (kto, ile kg), produkcja (kg),
   masowanie (kg mięsa vs 8000/9000), ostrzeżenia.
2. Wyliczenie wstecz od wyjazdu z uwzględnieniem zapasu (wolny półprodukt, wyrób w mroźni
   przypisany do zamówień, już utworzone plany/masowania) — te same źródła co dziś
   `mixing_demand` i panel Zamówienia; nie liczyć niczego dwa razy.
3. Przycisk „Utwórz szkic na <dzień>”: zakłada szkic zleceń masowania (`mixing_orders`)
   i szkic planu produkcji (`production_plans` + linie) wypełnione z zamówień,
   linie ułożone wg grupy kolejności receptury, w grupie od największych kg.
4. Biuro zmienia w szkicu wszystko (dzień, ilości, usuwa, dodaje, kolejność) w obecnych
   modułach Plan masowania / Plan produkcji; dopiero „Zatwierdź” robi z niego plan widoczny
   na hali.
5. Receptura dostaje pole „grupa kolejności” (1 = białe, 2 = kirmizi, 3 = reszta; domyślnie
   wg nazwy: BEYAZ* → 1, KIRMIZI*/RED* → 2, inne → 3). Ta kolejność idzie na HMI produkcji.

6. **Przeniesienie reszty**: przy zamykaniu dnia produkcji (lub rano, gdy biuro tworzy plan
   na kolejny dzień) system proponuje przenieść niezrobione sztuki pozycji (`qty − qty_done`
   wydanych tulei, z pominięciem zamkniętych ręcznie) do planu następnego dnia pracy
   produkcji, z oznaczeniem „z <dnia>” i z tymi samymi partiami/paletami mięsa. Biuro może
   to zmienić.
7. **Priorytet PILNE**: pozycja, której wyjazd jest następnego dnia po dniu produkcji
   (lub już dziś/zaległy), ma flagę PILNE — w planie i na HMI produkcji na samej górze
   (w obrębie PILNYCH dalej białe → kirmizi → reszta), z wyraźnym oznaczeniem. Biuro może
   flagę ręcznie włączyć/wyłączyć.
8. Opcjonalnie dla dnia produkcji: „możliwości produkcji (kg)” wpisywane przez biuro przy
   mniejszej obsadzie — kalendarz pokazuje wtedy, co nie zostanie zrobione i co przejdzie
   dalej. Bez wpisu limitu produkcji nie ma.

9. **Mięso** (19.12: „system musi sprawdzać, czy będzie miał na tyle mięsa; mięso schodzi
   z ćwiartki na bieżąco”): dla każdego dnia masowania bilans narastająco per rodzaj mięsa
   (udo, filet, …, wg składu receptury, także mix 70/30 itp.):
   mięso z rozbioru w chłodni (FEFO, bez zarezerwowanego) + ćwiartka na magazynie × uzysk
   rozbioru (średni z ostatnich rozbiorów danego surowca) − potrzeby masowania z planu.
   Przyszłych dostaw ćwiartki (ok. 10 t dziennie) NA RAZIE nie liczymy (decyzja 19.12),
   więc twarde ostrzeżenie („brakuje ~1 200 kg fileta”) tylko dla najbliższego dnia
   masowania; dalsze dni pokazują bilans informacyjnie („bez dostaw: −3 400 kg”).
   To ostrzeżenie, nie blokada — szkic dalej powstaje.
10. **Kalendarz pracy działów na miesiąc** (19.12): ekran miesiąca, w którym biuro z góry
   zaznacza dla każdego dnia, które działy pracują: masownia, produkcja, magazyn (pakowanie),
   wyjazdy. Domyślnie wg tygodnia (masownia pon–pt + niedziela, produkcja i magazyn pon–sob,
   wyjazdy codziennie), święta ustawowe wstępnie wolne; biuro zmienia jednym dotknięciem
   (np. grudzień — dużo wolnego, sobota ISSA DISTRIB). Wszystkie wyliczenia terminów
   i przydział dni biorą dni z tego kalendarza, więc planowanie widzi cały miesiąc.

11. **Wskaźniki wykonania i zagrożenia** (19.12: „czy plany idą zgodnie z planem, zagrożenia,
   współczynnik wykonania planu”): na górze ekranu Planowanie
   - dziś: masowanie wykonane / zaplanowane kg mięsa, produkcja wyprodukowane (skan) /
     zaplanowane kg, z % i oceną tempa (czy przy obecnym tempie dzień się zamknie);
   - współczynnik wykonania planu za 7 i 30 dni (osobno masowanie i produkcja:
     zrobione ÷ zaplanowane w zatwierdzonych planach danego dnia) + mały wykres dni;
   - lista zagrożeń, od najpilniejszych: zamówienie z wyjazdem jutro/dziś bez kompletu
     wyrobu, masowanie dnia opóźnione, dzień ponad cel/maks., brak mięsa, niedokończona
     produkcja do przeniesienia, „tylko skrótem”, zaległe szkice niezatwierdzone.

12. **Zmiany zamówień** (19.12: „klient dopisuje 20 × 40 kg”): planowanie liczy się zawsze od
   nowa z aktualnych zamówień, więc dopisek od razu pojawia się jako potrzeba w najbliższym
   możliwym dniu. Dodatkowo zagrożenia: „szkic nieaktualny” (kg szkicu dnia ≠ obecny
   przydział tego dnia → utwórz ponownie) i „zmiana zamówienia” (zamówienie ma niezaplanowaną
   resztę, a jego dzień masowania ma już zatwierdzone zlecenia → „Z/1: +800 kg niezaplanowane,
   zamasować najpóźniej …”).
13. **Na bieżąco z masownią** (19.12: „patrzeć, co masowanie zrobiło; czy da się zmienić,
   np. zamasowane na białe, a potrzebujemy kirmizi”): stan zleceń masowania czytany na żywo
   (rozpoczęte / zrobione kg). Gdy receptura ma zaplanowane masowanie ponad potrzebę, a inna
   ma brak, i zlecenie NIE jest jeszcze rozpoczęte (kg_done = 0, brak wsadu w masownicy) →
   podpowiedź „Zmień MAS/… z BEYAZ na KIRMIZI (jeszcze nie rozpoczęte)”. Jeśli już
   zamasowane → nie da się zmienić: nadwyżka zostaje wolnym półproduktem (liczy się jako
   pokrycie dla innych zamówień tej receptury), a brak drugiej receptury planowany normalnie;
   zagrożenie „nadwyżka półproduktu BEYAZ ~600 kg bez zamówienia”.

## Poza zakresem

- Automatyczne przeliczanie tygodnia przy każdej zmianie (optymalizator) — odrzucone.
- Planowanie skrótu, planowanie rozbioru i zakupu ćwiartki (system tylko ostrzega o braku mięsa).
- Zmiany na tabletach hali poza kolejnością linii.

## Czego nie wolno zepsuć

- Szkic NIE może pojawić się na hali (HMI masowni/produkcji), w etykietach, w pokryciu
  zamówień ani w zapotrzebowaniu masowania jako „zrobione”.
- Istniejące plany i zlecenia bez zmian; brak szkiców = system działa jak dziś.

## Sposoby (wybór właściciela: A)

- **A. Nowy moduł „Planowanie” + szkice w obecnych modułach** — wybrane: jeden obraz dni,
  hala bez zmian.
- B. Rozbudowa Planu masowania o widok wielu dni — biuro skacze między modułami.
- C. Pełny optymalizator — za drogi, nieprzejrzysty.

## Algorytm (moja propozycja)

1. Zapotrzebowanie per (zamówienie, receptura) w kg wyrobu po odjęciu pokrycia; termin =
   najpóźniejszy dzień produkcji (wyjazd − 1 dzień produkcji, z regułą niedzieli),
   najpóźniejsze masowanie = poprzedni dzień pracy masowni przed tym dniem produkcji.
2. Kg wyrobu → kg mięsa wg receptury (`kg_meat_from_output`).
3. Przydział zachłanny: od najbliższych wyjazdów, każdą pozycję na najpóźniejszy dzień
   masowania mieszczący się w celu 8000 kg; nie mieści się → wcześniejszy dzień pracy
   (nie wcześniej niż dziś/jutro); pozycji można dzielić między dni. Do 9000 kg tylko gdy
   bez tego zamówienie nie zdąży (oznaczone „ponad cel”). Nie da się → ostrzeżenie
   „tylko skrótem” / „nie zdąży”.
4. Produkcja dnia P = masowanie z dnia pracy masowni przed P.

## Dla wykonawcy do ustalenia

Statusy szkicu (np. `draft`) i filtrowanie wszędzie, gdzie czytane są aktywne plany/zlecenia;
miejsce ustawień (`app_settings`); dokładny wygląd — zrzuty do akceptacji właściciela przed
wydaniem ([[protrima-ux-dopracowane]]).
