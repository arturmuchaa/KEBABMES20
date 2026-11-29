# Karta realizacji produkcji PK (formularz 2.5.1) w PROTRIMA

Data: 29.11.2026 · Gałąź: `feat/protrima-karta-pk-20261129` (z `6787ac07` = kod na produkcji, gałąź bazowa `feat/hala-na-zywo-20261129`)

Krok 1 z 3 projektu „Śledzenie partii od A do Z”: 1) Karta realizacji produkcji PK (ten dokument), 2) Śledzenie partii wstecz i do przodu, 3) Wycofanie z rynku + roczny test. Kroki 2 i 3 dostaną własne projekty; ten krok tworzy dane, na których one stoją.

## Po co

Biuro codziennie ręcznie wypełnia w księdze HACCP (2026.01.525, oPRP 2.5.1 „Karta realizacji produkcji”) kartę dla każdej receptury z każdego dnia: ile mięsa z jakiej partii przyjęcia, ile przypraw i opakowań z jakiej dostawy DF i jakie wyroby z tego powstały. Formularz papierowy jest nieczytelny, karta w starym MES trochę lepsza, ale zgaduje partie przypraw (najkrótszy termin, bez ewidencji zużycia) i nie ma opakowań wcale. Właściciel chce „coś naprawdę super, czytelnie i ładnie”.

Instrukcja 2.6 (identyfikacja) czyni z numeru PK spinacz identyfikowalności: „numery przyjęcia surowców pochodzenia zwierzęcego, dodatków, przypraw, materiałów pomocniczych oraz materiałów opakowaniowych są powiązane z numerem produkcji PK poprzez kartę produkcji”. Bez tej karty śledzenie partii (krok 2) nie ma czego pokazać po stronie przypraw i opakowań, a to pierwszy zarzut na kontroli PLW.

## Decyzje właściciela (29.11)

- Karta jest częścią projektu śledzenia i idzie pierwsza.
- Partię M nadaje hala dzień wcześniej przy mieszaniu; mięso na karcie bierze się z danych hali.
- Przyprawy, tuleje i inne opakowania **wylicza system wg FIFO**. Biuro **po produkcji** otwiera kartę: program podpowiada dostawę DF, człowiek jednym kliknięciem zatwierdza albo zmienia. Nic nie dochodzi operatorom na hali.
- Wariant A: karta z **własną ewidencją zużycia dostaw DF** (zatwierdzenie zapisuje, ile z której dostawy zużyto; następna karta bierze FIFO z tego, co realnie zostało).

## Cele

1. Jedna karta = jedna receptura × jeden dzień produkcji, numer `PK/N/MM/RR` nadany raz (licznik miesięczny, ten sam co w starym MES: tabela `production_cards`, sekwencja `pk_YYYYMM` – karty nadane w starym MES zachowują numery).
2. Sekcja **Mięso** wypełnia się sama i nie da się jej edytować na karcie: partia M (masowanie) → palety mięsa → partia przyjęcia (np. `3/11`), dostawca, partia dostawcy, kg z dokładnością do 0,1 kg.
3. Sekcja **Przyprawy i dodatki**: ilości z rzeczywistych odważeń masowni (`mixing_spice_carts.ingredients`) dla użytych partii M, a gdy ich brak – z receptury (`recipe_ingredients.qty_per_100kg` × kg mięsa); przy każdej pozycji podpowiedziana dostawa DF wg FIFO.
4. Sekcja **Opakowania**: tuleje (1 sztuka = 1 tuleja, opakowanie z pozycji planu), folie i kartony z „materiałów dnia” (`production_day_materials`) – również z podpowiedzią DF wg FIFO.
5. Sekcja **Wyroby**: rodzaj, gramatura, sztuki, kg, klient/zamówienie, **numer partii i termin przydatności dokładnie takie, jak na etykiecie i HDI** (z `finished_units`, `kebab_batch_no`), strata produkcyjna (kg mięsa wydane − kg wyrobów − końcówki zwrócone).
6. Pola ręczne ze wzoru 2.5.1: temperatura na koniec mrożenia wewnątrz szyszki, czas zamrażania, ocena organoleptyczna po wychłodzeniu, uwagi, kto wykonał (domyślnie zalogowany).
7. Biuro zatwierdza kartę jednym przyciskiem („Zatwierdź podpowiedzi i kartę”); zatwierdzenie zapisuje rozpis dostaw DF w ewidencji zużycia.
8. Wydruk A4 do segregatora HACCP przez istniejące okno druku (rejestr wydruków), układ zgodny z kolejnością wzoru 2.5.1, ale czytelny.

