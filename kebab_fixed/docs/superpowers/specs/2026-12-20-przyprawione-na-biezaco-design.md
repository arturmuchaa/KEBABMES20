# Przyprawione schodzi na bieżąco przy skanie — projekt (20.12.2026)

## Po co
Od 1.01.2027 cały przepływ ma iść przez program. Dziś kebab wchodzi na magazyn przy skanie,
ale mięso przyprawione schodzi dopiero przy potwierdzeniu dnia przez biuro — na prod nie
użyto go ani razu, więc przyprawione wisiało tygodniami (23 t wyzerowane 20.12). Planowanie
i Karta PK potrzebują prawdziwego stanu w ciągu dnia.

## Ustalenia z właścicielem
- Masowanie: mięso z/s już schodzi przy zakończeniu partii na HMI — bez zmian.
- **Teraz wariant A:** każda zeskanowana sztuka zdejmuje swoją wagę z etykiety (np. 20 kg).
  Ubytek wychodzi na koniec dnia (pkt 3 „Zamknięcie dnia”: zważ resztę / zamknij partię).
- **Po ok. miesiącu wariant B:** waga + % straty receptury, gdy z danych będzie widać realny
  procent (1% czy więcej). Procent i jego pomiar wchodzą w pkt 4 (bilans kg) — nie teraz.

## Podejścia
- A (wybrane): zdjęcie przy skanie, waga z etykiety.
- B (później): waga + % straty receptury.
- C (odrzucone): zostawić na koniec dnia, wymusić potwierdzenie biura — stan w ciągu dnia dalej fałszywy.

## Jak działa (A)
1. **Zdejmujemy z partii z etykiety — i tylko z niej** (właściciel, 20.12): partia przyprawionego
   jest przypisana każdej sztuce już w planowaniu i wydrukowana na etykiecie; kierownik pilnuje,
   jakie mięso daje do danej pozycji i sztuki. Skan sztuki (planned → produced) w tej samej
   transakcji zdejmuje `weight_kg` z partii `finished_units.batch_no` (ta z `batch_allocation`
   linii planu — zjada rezerwację). Sztuka mieszana (PM) zdejmuje z partii źródłowych wg `parts`
   (kg na sztukę = kg partii / liczba sztuk). Bez szukania innej partii.
2. Ruch magazynowy OUT „seasoned”, źródło `produkcja`, id sztuki; sztuka zapamiętuje, z których
   partii i ile wzięła (do cofnięcia skanu i śledzenia).
3. **Brak kg w partii z etykiety nie blokuje hali** (decyzja wykonawcy: hala musi pracować).
   Zdejmuje się, ile jest, brakujące kg zapisują się przy sztuce i pokazują jako ostrzeżenie
   w Planowaniu („partia 783 z etykiety nie ma już mięsa w programie — sprawdź, co poszło do
   produkcji”) — do wyjaśnienia w Zamknięciu dnia.
4. Cofnięcie skanu oddaje kg do tych samych partii.
5. Potwierdzenie dnia (`finish_day`) zdejmuje już tylko za sztuki niezeskanowane — bez podwójnego
   zdjęcia. Status „zakończony” z biura dalej tylko zwalnia resztę rezerwacji.

## Poza zakresem
Ważenie reszty i zamykanie partii (pkt 3), % straty i bilans kg (pkt 4), zmiany w masowaniu.

## Dla wykonawcy
Szczegóły kolumn (np. `finished_units.seasoned_alloc` JSONB), nazwa źródła ruchu, tekst ostrzeżenia.
