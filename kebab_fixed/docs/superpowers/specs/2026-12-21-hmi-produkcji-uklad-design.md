# HMI produkcji — czytelna pozycja i wpis „kto ile zrobił” (21.12.2026)

Status: wygląd zaakceptowany przez właściciela 21.12.2026.

## Po co

Kierownik czyta plan z daleka i wpisuje w rękawicy. Najważniejsze na pozycji:
sztuki, kg, rodzaj, receptura i partia mięsa. Do tego tuleja. Wpis pracownika
to kebaby, które WYKONAŁ (20 × 40 kg: A 5 szt., B 10 szt., C 5 szt.), a nie
wydane tuleje. Zastępuje to decyzję „wydawanie tulei” z 19.12.

## Rozważane układy

1. Nowy ekran skupiony na tulejach — odrzucony przez właściciela: tuleja
   przysłaniała to, co ważne.
2. **Wybrany:** dotychczasowy układ (plan po lewej, panel po prawej),
   poprawiona treść wiersza i kafelków osób.

## Wiersz planu

- `szt × kg` i klient; receptura, rodzaj (bez słowa „KEBAB”) i tuleja;
  partia mięsa; zrobione/plan i „zostało N”, „skan N”, „✓ gotowe” albo
  „bez etykiet”.
- Pozycja bez przypisanej partii pokazuje czerwone „brak”. W wierszu widać
  dwie partie, w panelu trzy; przy większej liczbie stoi „+N”, a pełna lista
  jest w szczegółach.
- „Zostało” liczy się od ZROBIONYCH, tak samo w wierszu i w sumie receptury.

- Rozmiary zależą od szerokości kolumny. W najniższym wierszu (np. 20 pozycji
  na 1280×720) zostają sztuki × kg, receptura, tuleja, jedna partia („+N”)
  i zrobione/plan; klient, rodzaj i „zostało” stoją w panelu.
- Bez przewijania: 30 pozycji na 1366×768 i 1920×1080, 24 na 1280×720.
  Powyżej lista przewija się i mówi to wprost.

## Panel

- Nagłówek: sztuki × kg, receptura i rodzaj, klient i tuleja, partia,
  zrobione / zostało / skan.
- Kafelek osoby: imię, w górnym rogu kg z całego dnia, na dole sztuki i kg
  z tej pozycji. Dwie osoby o tym samym imieniu mają inicjał nazwiska.
  W wąskim panelu (1280–1366), gdy imię i suma mają razem ponad 8 znaków,
  suma schodzi do dolnego rogu zamiast kg z pozycji, żeby imię się nie ucięło.
- Przytrzymanie osoby: lista tego, co dziś zrobiła (kg, sztuki, razem,
  receptura, partia, godziny). Nie wybiera osoby, wstrzymuje skaner.
- Jeden pasek pod licznikiem: wynik zapisu i „Cofnij”. Gdy cofany wpis nie
  jest tym z komunikatu, przycisk podaje osobę i ilość.

## Bez zmian

Zapis na serwer (`qtyDone`, `workerEntries`), próg skanu przy odejmowaniu,
przerwy, foliowanie, zakończenie dnia. Backend i baza bez zmian.
