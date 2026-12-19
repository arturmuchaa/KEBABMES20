# Ważalnia i masownia — dwa stanowiska zamiast jednego HMI

Data: 19.12.2026 · Zatwierdzone przez właściciela w rozmowie (droga A, tolerancja 1% w granicach 10–50 g).

## Po co

Od 1.01.2027 cały zakład ma iść przez program: przyjęcie → rozbiór → ważenie przypraw → mieszanie → produkcja,
z kontrolą surowca i partii na każdym kroku. Karta realizacji produkcji (oPRP 2.5.1) ma się spinać sama
z faktów z hali, a nie z podpowiedzi biura.

Dziś ważenie przypraw i masowanie są w jednym programie na jednym stanowisku, a w zakładzie to dwa pomieszczenia.
Do tego program nie wie, z której dostawy (DF) wzięto przyprawę: magazyn przypraw schodzi dopiero przy zamknięciu
masowania, teoretycznie z receptury, po kolei od najstarszej dostawy (`mixing_service.finish_mixing_session`),
a karta PK zgaduje dostawy podpowiedzią FIFO (`karta_pk/dostawy.py`).

## Jak pracuje hala (słowa właściciela)

- Ważalnia: osoba naważa przyprawy do worków pod plan masowania i pod masownicę (np. 200 kg albo 600 kg)
  i zanosi do pomieszczenia masowania.
- Masownia: pracownicy wlewają wodę z węża przez przepływomierz w żądanej ilości, wsypują przygotowaną
  mieszankę, mieszają na jednolitą masę, potem dodają mięso.
- Ważalnia ma komputer, wagę i drukarkę. Masownia ma komputer; skaner być może później.

## Cele

1. Dwa stanowiska w jednym programie „Masowanie”: tryb **Ważalnia**, tryb **Masownia**, tryb **Oba** (jak dziś).
2. Ważalnia zapisuje każdą przyprawę z dostawą, z której ją wzięto, i z faktycznie zważoną ilością.
3. Masownia zużywa paczkę przypraw wskazaną z listy albo skanem i mięso zgodnie z bramką biura.
4. Magazyn przypraw schodzi o to, co faktycznie zważono, z tej dostawy, którą wybrano.
5. Karta PK i śledzenie partii biorą dostawy przypraw z zapisów ważalni.

## Poza zakresem (teraz)

- Automatyczny odczyt przepływomierza (RS-485) — woda wpisywana ręcznie jak dziś.
- Zmiany w rozbiorze, produkcji, magazynie wyrobów.
- Opakowania na karcie PK zostają na podpowiedzi FIFO (nie przechodzą przez ważalnię).

## Antycele (porażka, nawet jeśli „działa”)

- Paczka przypraw lub jej pozycja zapisana bez zważenia.
- Przyprawa zdjęta z magazynu dwa razy (raz przy paczce, drugi raz przy zamknięciu masowania).
- Masownia wpuszcza mięso z partii innej niż wskazana przez biuro.
- Aktualizacja wyłącza dzisiejszą pracę hali, zanim ktoś ustawi tryb stanowiska.

## Podejścia

- **A. Jeden program, tryb stanowiska ustawiany na komputerze (wybrane).** Jedna aktualizacja, wspólne poprawki,
  zapasowy komputer przestawia się w minutę. Tory w obecnym HMI już są rozdzielone (paczki przypraw vs załadunek).
- B. Dwa osobne programy Tauri — pełna separacja, ale podwójne budowanie i kanały aktualizacji. Odrzucone:
  dodatkowa robota przy krótkim terminie, bez zysku dla hali.

## Decyzje właściciela

### Tryb stanowiska
- Ustawiany raz na komputerze (menu serwisowe — przytrzymanie nagłówka), pamiętany na urządzeniu.
- Ważalnia widzi tylko tor przypraw; Masownia tylko tor masownic; Oba = dzisiejszy ekran.
- Domyślnie po aktualizacji: **Oba** — hala pracuje jak dotąd, dopóki nie przestawimy komputerów (decyzja wykonawcy,
  wynika z antycelu).

