# Inwentaryzacja — stany otwarcia 2027

Data: 2026-12-20. Status: projekt do akceptacji właściciela.

## Po co

Od 1.01.2027 cały przepływ (przyjęcie → rozbiór → masowanie → produkcja → wysyłka)
ma iść w programie. Dotąd nie każdy dział miał komputer, więc stany w systemie
odjechały od rzeczywistości (20.12: ~597 t „dostępnego” mięsa z/s w 196 partiach,
~28,8 t produktów ubocznych w 5596 otwartych partiach, 23 t przyprawionego —
to ostatnie już wyzerowane). Pełna inwentaryzacja ustawia stany na to, co
fizycznie jest na zakładzie, żeby nowy rok zaczął się od prawdziwych liczb.

## Decyzje właściciela

- **Pełny spis**: przyprawy i dodatki, mięso (z/s, filet, wołowina itd.),
  surowiec, przyprawione, produkty uboczne, opakowania, wyrób gotowy.
- **Na kartce**, potem biuro przepisuje do PROTRIMA.
- **Data ruchoma**: 31.12 albo później — program nie może zakładać konkretnego dnia.
- **Wariant B**: spis robią po zakończeniu produkcji, właściciel przepisuje
  wieczorem tego samego dnia. Zatwierdzenie spisu **ustawia stan na wartość
  ze spisu** (nie liczy różnicy względem chwili wydruku). Odrzucone: A (stan
  zapamiętany przy wydruku) i C (wstrzymanie zakładu).

## Cele / nie-cele / anty-cele

Cele: jeden moduł „Inwentaryzacja” w PROTRIMA — wydruk arkuszy, przepisanie,
porównanie z systemem, zatwierdzenie jednym ruchem, protokół do podpisu.

Nie-cele: skanowanie etykiet przy spisie; spis kartonów/palet zwrotnych
u klientów (to saldo palet); rozliczanie nadwyżek/niedoborów z dostawcami;
wycena finansowa poza informacją kg/szt.

Anty-cele (porażka mimo działania): cicha zmiana stanu bez śladu (każda
korekta = ruch magazynowy z powodem „Inwentaryzacja <nr>”); utrata
identyfikowalności partii (korekty na istniejących partiach, nowe pozycje jako
nowe partie z oznaczeniem pochodzenia); zatwierdzenie spisu z pustymi wierszami
traktowanymi po cichu jako zero.

## Jak to działa (dla biura)

1. **Nowy spis** — nr INW/1/12/26, data spisu, kto liczy (tekst). Program
   zbiera bieżące pozycje magazynowe w sekcje (niżej) i zapisuje je jako wiersze
   spisu.
2. **Drukuj arkusze** — PDF A4 na sekcję: Lp, partia/kod, nazwa, data
   (przyjęcia/produkcji/ważności), jednostka, puste pole „policzono”, pole
   uwag; na końcu każdej sekcji 10 pustych wierszy „pozycje spoza listy”;
   stopka z podpisami liczących. **Arkusz nie pokazuje stanu z systemu**
   (liczenie na ślepo — moja decyzja, żeby liczący nie przepisywali liczby
   z kartki).
3. **Przepisz** — ekran w tej samej kolejności co arkusz (Lp się zgadza),
   jedno pole liczby na wiersz, Enter przechodzi dalej. Przycisk „Dopisz
   pozycję” w sekcji dla rzeczy spoza listy. Przycisk „Reszta sekcji = 0” dla
   świadomego wyzerowania niepoliczonych. Zapisuje się na bieżąco (można
   przerwać i wrócić).
4. **Różnice** — przy każdym wierszu: system / spis / różnica; podsumowanie
   na sekcję (kg lub szt., ile pozycji +/−). Filtr „tylko różnice”.
5. **Zatwierdź spis** — blokada, gdy są puste wiersze (lista, gdzie). Jedna
   transakcja: każda różnica → korekta przez istniejące ścieżki programu,
   pozycje dopisane → nowe partie. Po zatwierdzeniu spis jest tylko do odczytu.