## Poza zakresem (tego kroku)

- Ekran śledzenia wstecz/do przodu i wycofanie (kroki 2–3).
- Zmiany w aplikacjach hali (masowanie, produkcja, magazyn) – zero nowych czynności dla operatorów.
- Ruchy magazynowe: ewidencja zużycia karty **nie zmienia** istniejących stanów (`ingredient_stock.qty_available`, `packaging.kg_available`), które już zdejmują inne miejsca (masownia, `line_packaging_service`, `day_materials_service`). To zapis HACCP „która dostawa poszła do której produkcji”, nie drugi magazyn – inaczej grozi podwójne zdjęcie.
- Mięso przepakowane chłodzone (TPS 4 dni) – zakład dziś robi kebab; jeśli dane przepakowania istnieją, karta je pominie, a projekt to odnotowuje do kroku 2.
- Stary MES (`ProductionReportPrintPage`) zostaje bez zmian.

## Czego nie wolno zepsuć

- Zatwierdzona karta jest dokumentem HACCP: nie zmienia się po cichu. Zmiana wymaga „Popraw kartę” z powodem; każda zmiana trafia do `audit_log` (kto, kiedy, co było, co jest).
- Numer PK nigdy się nie przesuwa ani nie powtarza.
- Partia i TPS na karcie = te z etykiety i HDI. Karta niczego nie przelicza po swojemu.
- Suma rozpisana z jednej dostawy DF nie może po cichu przekroczyć przyjętej ilości – przekroczenie jest widoczne (czerwone) na karcie i w bilansie dostaw.
- Sekcja mięsa nie może pokazać partii, której w tej produkcji nie było (żadnego zgadywania; brak powiązania = jawny komunikat „brak powiązania palety X z masowaniem”).

## Rozważone sposoby

| Sposób | Co daje | Dlaczego tak / nie |
|---|---|---|
| **A. Nowa karta w PROTRIMA z ewidencją zużycia DF (wybrany 29.11)** | FIFO z tego, co realnie zostało; bilans przyjęto = rozpisano; gotowe dane dla śledzenia i wycofania | Jedyny obronny na kontroli; właściciel wybrał. |
| B. Przeniesienie karty ze starego MES + zatwierdzanie | Szybko | Stara karta czyta starsze tabele (`finished_goods`, `mixing_sessions`), które obecny przebieg hali (plan → palety M → sztuki) wypełnia częściowo; stary MES w części przepływów sam zdejmuje przyprawy → ryzyko podwójnego liczenia. |
| C. FIFO liczone za każdym razem bez zapisu | Najprościej | Poprawka starszej karty nie przesuwa późniejszych; suma rozpisu może przekroczyć dostawę. Nie do obrony. |

## Jak to działa

### Łańcuch mięsa (z danych hali, tylko odczyt)

Sztuki dnia: `finished_units` WHERE `produced_date = D` AND `recipe_id = R` (status ≠ anulowane).
→ `plan_line_id` → `plan_line_pallets` → `seasoned_pallets` (partia M `batch_no`, `kg_weighed`, `kg_returned`, `parent_id`/`is_remainder` dla końcówek)
→ `charge_id` → `mixing_charges` (wsad, `batch_no`, `kg_meat`) → `mixing_charge_pallets` (`lot_no`, `kg`, `meat_stock_id`)
→ `meat_stock.lot_no` (= `raw_batches.internal_batch_no` + sufiks rozbioru) → `raw_batches` → `reception_supplier_batches` (partia dostawcy, data uboju) → `receptions` (numer przyjęcia `N/MM`, dostawca, dokument).

Kilogramy mięsa z partii przyjęcia na karcie = kg pobrane z palet M na tę produkcję (waga − zwrot końcówki), rozdzielone proporcjonalnie do składu wsadu (`mixing_charge_pallets.kg / mixing_charges.kg_meat`). Końcówka zwrócona z dnia D i zużyta w dniu D+1 liczy się do karty D+1 (to ta sama partia M; skład dziedziczy po rodzicu przez `parent_id`). Gdy pozycja planu nie ma palet M, a ma `batch_allocation`/`seasoned_batch_nos` (starsze dni), łańcuch idzie przez te pola – ta sama logika co `hdi_service`.

