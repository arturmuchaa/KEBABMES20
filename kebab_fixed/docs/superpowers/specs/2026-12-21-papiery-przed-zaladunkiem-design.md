# Papiery z podziału przed załadunkiem

Zaakceptowane przez właściciela 21.12.2026 („tak”).

## Po co
Pilne wysyłki (POLAT, ROJPAK, ZAGROS 22.12): biuro musi wystawić papiery z podziału
(ile na fakturę, ile na WZ) ZANIM magazyn zeskanuje załadunek, a magazyn ma potem skanować
normalnie. Dziś „Wystaw komplet dokumentów” odmawia: „Brak potwierdzonego załadunku —
dokumenty można wystawić tylko na zeskanowany towar”.

## Ustalenia
- To samo okno „Podziel wysyłkę na fakturę i WZ”: zapisz podział → wystaw komplet.
- Bez skanu powstają z rozpisu zamówienia: WZ dla klienta (część niefakturowana), HDI
  (całość, do faktury na życzenie, usługa), CMR (całość i do faktury) — z numerami, do druku.
- Bez skanu NIE powstaje WM: stan magazynu się nie zmienia, zamówienie zostaje otwarte,
  magazyn skanuje normalnie.
- Po skanie Papiery kursu przejmują TE SAME numery, przeliczają je ze skanów, a WM zdejmuje
  stan i zamyka zamówienie. Rozjazd skanu z rozpisem — jak dziś (pokrycie / ostrzeżenie).

## Podejście
Wzorzec istniejącego HDI wstępnego (`header.preliminary`, `loading_id IS NULL`, przejmowany
przez pierwszy zakończony kurs). Nowy znacznik `przed_zaladunkiem` na `wz_documents`
i `cmr_documents`. Ten sam przycisk: gdy zamówienie nie ma skanu ani kursu, komplet idzie
ścieżką „przed załadunkiem”.

## Decyzje wykonawcy
- Gdy zamówienie ma już kurs (załadunek w toku albo zakończony) — dotychczasowa ścieżka.
- Edycja zamówienia po papierach przed załadunkiem zablokowana jak po zwykłych (anulowanie
  dokumentów podziału zdejmuje też wstępne).
- Papiery kursu po skanie podpowiadają kg na fakturę z zapisanego podziału.
