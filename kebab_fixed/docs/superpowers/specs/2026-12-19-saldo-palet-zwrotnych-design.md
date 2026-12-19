# Saldo palet zwrotnych przy wydaniu kartonów

Data: 2026-12-19 · Gałąź bazowa: `feat/protrima-przyciski-20261219` (prod serwer 0bec494f, PROTRIMA 0.21.6)

## Po co

Właściciel (19.12): każdy karton wyrobu stoi na jednej palecie. Jeśli przy ważeniu w mroźni
zaznaczono paletę zwrotną, klient jest nam ją winny. System ma prowadzić saldo palet per klient
i przy każdym wyjeździe (np. YALCIN 15 palet) drukować — **w dokumentach kursu do wysyłki**, obok
WZ/CMR/HDI — druk taki jak „WZ na pojemniki” ze starego MES: wydane teraz + saldo łączne.

Dziś: księga nośników zwrotnych i druk „WZ na POJEMNIKI” istnieją (przyjęcia surowca, ręczne WZ),
ale WZ z kursu (po załadunku) nie księguje palet i nikt nie liczy ich z ważeń.

## Cele

- Palety zwrotne z kursu księgują się same po zakończeniu załadunku — bez pamiętania.
- Druk „WZ na palety” (układ istniejącego druku „WZ na POJEMNIKI”: dwie kopie A4, kolumny
  Dostawa/odbiór · Zwrot (puste, długopisem) · Saldo po dokumencie) jest w dokumentach kursu
  i w zakładce Dokumenty zamówienia, do wydruku/PDF razem z resztą papierów.
- Biuro może poprawić liczbę wydanych palet (pomyłka rodzaju przy ważeniu) i wpisać zwrot.

## Nie-cele

- Bez zmian w liczeniu pojemników E2 surowca i w przyjęciach.
- Bez nowego modułu salda — istniejąca księga (`container_movements`, `container_ledger_service`)
  i istniejące widoki salda kontrahenta.
- Bez faktur/kaucji za palety.

## Anty-cele

- Błąd księgowania palet blokuje zakończenie załadunku (kurs musi pojechać zawsze).
- Zmiana ustawień rodzajów palet przepisuje historię (stare kursy liczą się po nowemu).
- Podwójne księgowanie tego samego kursu (ponowne zakończenie, dogranie, odświeżenie).

## Podejścia (wybór właściciela: 1)

1. **Samo po załadunku** — wybrany. Przy zakończeniu załadunku system liczy kartony klienta na
   paletach zwrotnych, księguje, tworzy druk w dokumentach kursu; biuro poprawia, gdy trzeba.
2. Biuro wystawia przyciskiem z podpowiedzianą liczbą — pewniejsza liczba, ale łatwo zapomnieć.
3. Tylko wydruk bez księgowania — brak salda łącznego, odrzucone.

## Decyzje właściciela

- **Ustawienia rodzajów palet** (Biuro → Ustawienia firmy → „Palety do ważenia”, `PaletyMrozniCard`)
  dostają ptaszek **„zwrotna”**. Zwrotne: **EURO**, **Plastikowa zwrotna**. Bezzwrotne:
  **Drewniana** (dziś „Jednorazowa”), **Plastikowa jednorazowa**.
- 1 karton = 1 paleta.
- Zwrot pustych jak dotąd: kierowca przywozi podpisaną kopię, biuro wpisuje zwrot przy dokumencie
  (istniejące `settle_doc`), reszta zostaje na saldzie.
- Druk w dokumentach kursu do wysyłki.

## Projekt

### Ustawienia
- Rodzaj palety (`app_settings` „pallet types”, `normalize_pallet_types`) zyskuje pola
  `returnable: bool` (domyślnie false) i `assetType` — rodzaj w księdze (`pallet_euro`,
  `pallet_plastic`, `pallet_wood`, `pallet_other`; tylko dla zwrotnych).
- Migracja danych (jednorazowo, bez nadpisywania tego, co ustawiono): `euro` → returnable,
  `pallet_euro`. „Plastikowa zwrotna” dodaje właściciel w ustawieniach (wymaga tary od–do,
  której nie znamy) z ptaszkiem i rodzajem `pallet_plastic`. *(Decyzja projektanta.)*
- Ważenie zapisuje w `cold_storage_weighings` także `pallet_returnable` i `pallet_asset_type`
  (stan z chwili ważenia) — historia nie zmienia się po zmianie ustawień.

### Księgowanie przy zakończeniu załadunku
- W `finalize_loading` (ta sama ścieżka obsługuje HMI i „Załaduj na auto z biura”), w osobnym
  SAVEPOINT jak `reszta_dostawy`: dla każdego zamówienia kursu policz kartony faktycznie załadowane
  tym kursem, których **ostatnie ważne ważenie** miało paletę zwrotną → liczba per `assetType`.
- Kontrahent salda = odbiorca zamówienia, rozpoznany jak w istniejącym druku z WZ
  (`resolve_partner_by_nip` / `_container_partner_for_buyer`).
- Gdy liczba > 0: utwórz `container_doc` (status „oczekuje”, `linked_sources` = kurs + zamówienie,
  lines = wydane per rodzaj, zwrot pusty) i zaksięguj ruch ujemny (wyjechało od nas) przez
  `book_assets`/`book_target` — różnicowo, więc ponowne zakończenie tego samego kursu nie dubluje.
- Jeden dokument **na klienta na kurs** (właściciel: „przy każdym wyjeździe YALCIN 15 palet”): dwa zamówienia tego samego klienta w jednym kursie → jeden druk z sumą; dwóch klientów → dwa druki.
- Kartony bez ważenia („zważ później”) nie są liczone; na dokumencie uwaga „N kartonów bez ważenia
  — nie policzone, popraw liczbę jeśli trzeba”. *(Decyzja projektanta.)*
