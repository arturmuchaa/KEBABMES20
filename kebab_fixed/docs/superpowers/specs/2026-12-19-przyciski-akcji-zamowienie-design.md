# PROTRIMA — porządek przycisków akcji w oknie zamówienia (zakres A)

Data: 2026-12-19 · Gałąź bazowa: `feat/dostawy-reszta-20261219` (prod 0bec494f, PROTRIMA 0.21.5)

## Po co

Właściciel (18.12): przyciski akcji są rozrzucone — „Przenieś karton”, „Drukuj kartki”,
„Załaduj z biura” itd. stoją w różnych miejscach w każdej zakładce. Chce jednego spójnego,
intuicyjnego i ładnego układu. Obawa właściciela (19.12): „żeby wszystko nie było blisko siebie
i nie skalowało się brzydko”. Lubi pojedyncze menu „Działania ▾” (wariant 2 z makiet), wybrał
wariant 1 z tym menu jako uzupełnieniem.

Zakres A = okno zamówienia (panel dolny/boczny i osobne okno) ze wszystkimi zakładkami.
Zasady mają się potem dać przenieść na pozostałe moduły (osobny projekt).

## Cele

- Jedna reguła miejsca dla każdej akcji, ta sama we wszystkich zakładkach.
- Najczęstsze akcje na jedno kliknięcie; rzadkie w „Więcej ▾”.
- Nic się nie ucina i nie zawija do drugiej linii przy wąskim panelu.
- Jedno miejsce awaryjne: „Działania ▾” w nagłówku zamówienia.

## Nie-cele

- Żadnych zmian w backendzie ani w działaniu samych akcji (te same okna dialogowe, te same API).
- Bez zmian w pasku narzędzi modułu, menu „Zamówienia” i menu kontekstowym wiersza listy.
- Bez nowych funkcji; tylko przeniesienie i ujednolicenie istniejących przycisków.

## Anty-cele (porażka, nawet jeśli działa)

- Akcja, która dziś jest na jedno kliknięcie i jest często używana (Drukuj kartki, Załaduj na
  auto, Przenieś, Rozpisz pozostałe, Wystaw HDI, Wystaw WZ), ląduje głębiej niż jedno kliknięcie
  — poza menu „Działania ▾”, które jest dodatkowym, nie jedynym miejscem.
- Ucięte etykiety („× Odzna…”) albo przyciski zawinięte w drugi rząd na pasku zakładki.
- Dwa niebieskie (główne) przyciski widoczne naraz w jednym miejscu.

## Podejścia (rozważone z właścicielem, makiety 19.12)

1. **Stały pasek zakładki + pasek zaznaczenia + akcje rzeczy w szczegółach** — wybrany.
   Akcje przy tym, nad czym się pracuje; jeden układ wszędzie. Ryzyko ciasnoty → reguły miejsca niżej.
2. Jedno menu „Działania ▾” w nagłówku — jedno miejsce, ale wszystko na dwa kliknięcia,
   długie menu. Ulubiony właściciela → **wchodzi jako uzupełnienie** wariantu 1.
3. Wstęga (jak Excel) — dużo miejsca, większość przycisków wyszarzona. Odrzucony.

## Reguły (decyzje właściciela)

### R1. Pasek zakładki (prawy górny róg nagłówka sekcji `.sect-h`)
- Najwyżej **3 widoczne przyciski**: do dwóch zwykłych + jeden główny (niebieski) jako **ostatni z prawej**.
- Wszystko inne → menu **„Więcej ▾”** (stoi przed głównym przyciskiem). Nowe funkcje dodają
  pozycje do menu, nie przyciski.
- Gdy zakładka ma ≤3 akcje, „Więcej ▾” nie występuje.

### R2. Pasek zaznaczenia
- Pojawia się **tylko gdy coś jest zaznaczone** ptaszkiem, pod nagłówkiem sekcji.
- Treść: „Zaznaczono N palet” (odmiana), akcje na zaznaczonych, na końcu ✕ (odznacz, z dymkiem „Odznacz wszystko”).
- **Sam się zwija**: pełne etykiety → krótkie etykiety → ostatnie akcje do „Więcej ▾” na końcu
  paska. Nigdy drugi rząd, nigdy ucięty tekst.

