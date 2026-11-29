# Na żywo — etap 1 (fundament + Pulpit/załadunek + statystyki rozbioru)

**Intencja (właściciel 29.11):** „czy w moim MES może być wszędzie live, a nie odświeżanie co 10–15 s?”.
Etap 1 = fundament push + dwa ekrany, na których różnicę widać najbardziej. Etapy 2 (reszta PROTRIMA)
i 3 (tablety/kiosk) osobno.

## Cele / nie-cele
- Cel: zmiana zapisana na hali widoczna w PROTRIMA < ~1–2 s, bez pytania serwera co kilka sekund.
- Cel: zerwane łącze nie zamraża ekranu — wolne odświeżanie zapasowe (60 s) + automatyczne wznowienie.
- Nie-cel: przesyłanie danych przez kanał (kanał niesie tylko nazwę tematu; dane jak dotąd przez REST,
  z tymi samymi uprawnieniami). Nie-cel: tablety, kiosk, stary MES (etap 3).
- Anty-cel: lawina zapytań przy serii ważeń (kilkadziesiąt zmian na sekundę) — sygnały scalane.

## Podejście (wybrane)
PostgreSQL LISTEN/NOTIFY → strumień SSE z backendu → PROTRIMA odświeża ekran tematu.
Odrzucone: WebSocket (dwukierunkowość niepotrzebna, więcej kodu, nginx wymaga Upgrade), krótkie
odpytywanie co 1–2 s (obciąża serwer 2 CPU przy wielu oknach, nadal nie „od razu”).

## Projekt
- Baza: funkcja `mes_zmiana()` + triggery FOR EACH STATEMENT (AFTER INSERT/UPDATE/DELETE) → `pg_notify('mes_zmiany', '<temat>')`.
  - `rozbior`: deboning_entries, deboning_take_weighings, deboning_settlement_weighings, batch_byproducts,
    deboning_entry_corrections, byproduct_weighing_corrections.
  - `zaladunek`: order_pallets, order_pallet_items, stock_cartons, vehicle_loading_orders, client_orders, vehicles.
  - Tworzone tylko, gdy tabela istnieje i triggera brak (bez blokad przy każdym starcie).
- Backend: na proces jeden wątek nasłuchu (osobne połączenie, LISTEN), start leniwy przy pierwszym
  subskrybencie, wznowienie po błędzie. `GET /api/live/zmiany` (każdy zalogowany) — SSE:
  `event: hello` na start, `data: <temat>` (scalane w oknie 250 ms), `: ping` co 20 s,
  nagłówki `Cache-Control: no-cache`, `X-Accel-Buffering: no` (nginx nie buforuje; proxy_read_timeout 120 s > ping).
- PROTRIMA: jedno połączenie na okno (fetch + strumień, bo EventSource nie wysyła nagłówka Bearer).
  `subscribeLive(temat, cb)`; wznowienie 1→2→5→15 s; po wznowieniu sygnał do wszystkich tematów (żeby
  nadrobić zmiany z przerwy). Hook `useNaZywo(tematy, refetch, {aktywny})`: odświeżenie od razu,
  najwyżej raz na 1 s (końcowe odświeżenie po serii), zapas co 60 s.
- Ekrany: statystyki rozbioru (gdy okres obejmuje dziś i karta aktywna) i Pulpit „Załadunek na żywo”.
  Napis: „na żywo” (połączenie jest) / „odświeżane co minutę — brak połączenia na żywo”.

## Ustalenia moje (do sprawdzenia przez właściciela)
- Kanał bez danych, tylko tematy → bez nowych uprawnień; „każdy zalogowany”.
- 60 s zapasu, 1 s minimalnego odstępu między odświeżeniami.
