# Wycofanie z rynku i test wycofania w PROTRIMA

Data: 29.11.2026 · Gałąź: `feat/protrima-karta-pk-20261129` (krok 3 z 3; stoi na śledzeniu partii z kroku 2)

## Po co

Instrukcja oPRP 2.7 „Wycofanie z rynku” (księga HACCP 2026.01.525) opisuje: sztab kryzysowy i telefon 24 h, dane środka spożywczego (nazwa, TPS, partia, ilość wyprodukowanej partii, miejsca sprzedaży, stany magazynowe), komunikat do odbiorców z prośbą o potwierdzenie, ponowienie po 24 h bez odpowiedzi, monitorowanie ilości wycofanej, współpracę z PLW, raport końcowy z analizą przyczyn i oceną przebiegu. **Wycofanie uznaje się za zakończone po rozliczeniu ilościowym** (wyprodukowano = wysłano, zwrócono, zutylizowano lub uznano za nieodzyskiwalne). Raz w roku zakład robi **test wycofania w maks. 4 godziny** i sporządza raport. Zapisy przechowuje się **min. 5 lat**.

Dziś to papier i telefon. Moduł prowadzi przez procedurę krok po kroku i sam liczy bilans. Właściciel 29.11: „zrób kartę i śledzenie i resztę” — decyzje poniżej są decyzjami projektanta.

## Co zbudować

### Sprawa wycofania (albo testu)

- Zakładana z wyniku śledzenia partii (przycisk „Wycofanie” / „Test wycofania” na ekranie śledzenia) albo z modułu przez wpisanie partii. Numer `W/N/RR` (test: `T/N/RR`), licznik roczny.
- **Migawka** wyniku śledzenia w chwili założenia (partie, bilans, odbiorcy z kontaktem) — sprawa nie zmienia się, gdy później zmienią się dane w systemie.
- Pola z procedury: przyczyna (fizyczna / biologiczna / chemiczna / wynik kontroli urzędowej / reklamacja / inna + opis), inicjator (zakład / laboratorium / reklamacja klienta / z urzędu), zasięg (hurt / detal / HRI / konsument), osoba odpowiedzialna (sztab; domyślnie właściciel), telefon 24 h, nazwa wyrobu, opakowanie, TPS (z migawki).
- **Odbiorcy** (z migawki, można dopisać): dla każdego — komunikat wysłany (kiedy, jak: telefon / e-mail / list polecony), potwierdzenie (kiedy, kto potwierdził), u odbiorcy zgłoszono (szt), zwrócono (szt), zutylizowano u odbiorcy (szt), nieodzyskiwalne / skonsumowane (szt), uwagi. Brak potwierdzenia po 24 h od wysłania → czerwone „ponów komunikat”.
- **Stany w zakładzie**: z migawki „w mroźni”; zakład oznacza zablokowane i zutylizowane w zakładzie (szt).
- **PLW**: kiedy powiadomiono, kto, uwagi; telefony służb z procedury (PIW Kraków, WSSE Kraków) pokazane na ekranie.
- **Komunikat do odbiorcy**: tekst z procedury 2.7 wypełniony danymi sprawy (nazwa wyrobu, partia, TPS, opakowanie, telefon 24 h), do skopiowania i do druku dla każdego odbiorcy z nagłówkiem „PILNE WYCOFANIE PRODUKTU SPOŻYWCZEGO”.
- **Bilans wycofania**: wyprodukowano = zwrócono + zutylizowano (u odbiorców i w zakładzie) + nieodzyskiwalne + zablokowane w zakładzie + nierozliczone. „Zakończ” aktywne dopiero, gdy nierozliczone = 0 (ostrzega, nie blokuje: można zakończyć z wyjaśnieniem — jak w karcie PK).
- **Chronologia**: każda zmiana zapisuje zdarzenie (czas, kto, co) — podstawa raportu.
- **Raport końcowy A4**: dane sprawy, chronologia, odbiorcy z potwierdzeniami, bilans, analiza przyczyn i działania zapobiegawcze (pola tekstowe), ocena przebiegu; dla testu: czas od rozpoczęcia do rozliczenia i wynik „zmieszczono się w 4 h” albo „przekroczono”.
- **Test wycofania**: ten sam przebieg z oznaczeniem TEST (żadnych realnych komunikatów — tekst komunikatu ma dopisek „TEST”), licznik czasu od startu; przypomnienie w module, gdy od ostatniego testu minęło > 11 miesięcy.
- **Archiwum**: lista spraw; sprawy nie da się usunąć (5 lat).

## Rozważone sposoby

| Sposób | Dlaczego tak / nie |
|---|---|
| **Sprawa z migawką śledzenia + odbiorcy jako wiersze do odhaczania (wybrany)** | Odpowiada krokom procedury 2.7, bilans liczony sam, migawka chroni dokument przed zmianą danych. |
| Tylko raport z wyniku śledzenia | Nie prowadzi przez potwierdzenia i rozliczenie ilości — a to warunek zakończenia wycofania. |
| Wysyłka komunikatów e-mailem z systemu | Procedura każe dzwonić i wysyłać listem/e-mailem z potwierdzeniem; serwer nie ma skonfigurowanej poczty, a wysyłka z systemu to osobny projekt. Tekst do skopiowania wystarcza. |

## Dane

- `recall_cases(id, number, kind 'wycofanie'|'test', status 'otwarta'|'zakonczona', start_typ, start_klucz, snapshot JSONB, product_name, packaging, tps, reason_kind, reason_text, initiator, scope, responsible, phone_24h, plw_notified_at, plw_notes, plant_blocked_szt, plant_utilized_szt, cause_analysis, preventive_actions, assessment, close_note, started_at, closed_at, created_by)`.
- `recall_recipients(id, case_id, client_id, name, address, phone, email, contact, shipped_szt, shipped_kg, documents JSONB, bez_hdi, notified_at, notified_how, confirmed_at, confirmed_by, reported_szt, returned_szt, utilized_szt, unrecoverable_szt, notes, seq)`.
- `recall_events(id, case_id, at, by_subject, text)`.

## Zasady

- Nic nie znika: brak usuwania spraw i odbiorców (odbiorcę dopisanego przez pomyłkę oznacza się „nie dotyczy” w uwagach i 0 szt).
- Repo publiczne: testy na danych fikcyjnych; numery telefonów służb pochodzą z publicznej procedury zakładu.

## API

`POST /api/wycofanie` (start z `typ`, `klucz`, `kind`), `GET /api/wycofanie` (lista), `GET /api/wycofanie/{id}`, `PUT /api/wycofanie/{id}` (pola sprawy), `PUT /api/wycofanie/{id}/odbiorcy/{rid}`, `POST /api/wycofanie/{id}/odbiorcy` (dopisz), `POST /api/wycofanie/{id}/zakoncz` (`uwagi` przy nierozliczonych).
