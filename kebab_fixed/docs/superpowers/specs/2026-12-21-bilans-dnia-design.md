# Bilans dnia (punkt 4 celu „pełny przepływ od 1.01.2027”)

## Po co

Właściciel chce widzieć, ile kg przeszło przez każdy etap dnia i gdzie ubyło
mięsa. Karta PK ma się spinać z tym, co naprawdę zrobiła hala, a nie z
receptury. Po miesiącu chce znać procent straty każdej receptury.
Wybrany sposób (21.12): **1. Bilans dnia**, czyli nowy ekran w PROTRIMIE tylko
do czytania, z przejściem do partii. Karta PK korzysta z tych samych faktów.

## Stan danych (prod, 7–21.12.2026)

- `deboning_entries`: 622 wpisy w 14 dni. Rozbiór jest w programie.
- `mixing_orders`: 7 zleceń. `mixing_charges`: 0 (nieużywane).
- `seasoned_meat` i `finished_units`: **0**. `finished_goods`: 238 (stara droga).

Do czasu, aż hala przejdzie na nową drogę (cel 1.01), etapy „przyprawione” i
„kebab” są puste albo liczone z receptury. Ekran musi to mówić wprost.

## Cele

1. Ekran „Bilans dnia” w PROTRIMIE (sekcja Produkcja), z wyborem dnia i
   strzałkami ←/→ jak w Zamknięciu dnia. Na żywo (`useNaZywo`).
2. Na ekranie każdy etap ma: wejście kg, wyjście kg, ubytek kg i %. Między
   etapami pokazany jest stan (co poszło na magazyn albo z magazynu).
3. Kliknięcie etapu rozwija listę partii tego etapu z tymi samymi liczbami.
4. Karta PK bierze kg mięsa i partie z faktów, gdy są. Gdy ich nie ma, liczy
   jak dziś, z receptury, z widocznym dopiskiem „szacunek z receptury”.
5. Procent straty receptury z ostatnich 30 dni, tylko do wglądu.

## Poza zakresem

- Doliczanie % straty przy skanie (wariant B). Włączy się po zatwierdzeniu
  liczb przez właściciela, w osobnej pracy.
- Bilans jednej partii dostawy od przyjęcia do kebaba (sposób 3). Może później
  dojść jako kliknięcie z bilansu dnia.
- Jakakolwiek zmiana stanów magazynu. Bilans tylko czyta.
- Nowa praca dla hali. Hala nic nie wpisuje dodatkowo.

## Anty-cele

- Liczby z receptury pokazane tak, że wyglądają na pomiar.
- Jedna wielka „różnica dnia” rozbiór − kebab. Mięso z/s leży w mroźni i
  przechodzi między dniami, więc taka różnica jest bez sensu. Liczymy ubytek
  **na każdym etapie osobno**, a stan między etapami pokazujemy obok.
- Zmiana karty PK zatwierdzonej wcześniej. Karta zatwierdzona dalej pokazuje
  migawkę (obecna zasada w `karta_pk/budowa.py`).

## Etapy i źródła

Dzień = dzień produkcji w strefie Europe/Warsaw (jak w Zamknięciu dnia).

| Etap | Wejście | Wyjście | Ubytek |
|---|---|---|---|
| Rozbiór | `deboning_entries.kg_quarter` (status complete, `completed_at` w dniu) | kg_meat + kg_backs + kg_bones + kg_remainder | wejście − wyjście (to samo co statystyki rozbioru) |
| Masowanie | mięso włożone: `mixing_sessions.kg_meat` sesji, których partia ma `seasoned_meat.production_day` = dzień | `mixing_sessions.kg_output` tych sesji | wyjście oczekiwane wg receptury (mięso × (1 + udział przypraw i wody)) − wyjście |
| Produkcja | zużycie przyprawionego w dniu z ruchów magazynowych przyprawionego (skany i potwierdzenie dnia `finish_day`) | kg kebabów (`finished_units.weight_kg` w dniu) | `zamkniecie_dnia_wpisy.ubytek_kg` dnia (aktywne wpisy) |

Stan między etapami: mięso z/s wyprodukowane w dniu w porównaniu z mięsem
włożonym do masowania w dniu (różnica = na magazyn albo z magazynu).
Przyprawione wyprodukowane w porównaniu z zużytym (różnica = zostało na jutro).

Etap bez danych pokazuje „brak danych z hali”. Etap produkcji w dniu bez
`finished_units`, a z `finished_goods`, pokazuje kg wyrobu z `finished_goods`
z dopiskiem „stara droga, bez skanów: bez bilansu”.

## Ustalenia po przeglądzie kodu (moje)

- **Dzień masowania** to `seasoned_meat.production_day` (dzień z planu), nie
  godzina potwierdzenia, bo biuro potwierdza po fakcie (mixing_service.py:778,
  815–827). Zlecenie może trwać kilka dni, dlatego liczymy po sesjach
  `mixing_sessions`, a nie po całym zleceniu.