### Ważalnia
- Kolejka z planu masowania (plan dnia), wybór zlecenia i wielkości wsadu (200 / 600 kg / reszta) — jak dziś.
- Wszystko przechodzi przez wagę, jak dziś. Bez odczytu wagi w tolerancji pozycja się nie zamyka.
- **Tolerancja: 1% ilości przyprawy, nie mniej niż 10 g i nie więcej niż 50 g**
  (`min(max(0,01 × ilość, 0,010 kg), 0,050 kg)`), zamiast stałych 0,05 kg — duże przyprawy nigdy luźniej niż dziś
  (właściciel 19.12: 0,5 kg → ±10 g, 3 kg → ±30 g, 9 kg → ±50 g).
- **Dostawa przy każdej przyprawie:** program podpowiada najstarszą dostępną dostawę (DF), lista pokazuje każdą
  z datą przyjęcia, stanem i terminem przydatności; najstarsza na górze, oznaczona „podpowiedź”.
  Pracownik może wybrać inną jednym dotknięciem i wtedy podaje powód:
  „najstarsza zastawiona / niedostępna”, „otwarty worek z innej dostawy”, „inny powód”.
  Zapis: kto, kiedy, podpowiedziana dostawa, wybrana dostawa, powód.
- Nie da się wybrać dostawy przeterminowanej ani takiej, której stan w systemie nie wystarcza.
  Gdy jedna dostawa nie wystarcza, pozycję waży się w dwóch częściach z dwóch dostaw (decyzja wykonawcy).
- Na koniec liczba worków i druk etykiety paczki z kodem kreskowym (numer paczki), jak dziś plus kod.

### Masownia
- Kolejność: wybór masownicy i zlecenia → paczka przypraw → woda → (mieszanie) → mięso → start.
- **Paczka przypraw:** wybór z listy gotowych paczek dla tego zlecenia/wielkości albo skan etykiety. Skan paczki
  innego zlecenia lub innej wielkości jest odrzucany z komunikatem.
- **Woda:** litry z przepływomierza wpisywane ręcznie, okno ±0,5 l jak dziś.
- **Mięso:** jeśli biuro wskazało partie do zlecenia, przechodzą tylko te — inna partia (z listy lub ze skanu)
  jest zatrzymana z komunikatem. Jeśli biuro nie wskazało, pracownik wybiera albo skanuje paletę i system
  zapisuje, co zużyto (obecna bramka `meatGate.ts` + skan).
- Odbiór, palety M, etykiety — bez zmian.

### Magazyn przypraw i karta PK
- Przyprawa schodzi z magazynu przy **zamknięciu paczki** w ważalni: zważona ilość z wybranej dostawy
  (`ingredient_stock`), z ruchem magazynowym wskazującym paczkę.
- Zamknięcie masowania nie zdejmuje już przypraw, które przyszły w paczce z zapisanymi dostawami; stara ścieżka
  teoretyczna zostaje tylko dla wsadów bez takiej paczki (stare dane, przyprawy ważone przy maszynie bez dostaw).
- Anulowanie niezużytej paczki oddaje przyprawy na te same dostawy.
- Karta PK: gdy wsady dnia mają paczki z dostawami, rozpis przypraw jest z faktów (bez podpowiedzi);
  w przeciwnym razie zostaje dzisiejsza podpowiedź FIFO.

## Zostawione wykonawcy

- Format kodu na etykiecie paczki (Code128 lub DataMatrix, jak etykiety z 18.12) i zawartość skanu palety mięsa —
  użyć tego, co już drukują etykiety palet.
- Kształt zapisu dostaw w paczce (kolumny vs JSON w `mixing_spice_carts.ingredients`), byle zapytania karty PK
  i śledzenia mogły z niego czytać.
- Gdzie dokładnie wpiąć pomijanie odejmowania w `finish_mixing_session` / `finish_charge`.
- Wygląd listy dostaw — zgodny z obecnym motywem HMI (duże kafelki pod rękawice), zrzuty do akceptacji.

## Wymagane przed wdrożeniem

- Zrzuty obu trybów do akceptacji właściciela.
- Próba na kopii produkcji: jedna partia od paczki w ważalni do karty PK, karta spina się bez podpowiedzi.