- Błąd → ROLLBACK TO SAVEPOINT, log, uwaga na zamówieniu; kurs kończy się normalnie.
- Anulowanie WZ kursu → istniejące `cancel_docs_for_source` anuluje też druk palet i cofa księgowanie.

### Poprawka biura
- Nowa akcja przy druku palet: **„Popraw wydane”** (liczba per rodzaj) — przelicza księgowanie
  różnicowo (`book_target`), zapisuje historię. Dozwolona, dopóki dokument „oczekuje”.
- Wpisanie zwrotu — istniejące `settle_doc`.

### Dokumenty kursu (PROTRIMA)
- Endpoint dokumentów kursu i zakładki Dokumenty zamówienia zwraca też `palety` (lista druków:
  id, numer, data, wydano, saldo po).
- `papieryPozycji` dodaje papier „WZ na palety” z URL do PDF (nowy route
  `/containers/docs/{id}/pdf` — `render_url_to_pdf` istniejącej strony
  `/office/pojemniki/:id/druk?pdf=1`, jak WZ/HDI).
- Na wierszu druku palet w zakładce Dokumenty: „Popraw wydane…” i „Wpisz zwrot…”.

### Druk
- Istniejący `ContainerDocPrintPage` (A4, dwie kopie, saldo narastająco zamrożone przy wystawieniu).
  Tytuł zależny od zawartości: same palety → „WZ na PALETY”, inaczej bez zmian. *(Decyzja projektanta.)*

## Ograniczenia

- Repo publiczne: fikcyjne dane w testach.
- Wdrożenie: backend (migracja + księgowanie + PDF), stary panel biura (ustawienia palet — część
  frontendu webowego wdrażana z backendem), PROTRIMA 0.21.7 (papiery). Kiosk magazynu bez zmian
  (wybiera rodzaj palety jak dziś).
- Kopia bazy przed wdrożeniem; zrzuty do zgody przed wdrożeniem UI.

## Zostawione budowniczemu

- Nazwy kolumn/pól, kształt odpowiedzi endpointów, etykiety drobnych przycisków.
- Czy „ostatnie ważne ważenie” bierze z `cold_storage_weighings` po `container_id` (zalecane).

## Do sprawdzenia przez właściciela (decyzje projektanta)

- Kartony bez ważenia nie liczą się do palet (uwaga na druku, biuro poprawia).
- „Plastikową zwrotną” dopisujesz sam w ustawieniach (z tarą); EURO ustawię jako zwrotną od razu.
- Tytuł druku „WZ na PALETY”, gdy są same palety.

## Rozstrzygnięcia po przeglądzie budowniczego (decyzje projektanta)

1. **Osobne źródło w księdze** dla wydania: `source_type='kurs_palety'`, `source_id='{kurs}:{partner_id}'`
   (stałe dla kursu i klienta) + wpis w `SOURCE_LABELS` („Wydanie palet z kursu”). Nie przez
   `create_doc`/`linked_sources` — tam wydanie z odnośnikiem księguje 0, a `settle_doc` nadpisałby wydanie.
   Nowa funkcja `wystaw_palety_kursu(conn, kurs, partner_id, liczby)` tworzy/aktualizuje dokument
   i księguje −N pod tym źródłem.
2. **Zwrot** (`settle_doc`) dla druku palet księguje **+N** pod źródłem `container_doc` — znak wymuszony
   dla druków z kursu (pole na dokumencie, np. `kind='palety_kursu'`), nie z `_sources_sign`.
3. **Ponowne zakończenie tego samego kursu**: aktualizuje istniejący dokument „oczekuje” (lines,
   `balance_after`) i doksięgowuje różnicę; żadnego drugiego dokumentu (unikalność kurs+partner).
   Gdy dokument jest już rozliczony — różnica i tak idzie do księgi pod tym samym źródłem, dokument
   zostaje, uwaga na zamówieniu.
4. **Anulowanie**: druk palet anuluje się ręcznie (istniejące „Anuluj” przy dokumencie — rozszerzone
   o wyzerowanie źródła `kurs_palety`) albo gdy kurs zostaje cofnięty w całości. Anulowanie WZ kursu
   nie rusza palet (palety fizycznie wyjechały).
5. **Wstecz**: istniejące ważne ważenia uzupełnione migracją z `pallet_type_id` (`euro` → zwrotna,
   `pallet_euro`) — palety już stojące w mroźni liczą się od razu.
6. **Karton bez ważnego ważenia** (niezważony albo ważenie unieważnione po przepakowaniu) — nie liczy
   się; uwaga na dokumencie z liczbą takich kartonów. Puste palety-widma (bez towaru) nie liczą się.
7. **Księgowanie dla każdego zamówienia kursu** z `_loaded_pallets`, niezależnie od gałęzi WZ
   (`continue`, istniejące WZ) w `finalize_loading`.
8. **Klient bez `client_id`** (zamówienie ręczne): bez księgowania, uwaga na zamówieniu — żadnego
   tworzenia kontrahenta po samej nazwie.
9. **Ustawienia**: `normalize_pallet_types` przyjmuje i zachowuje `returnable`/`assetType`;
   `PaletyMrozniCard` pokazuje ptaszek „zwrotna” i wybór rodzaju w saldzie (EURO / plastikowa /
   drewniana / inna). Nazwy rodzajów zostają, jak są w ustawieniach (właściciel może przemianować
   „Jednorazowa” na „Drewniana” w ustawieniach).
10. Historia poprawek: wiersze księgi (notatka + kto) wystarczą.