6. **Protokół** — PDF: nagłówek firmy, nr i data spisu, liczący, tabela
   różnic per sekcja, sumy, miejsce na podpisy komisji.

## Sekcje i jak każda jest korygowana

| Sekcja | Wiersz spisu | Korekta przy zatwierdzeniu |
|---|---|---|
| Surowiec (`raw_batches`) | partia przyjęcia, kg | `adjust_batch_stock` (istniejąca) |
| Mięso z rozbioru (`meat_stock`: z/s, filet, wołowina, łój…) | partia, kg | `adjust_meat_lot` (istniejąca, powód obowiązkowy) |
| Przyprawione (`seasoned_meat`) | partia masowania, kg | `_reconcile_row` (istniejąca; 0 → zamknięcie partii) |
| Produkty uboczne (`byproduct_lots`) | **rodzaj** (suma kg wszystkich otwartych partii tego rodzaju) | otwarte partie rodzaju zamykane; gdy spis > 0 — jedna nowa partia „inwentaryzacja” na policzone kg (moja decyzja: 5596 partii po kilka kg nie da się policzyć na kartce) |
| Przyprawy i dodatki (`ingredient_stock`) | partia/dostawa składnika, ilość w jednostce składnika | nowa funkcja korekty z ruchem magazynowym |
| Opakowania (`packaging`: tuleje, kartony, folia) | partia/dostawa, ilość w jednostce opakowania | nowa funkcja korekty z ruchem magazynowym |
| Wyrób gotowy | karton w mroźni (`stock_cartons`) — szt.; luzem — grupa (receptura × rodzaj × kg/szt.) — szt. | mniej niż w systemie → wskazane sztuki (najnowsze najpierw — moja decyzja) dostają status „odpisane w inwentaryzacji” i znikają ze stanu; więcej → wiersz dopisany jako nadwyżka bez etykiety, do rozliczenia ręcznie (tylko w protokole, bez tworzenia sztuk) |

Pozycje dopisane w sekcjach mięsnych/przypraw/opakowań tworzą nową partię
z numerem `INW/<nr>/<lp>`, datą spisu i rodzajem wybranym z listy.
Partie z rezerwacją (pod plan) — korekta nie schodzi poniżej rezerwacji;
spis pokazuje to jako błąd do rozwiązania przed zatwierdzeniem (najpierw
zamknąć/przenieść plan).

## Dane

Nowe tabele: `inwentaryzacje` (id, numer, data_spisu, liczacy, status
szkic/zatwierdzony, utworzono, zatwierdzono, zatwierdzil) i
`inwentaryzacja_wiersze` (id, spis_id, sekcja, lp, ref_typ, ref_id, nazwa,
partia, jednostka, stan_systemu, policzono NULL|liczba, dopisany bool, uwagi).
`stan_systemu` jest zapisywany przy tworzeniu spisu tylko do wydruku protokołu
i podglądu; **różnica przy zatwierdzeniu liczy się od stanu bieżącego**
(wariant B).

## Ograniczenia

Repo publiczne — w testach tylko fikcyjne dane. Wdrożenie tylko na prod
91.98.105.107 po zielonym CI, kopia bazy przed. Zrzuty ekranu przed
wydaniem, także na kopii prawdziwych danych (lekcja z Planowania).
Odporność: zatwierdzenie w jednej transakcji, dwa kliknięcia nie zatwierdzą
dwa razy.

## Zostawione budującemu

Wygląd ekranów w stylu PROTRIMA; numeracja INW wg istniejącego wzorca
numerów; szczegóły PDF wg istniejącego okna druku; dobór nazwy statusu
„odpisane” tak, żeby nie psuł istniejących zapytań o wyrób (sprawdzić
wszystkie miejsca filtrujące `finished_units.status`).
