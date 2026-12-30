# Wspólny karton — jeden karton dla kilku klientów (30.12.2026)

**Po co.** Co ok. dwa tygodnie na jednym aucie jedzie jeden karton dla dwóch klientów
(np. ALFA 11 × 40 kg i BETA 9 × 40 kg). Do tej pory karton mógł należeć tylko do jednego zamówienia.

**Zasada (uzgodniona z właścicielem).** Jeden karton, jeden numer, jedna kartka, jedno ważenie, jedno
miejsce w mroźni, jeden skan. Zamówienia i dokumenty (WM, WZ/FV, HDI, CMR) zostają osobne.
Zwykłe kartony, kody i kartki bez zmian.

## Rozważone sposoby
1. **Wiersz `order_pallets` na każdego klienta, spięte `wspolny_id`, ten sam `carton_no` — wybrane.**
   Dokumenty, limity rozpisu i kompletność liczą się dalej per zamówienie, bez zmian.
2. Jedna paleta z pozycjami kilku zamówień — trzeba by przepisać każdy dokument; za duże ryzyko.
3. Dwie kartki na jednym kartonie — działa dziś, ale dwa skany i dwa ważenia; tego właściciel nie chce.

## Reguły
- Dołączenie: „te sztuki już są w kartonie” (zawartość bez zmian → numer, mroźnia i ważenie zostają)
  albo „dokładam sztuki” (karton z mroźni wyjeżdża, ważenie traci ważność).
- Skan dowolnej kartki kartonu (mroźnia, auto, cofnięcie) działa na wszystkich klientów w jednej transakcji.
- Auto: wszystkie zamówienia kartonu muszą być na aucie, inaczej odmowa z nazwą brakującego klienta.
- Zakończenie załadunku bez któregoś zamówienia wspólnego kartonu — odmowa.
- Przenoszenie, ujęcie sztuk, odłożenie, anulowanie zamówienia: najpierw „Rozdziel karton”.
- Rozdzielenie: najstarsza część trzyma numer, pozostałe to nowe pudła z nowym numerem; ważenie od nowa.
- Paleta zwrotna liczy się raz — klientowi, którego część powstała pierwsza.