### R3. Akcje jednej rzeczy (paleta, karton, dokument)
- W szczegółach tej rzeczy, **pod danymi** (nie pod notatkami), z nagłówkiem „Działania na …”.
- Stała kolejność: przenoszenie → zmiany stanu → edycja → odstęp → **Usuń/Odłącz na czerwono, osobno z prawej**.
- W wąskim panelu łamią się równo (siatka), nie rozjeżdżają.

### R4. „Działania ▾” w nagłówku zamówienia
- Jeden przycisk w `dock-actions` (i w osobnym oknie) obok przycisku „następnego kroku”.
- Menu pogrupowane nagłówkami: **Zamówienie** · **Ta zakładka: <nazwa>** · **Drukuj** · **Dokumenty** · **Niebezpieczne** (Anuluj/Usuń, czerwone, na końcu).
- Grupy Zamówienie/Drukuj/Dokumenty/Niebezpieczne biorą pozycje z istniejącego `orderCommands`
  (jedno źródło — te same polecenia co pasek narzędzi listy).
- Grupa „Ta zakładka” = akcje paska i zaznaczenia **bieżącej** zakładki (te same funkcje, nie kopie).
  Akcje innych zakładek nie są w menu (wymagają ich stanu: zaznaczenia, okien) — za to zakładki
  są na jedno kliknięcie obok. *(Decyzja projektanta — patrz „Do sprawdzenia”.)*

## Rozpiska zakładek (wynik)

| Zakładka | Pasek (≤3, główny ostatni) | Więcej ▾ | Pasek zaznaczenia | Akcje rzeczy |
|---|---|---|---|---|
| Palety | Drukuj wszystkie kartki · **Załaduj na auto…** | Nowa paleta · Rozpisz automatycznie · Podziel na dostawy… · Odłóż na magazyn… | Drukuj kartki (N) · Przenieś… · Podziel na dostawy… · Odłóż na magazyn… | Paleta: Przenieś sztuki… · Wyjedź z mroźni… · Zmień zawartość · — · Usuń paletę |
| Palety → pasek „Rozpisanie” | bez zmian: **Rozpisz pozostałe (N szt.)** zostaje jako główny przycisk tego paska | — | — | — |
| Pokrycie → sekcja „Kartony z magazynu” | Odśwież | — | — | wiersz: Przypisz/zmień · — · Odłącz (czerwony, z prawej) |
| Dokumenty → „Dokumenty wydania” | **Wystaw HDI** | HDI wstępne (bez skanów) · HDI usługowe | — | dokument: PDF |
| Dokumenty → „Wszystkie dokumenty zamówienia” | Zaznacz wszystkie | — | Zaznaczono N dokumentów: ptaszek „saldo na WZ” (gdy dotyczy) · Zapisz PDF · **Drukuj** | wiersz WZ: Dopisz pozycję… |
| Wysyłka | Podział wysyłki… · **Wystaw WZ…** | — | — | — |
| Pozycje | **Edytuj zamówienie (F2)** | — | — | — |
| Produkcja | Otwórz plan produkcji | — | — | — |
| Przegląd / Historia | bez akcji | — | — | — |

Uwagi do tabeli:
- Pozycje: „Dodaj pozycję” i „Edytuj zamówienie” otwierały to samo okno — zostaje jeden przycisk.
- „Załaduj na auto…” jest głównym przyciskiem palet, a „Rozpisz pozostałe” głównym przyciskiem
  paska „Rozpisanie” (osobne pudełko) — nie są obok siebie, więc R1/anty-cel „dwa niebieskie” spełnione.
  Gdy zamówienie ma nierozpisane sztuki i nic nie jest gotowe do załadunku, „Załaduj na auto…”
  jest zwykłym (nie niebieskim) przyciskiem. *(Decyzja projektanta.)*