Budowniczy weryfikuje ten łańcuch na kopii produkcyjnej bazy (najnowszy dump w `/opt/kebab/backups` na serwerze prod) dla min. 5 dni z listopada i zapisuje w teście regresyjnym przypadki: paleta częściowa, końcówka z dnia poprzedniego, dwie receptury jednego dnia, dzień sprzed palet M.

### Ewidencja zużycia dostaw DF (nowe tabele)

- `production_card_items` – wiersze karty: `card_id`, `kind` (`przyprawa` | `opakowanie`), `item_ref` (id składnika `ingredients` / opakowania `packaging`), `name`, `unit`, `qty_needed`, `source` (`odwazenie` | `receptura` | `sztuki` | `materialy_dnia`).
- `production_card_allocations` – rozpis wiersza na dostawy: `item_id`, `lot_ref` (`ingredient_stock.id` dla przypraw, `ingredient_reception_packaging.id` dla opakowań), `df_no` (numer przyjęcia DF z `ingredient_receptions.reception_no`), `supplier_batch_no`, `expiry_date`, `qty`, `status` (`podpowiedz` | `zatwierdzona`), `chosen_by` (`fifo` | login osoby, która zmieniła), `created_at`.
- `production_cards` (istniejąca) dostaje kolumny: `status` (`szkic` | `zatwierdzona`), `confirmed_at`, `confirmed_by`, `freeze_temp_c`, `freeze_hours`, `organoleptic` (`zgodna` | `niezgodna` + opis), `notes`, `done_by`, `revision` (licznik poprawek).

**Pula dostawy** = przyjęta ilość (`ingredient_stock.qty` przy przyjęciu / `ingredient_reception_packaging.qty`) − suma `qty` zatwierdzonych rozpisów ze wszystkich kart. Podpowiedzi (`podpowiedz`) puli nie zajmują.

**FIFO**: dostawy danego składnika/opakowania z `received_date ≤ D`, z pulą > 0, w kolejności `received_date`, potem numer DF (`reception_period`, `reception_seq`), potem termin ważności. Jeśli jedna dostawa nie wystarcza – wiersz dzieli się na kilka dostaw (np. pieprz 3,2 kg = 2,0 z DF3/11 + 1,2 z DF7/11). Karty liczone są w kolejności daty, a w obrębie dnia numeru PK, więc podpowiedź dla karty z 28.11 nie zabiera dostawy przed niezatwierdzoną kartą z 27.11 – widok dnia pokazuje „najpierw zatwierdź 27.11 (2 karty)”.

**Zmiana dostawy przez biuro**: lista rozwijana przy wierszu pokazuje dostawy tego składnika z pulą: `DF3/11 · Kamis · partia 4471 · ważna do 05.2027 · zostało 12,4 kg`. Można wybrać dostawę spoza FIFO (np. starszą otwartą), wtedy wiersz jest oznaczony „wybrano ręcznie (am)”.

**Poprawka zatwierdzonej karty**: „Popraw kartę” → powód (wymagany) → karta wraca do szkicu z zachowanym rozpisem; zatwierdzenie zapisuje nową rewizję. Poprawka nie przesuwa automatycznie późniejszych kart. Jeśli przez nią któraś dostawa zostanie rozpisana ponad przyjętą ilość, dostawa i dotknięte karty dostają czerwone „rozpisano 27,0 z 25,0 kg”.

**Brak dostawy**: składnik bez przyjęcia DF z pulą → czerwone pole „brak dostawy – wybierz albo wpisz”. „Wpisz” pozwala podać numer DF ręcznie (wiersz `lot_ref = NULL`, `df_no` tekst, oznaczony „spoza ewidencji”). Kartę da się zapisać jako szkic, zatwierdzić dopiero, gdy każdy wiersz ma dostawę. Składniki z `ingredients.is_unlimited` (np. woda) nie wymagają dostawy.

**Opakowania przyjęte fakturą, a nie przyjęciem DF**: `invoices_service` podnosi stan `packaging` bez partii DF. Takie opakowanie nie ma dostawy do podpowiedzi → karta pokazuje „brak dostawy” z linkiem „Przyjmij w Przyjęciach DF”. Budowniczy sprawdza na kopii bazy, którymi drogami w listopadzie przyszły tuleje i folie, i wpisuje wynik do opisu wydania.