- **Powiązanie zlecenie → partia:** przez sesje (`mixing_sessions.batch_no`).
  `seasoned_meat.mixing_order_no` trzyma tylko pierwsze zlecenie.
- **Sztuki bez alokacji** (plan już zamknięty, `{"_":0}`, `seasoned_brak_kg`)
  liczą się do kg kebabów. Zużycie mięsa bierzemy z ruchów magazynowych, które
  obejmują i skan, i `finish_day`, więc etap produkcji spina się także dla nich.
- **Dzień rozbioru:** `COALESCE(completed_at, created_at)` w czasie Warszawy,
  jak w statystykach rozbioru (deboning_stats_extra.py:266).
- **Receptura we wpisach wieczornych:** grupujemy po `seasoned_meat.recipe_id`
  (wpis ma tylko `recipe_name`).

## Karta PK

`karta_pk/budowa.py::_policz` dziś liczy kg mięsa = kg wyrobu × udział mięsa
i odtwarza partie mięsa z numeru partii wyrobu. Nowa reguła:

- Gdy dla dnia i receptury są `finished_units` z `seasoned_alloc`, kg mięsa i
  partie biorą się z alokacji: sztuka → partia przyprawionego → zlecenie
  masowania → mięso włożone. Karta dostaje pole `zrodlo = 'fakty'`.
- `zrodlo = 'fakty'` tylko wtedy, gdy **każda** sztuka dnia tej receptury ma
  alokację. Gdy część ma, a część nie, karta jest `receptura` z dopiskiem
  „część sztuk bez skanu partii”. W trybie faktów ręczny podział mięsa
  (`meat_split`) nie obowiązuje. Przyprawy liczą się od zmierzonych kg mięsa.
  Wyroby biorą się z `finished_units`, gdy są, a w przeciwnym razie z
  `finished_goods`. Sygnatura do ostrzeżenia „zmieniły się dane hali od
  zatwierdzenia” obejmuje też wiersze mięsa.
- W przeciwnym razie zostaje obecne liczenie, a karta dostaje
  `zrodlo = 'receptura'`. Na ekranie i na druku pojawia się „szacunek z receptury”.
- Karta pokazuje też „ubytek produkcji” z wieczornych wpisów dla jej receptury.

## Procent straty receptury

Z `zamkniecie_dnia_wpisy` (aktywne) z 30 dni wstecz od wybranego dnia:
suma ubytku ÷ (suma zużycia + suma ubytku) × 100, dla każdej receptury
osobno, z liczbą dni z wpisami. Przy mniej niż 10 dniach z wpisami tekst brzmi
„za mało danych (N dni)”. Tabela na dole ekranu bilansu.

## Wygląd (szkic)

```
Bilans dnia   ← 21.12.2026 (pon) →                         [Odśwież]
┌ Rozbiór      2 400 kg ćwiartki → 2 352 kg   ubytek 48 kg (2,0%)  ▸
│   mięso z/s 1 680 · do magazynu +30
├ Masowanie    1 650 kg mięsa → 1 990 kg      ubytek 25 kg (1,2%)  ▸
│   przyprawione zostało na jutro 40
├ Produkcja    1 950 kg zużyte → 1 950 kg     ubytek 12 kg (0,6%)  ▸
└ Strata receptur (30 dni):  Döner wołowy 1,9% (22 dni) · Drobiowy za mało danych (6 dni)
```

## Ustalenia moje (do sprawdzenia przez właściciela)

- Progi czerwieni: rozbiór > 2%, masowanie > 2%, produkcja > 3%, dla
  nadwyżki (ubytek ujemny) poniżej −1%. Stałe w kodzie, łatwe do zmiany.
- Ekran tylko do czytania, bez druku w tej pracy.
- Nazwa w menu: „Bilans dnia”, po „Zamknięcie dnia”.

## Ograniczenia

- Backend: FastAPI + psycopg2, wzorce z `zamkniecie_dnia_service.py`.
- PROTRIMA: moduł w `src/protrima/modules/bilans-dnia`, rejestracja w
  `shell/modules.tsx` i `App.tsx`, wersja PROTRIMA 0.26.0.
- Repo jest publiczne, więc testy używają tylko danych fikcyjnych.
- Zrzuty do akceptacji przed wdrożeniem, a przed wdrożeniem kopia bazy prod.

## Dla budującego

- Dokładne powiązanie zlecenie masowania → partie przyprawionego (kolumny
  `mixing_orders.source_seasoned_batch_ids` i `seasoned_meat.source_deboning_ids`
  mają mylące nazwy, więc trzeba sprawdzić w kodzie, co naprawdę zapisują).
- Udział przypraw i wody w recepturze: z tych samych danych co
  `karta_pk/obliczenia.py::udzial_miesa`.
- Indeks na dzień produkcji, jeśli zapytanie dnia okaże się wolne.