- Etykiety mogą się skracać wg R2 tylko na pasku zaznaczenia; na pasku zakładki etykiety są pełne
  (≤3 przyciski mieszczą się w szerokości panelu bocznego, sprawdzane zrzutem).

## Wspólne klocki (to, co da się przenieść na inne moduły)

- `PasekAkcji` — przyciski paska zakładki + „Więcej ▾” (R1).
- `PasekZaznaczenia` — pasek R2 z automatycznym zwijaniem (pomiar szerokości, `ResizeObserver`).
- `AkcjeRzeczy` — sekcja R3 z czerwonym „Usuń” osobno.
- `useDzialaniaZakladki` — zakładka zgłasza swoje akcje, nagłówek „Działania ▾” je pokazuje (R4).
- Wszystko na istniejących klasach `.btn`, tokenach kolorów i komponencie `Menu` z `shell/context.tsx`.

## Ograniczenia

- Panel boczny bywa wąski (~520 px); osobne okno i powiększony panel szerokie (~1500 px).
  Oba rozmiary muszą wyglądać dobrze — zrzuty obu przed wdrożeniem.
- Repo publiczne: tylko fikcyjne dane w testach.
- Wydanie: PROTRIMA 0.21.6 przez kanał aktualizacji; zgoda właściciela na zrzuty przed wdrożeniem.
- Istniejące testy e2e/jednostkowe szukają przycisków po etykietach — etykiety zmienione
  świadomie, testy aktualizowane razem ze zmianą.

## Zostawione budowniczemu

- Dokładne progi zwijania paska zaznaczenia i krótkie etykiety (np. „Odłóż na magazyn…” → „Na magazyn…”).
- Ikony (z istniejących lucide), odstępy w ramach tokenów.
- Kolejność pozycji w „Więcej ▾” w obrębie reguły „częstsze wyżej”.

## Do sprawdzenia przez właściciela (decyzje projektanta)

- Menu „Działania ▾” pokazuje akcje **bieżącej** zakładki, nie wszystkich zakładek naraz.
- „Załaduj na auto…” niebieski tylko gdy są palety gotowe do załadunku.
- Pozycje: jeden przycisk „Edytuj zamówienie” zamiast dwóch robiących to samo.

## Rozstrzygnięcia po przeglądzie budowniczego (decyzje projektanta)

1. Przycisk „następnego kroku” w nagłówku zostaje bez zmian (niebieski, chowa się na swojej zakładce).
   „Działania ▾” jest zwykłym (nie niebieskim) przyciskiem. Nagłówek i sekcja zakładki to różne miejsca —
   reguła „jeden niebieski” obowiązuje w obrębie jednego paska.
2. Wąski nagłówek (< ~640 px): „Działania ▾” zostaje ikoną z dymkiem, przycisk następnego kroku
   skraca etykietę z wielokropkiem; ikony panelu bez zmian.
3. „Ta zakładka” w menu: akcje zaznaczenia są widoczne, ale wyszarzone z podpowiedzią
   „Zaznacz palety ptaszkiem”, gdy nic nie zaznaczono. Każda akcja raz (bez powtórzeń po id).
4. „Załaduj na auto…” pokazuje się jak dziś (jest paleta niewysłana z towarem); niebieski, gdy
   wszystkie sztuki są rozpisane (nie ma paska „Rozpisz pozostałe” z niebieskim przyciskiem).
5. Wysłane palety (`WyslanePalety`, zamówienie zrealizowane) i ważenie (`WazeniePalety`) nie mają
   dziś przycisków akcji — bez zmian. Kartony są sekcją zakładki Pokrycie (w tabeli).
6. Dokumenty nie mają dziś „Usuń/Unieważnij” — czerwone miejsce R3 zostaje puste, nic nie dochodzi.
7. Zwijanie paska zaznaczenia: poziom w atrybucie `data-poziom` (pelny/krotki/menu); testy jsdom
   sprawdzają stan pełny i wymuszony poziom; zrzuty Playwright przy 520 px i 1500 px.