**Numer partii wyrobu**: instrukcja 2.6 mówi, że partia kebabu mrożonego to dzień osiągnięcia −18 °C; system drukuje na etykietach i HDI partię `ddmmrr wsad` z daty produkcji. Karta pokazuje to, co jest na etykiecie (nie wolno się rozjechać). Rozbieżność z treścią instrukcji odnotowujemy właścicielowi do ewentualnej aktualizacji instrukcji 2.6. Zmiana etykiet jest poza zakresem.

**Start ewidencji**: ewidencja zaczyna się od dnia uruchomienia (data w ustawieniach zakładu, domyślnie dzień wydania). Dla każdej otwartej dostawy pula startowa = obecne `ingredient_stock.qty_available` (przyprawy); dla opakowań = przyjęta ilość minus szacunek już zużytego, który biuro potwierdza na ekranie „Stan otwarcia dostaw” (lista dostaw z polem „zostało”, prefill z bieżących stanów `packaging.kg_available` rozdzielonych FIFO od najnowszych). Dni przed startem: karta pokazuje mięso i wyroby, a przyprawy/opakowania jako pola do ręcznego wpisu (jak papier), bez FIFO.

### Ilości przypraw i opakowań

- Przyprawy: suma odważeń z pojemników (`mixing_spice_carts`, status wsypany, `charge_id` wsadów użytych partii M) × udział kg pobranych na tę produkcję w kg wsadu. Gdy pojemnik nie ma odważeń – receptura × kg mięsa (źródło „receptura”, szary znacznik).
- Tuleje: liczba sztuk × opakowanie z pozycji planu (`production_plan_lines` / `product_catalog.packaging_id`).
- Folie, kartony i inne materiały dnia: `production_day_materials` z dnia D rozdzielone między karty tego dnia proporcjonalnie do liczby sztuk (znacznik „podział materiałów dnia”). Kartony pakowane dzień później (po zamrożeniu) liczą się do karty dnia produkcji sztuk w nich – jeśli dane kartonów (`stock_cartons`/`finished_units.carton_id`) pozwalają przypisać karton do sztuk, używamy tego zamiast podziału proporcjonalnego.

### Ekran w PROTRIMA

Nowy moduł **„Karty produkcji (HACCP)”** w obszarze Produkcja (klucz `karty-pk`, sekcja nawigacji Produkcja, obok Planu produkcji). Odświeżanie na żywo przez istniejące tematy `plan` i `wyrob` (`useNaZywo`).

Lewa kolumna – dni (najnowsze u góry), pod dniem karty jako wiersze:

```
Pt 28.11.2026                        3 karty
  PK/41/11/26  Kebab drobiowy 70/30   412 szt · 4 120 kg   ● Do zatwierdzenia
  PK/42/11/26  Kebab wołowy           120 szt · 1 800 kg   ● Brak dostawy (1)
  PK/43/11/26  Kebab mix              60 szt ·   900 kg    ✓ Zatwierdzona am 15:42
```

Prawa część – karta (układ jak wydruk):

```
KARTA REALIZACJI PRODUKCJI   PK/41/11/26        Data produkcji 28.11.2026
Kebab drobiowy 70/30 · receptura R-12          Realizowana ilość 4 120 kg

MIĘSO                                      partia przyjęcia   dostawca      kg
  M 271125-3  ← paleta 118, 119              3/11  (p. 4471)  Drobex     2 410,0
                                             5/11  (p. 990)   Drobex     1 102,4
PRZYPRAWY I DODATKI                         dostawa DF                    kg
  Przyprawa kebab A        odważono          DF3/11 · ważna 05.27  ▾    82,40  ✓
  Sól                      receptura         DF7/11            ▾        41,20  ✓
  Pieprz                   odważono          ⚠ brak dostawy – wybierz   3,10
OPAKOWANIA                                                               szt
  Tuleja 40 cm             412 szt           DF2/11            ▾        412    ✓
  Folia stretch            podział dnia      DF9/11            ▾        3,2 kg ✓
WYROBY                     szt     kg     partia         TPS          klient
  Kebab 15 kg                160   2 400  281126 3      28.11.2027   TRUVA
  Kebab 10 kg                172   1 720  281126 3      28.11.2027   magazyn
MROŻENIE  temp. końcowa [-19,5 °C]  czas [24 h]   OCENA ORGANOLEPTYCZNA [zgodna ▾]
STRATA PRODUKCYJNA  12,4 kg (0,3 %)            Uwagi [            ]
                                   [Zapisz szkic]  [Zatwierdź kartę  Ctrl+Enter]
```

