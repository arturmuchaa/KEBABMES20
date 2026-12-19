# Karta PK — weryfikacja na kopii produkcji (29.11.2026)

Kopia: `przed-hala-20261129.dump` z Falkensteina, wczytana lokalnie (Docker, baza `kebab_prodcopy_kartapk`), migracje z gałęzi `feat/protrima-karta-pk-20261129`.

| Dzień | Receptura | Karta | Wyrób kg | Mięso kg | Wyroby = finished_goods | Partie → przyjęcia | TPS |
|---|---|---|---|---|---|---|---|
| 27.11 | BEYAZ AFIYET | PK/3/11/26 | 6 620,0 | 5 298,1 | tak | 735→37/11, 736→38/11, 737→38/11 | 26.11.2027 |
| 27.11 | VATAN | PK/2/11/26 | 2 220,0 | 1 818,2 | tak | 743→42/11 | 26.11.2027 |
| 20.11 | BEYAZ AFIYET | PK/4/11/26 | 1 900,0 | 1 520,6 | tak | 720→26/11 | 19.11.2027 |
| 20.11 | KIRMIZI | PK/5/11/26 | 6 515,0 | 5 131,9 | tak | 720→26/11, 723→29/11, 728→33/11 (wsad `723/728` podzielony po równo) | 19.11.2027 |
| 20.11 | VATAN | PK/6/11/26 | 2 200,0 | 1 801,8 | tak | 719→26/11 | 19.11.2027 |
| 23.11 | BEYAZ | PK/7/11/26 | 3 200,0 | 2 563,1 | tak | 733→36/11 | 22.11.2027 |
| 23.11 | KIRMIZI | PK/8/11/26 | 4 049,0 | 3 189,4 | tak | 720, 723, 726, 733 → 26/11, 29/11, 31/11, 36/11 | 22.11.2027 |
| 23.11 | WROCŁAW | PK/9/11/26 | 3 550,0 | 3 287,5 | tak | 725→30/11, 726→31/11, 729→34/11 | 21.02.2027 |

- Wszystkie partie z numerów wyrobów istnieją w przyjęciach (0 nieznanych).
- TPS na karcie = TPS na HDI (np. HDI 38/11/26 i 44/11/26: partie `201126 719/720`, termin 19.11.2027).
- Numery PK na kopii zaczynają się od PK/2 — licznik `pk_202611` był już użyty przez starą kartę w MES; numeracja jest kontynuowana, nie zaczyna się od nowa.
- Przyprawy: na produkcji tylko 3 dostawy z przyjęciem DF, więc większość wierszy przypraw pokaże „brak dostawy” albo stan bez DF (`stan z … · faktura …`), dopóki biuro nie zacznie przyjmować przypraw w Przyjęciach DF. Tuleje i kartony mają przyjęcia DF regularnie.