Standard UX PROTRIMA (obowiązkowy): klawiatura (Tab/Enter między polami, Esc zamyka listę, Ctrl+Enter zatwierdza, Ctrl+P drukuje), autofocus na pierwszym polu do uzupełnienia, liczby wyrównane do prawej w formacie pl-PL, puste stany („Brak produkcji tego dnia”), komunikaty błędów przy polu, zielony/żółty/czerwony status wiersza. Zrzuty ekranu (jasny i ciemny motyw, karta z brakiem dostawy, karta zatwierdzona, wydruk) do akceptacji właściciela przed wydaniem.

Dodatkowo zakładka **„Bilans dostaw DF”** w module: każda dostawa przypraw/opakowań: przyjęto, rozpisano na karty (z linkami do PK), zostało; czerwone przekroczenia. To przygotowuje krok 2 (śledzenie do przodu od DF).

### Wydruk A4

Jedna karta = jedna strona A4 (pionowo; gdy dużo pozycji – druga strona z powtórzonym nagłówkiem PK). Nagłówek: logo i dane zakładu (`zaklad/firma.ts`, nr weterynaryjny WNI), „oPRP 2.5.1 Karta realizacji produkcji”, numer PK, data. Sekcje w kolejności ekranu, na dole: kto wypełnił, kto zatwierdził, data i godzina, rewizja; stopka „wydrukowano z PROTRIMA · <data>”. Opcja „Drukuj wszystkie karty dnia”. Wydruk przez istniejące okno druku (rejestr wydruków).

### API (backend FastAPI)

- `GET /api/production-cards/days?from&to` – dni z kartami i statusami.
- `GET /api/production-cards/{date}/{recipe_id}` – pełna karta (tworzy numer PK przy pierwszym odczycie dnia z produkcją – jak dziś `card_no_for`), z wyliczonym mięsem, wierszami i podpowiedziami FIFO.
- `PUT /api/production-cards/{card_id}` – szkic: pola ręczne, wybór dostaw.
- `POST /api/production-cards/{card_id}/confirm` – zatwierdzenie w jednej transakcji (blokada `FOR UPDATE` na dostawach, kontrola puli, zapis rozpisu `zatwierdzona`, audit).
- `POST /api/production-cards/{card_id}/reopen` – „Popraw kartę” z powodem.
- `GET /api/production-cards/lots?kind&item_ref&date` – dostawy z pulą do listy rozwijanej.
- `GET /api/production-cards/lot-balance` – bilans dostaw.
- `GET/PUT /api/production-cards/opening` – stan otwarcia dostaw.

Uprawnienia (decyzja projektanta): każde zalogowane konto biura może czytać, zatwierdzać i poprawiać; `audit_log` zapisuje, kto to zrobił. Osobnej roli „jakość” dziś nie ma i ten krok jej nie tworzy.

## Testy i weryfikacja

- Testy jednostkowe FIFO (podział na dwie dostawy, brak dostawy, wybór ręczny, kolejność kart, poprawka powodująca przekroczenie).
- Test na kopii produkcyjnej bazy: karty z 5 dni listopada; mięso na karcie zgadza się z rozpisem palet; partie wyrobów = partie z HDI tych dni.
- Testy komponentów (vitest) i test przeglądarkowy prawdziwego ekranu (lekcja z 29.11: tsc zakresu modułu + prawdziwa przeglądarka przed wydaniem).
- Wydanie: serwer + PROTRIMA (nowa wersja), backup przed migracją, zrzuty do akceptacji.

## Zostawione budowniczemu

- Dokładne nazwy komponentów i podział plików w `src/protrima/modules/karty-pk/`.
- Sposób liczenia straty, jeśli dane końcówek z dnia są niepełne (pokazać „—” i powód zamiast liczby).
- Wybór, czy podpowiedzi FIFO są zapisywane w bazie, czy liczone przy odczycie szkicu (byle zatwierdzenie zapisywało rozpis atomowo).
