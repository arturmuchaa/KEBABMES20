import re
from typing import Any, Dict, List, Optional

from fastapi import HTTPException

from app.db import (cx_execute, cx_execute_returning, execute, query_all,
                    query_one, transaction)
from app.logging_config import get_logger
from app.models.clients import ClientCreate
from app.services.adresy import kraj_z_vat
from app.utils.ids import cuid, now_iso

logger = get_logger(__name__)


def client_short_name_sql(alias):
    """Short trade name (clients.display_name) for rows of `alias` that carry
    client_id/client_name. HMI operators cannot read /api/clients (office only),
    so the warehouse screens get the name from the server. Id first, else the
    exact full name (legacy rows); LIMIT 1 so a duplicate name never duplicates
    a carton. NULL when the catalogue has no trade name: show the full name."""
    return f"""LEFT JOIN LATERAL (
            SELECT NULLIF(BTRIM(cl.display_name), '') AS short_name FROM clients cl
             WHERE cl.id = {alias}.client_id OR (cl.name = {alias}.client_name AND {alias}.client_name <> '')
             ORDER BY (cl.id IS NOT DISTINCT FROM {alias}.client_id) DESC,
                      (NULLIF(BTRIM(cl.display_name), '') IS NULL), cl.id
             LIMIT 1) {alias}_cs ON true"""


# Dozwolone tryby nazwy pozycji HDI (kartoteka odbiorcy). Nieznany tryb
# wraca do domyślnego, żeby literówka nie zostawiła dokumentu bez nazwy.
HDI_NAME_MODES = ("type_recipe", "type", "recipe")


def _hdi_name_mode(value: str) -> str:
    v = (value or "").strip()
    return v if v in HDI_NAME_MODES else "type_recipe"


def list_clients() -> List[Dict]:
    """Kartoteka odbiorców razem z własnymi nazwami receptur — ekran kartoteki
    edytuje je w formularzu klienta, więc muszą przyjść tym samym żądaniem."""
    return query_all(
        """
        SELECT c.*, COALESCE(
                   (SELECT jsonb_agg(jsonb_build_object('recipe_id', n.recipe_id,
                                                        'name', n.name)
                                     ORDER BY n.recipe_id)
                      FROM client_recipe_names n WHERE n.client_id = c.id),
                   '[]'::jsonb) AS hdi_recipe_names,
               COALESCE(
                   (SELECT jsonb_agg(jsonb_build_object('product_type_id', p.product_type_id,
                                                        'recipe_id', p.recipe_id, 'name', p.name))
                      FROM client_product_names p WHERE p.client_id = c.id),
                   '[]'::jsonb) AS product_names
          FROM clients c
         WHERE c.active = true
         ORDER BY c.name
        """)


def _save_recipe_names(conn, client_id: str, names) -> None:
    """Podmień komplet własnych nazw receptur odbiorcy (pusta nazwa = kasuj).

    Formularz kartoteki przysyła CAŁĄ listę, więc zapis jest podmianą —
    inaczej skasowana w UI nazwa zostawałaby w bazie i dalej schodziła
    na dokument.
    """
    cx_execute(conn, "DELETE FROM client_recipe_names WHERE client_id=%s", (client_id,))
    for n in names or []:
        rid = (getattr(n, "recipe_id", "") or "").strip()
        nazwa = (getattr(n, "name", "") or "").strip()
        if not rid or not nazwa:
            continue
        cx_execute(
            conn,
            "INSERT INTO client_recipe_names (client_id, recipe_id, name) VALUES (%s,%s,%s) "
            "ON CONFLICT (client_id, recipe_id) DO UPDATE SET name=EXCLUDED.name",
            (client_id, rid, nazwa))


def _next_client_code() -> str:
    """Kolejny kod kontrahenta: K{n} po najwyższym istniejącym (K1..K5 → K6).
    Liczy ze wszystkich kodów — odporne na dryf licznika (jak u dostawców)."""
    rows = query_all("SELECT code FROM clients WHERE code IS NOT NULL")
    max_n = 0
    for r in rows:
        m = re.search(r"(\d+)", r.get("code") or "")
        if m:
            max_n = max(max_n, int(m.group(1)))
    return f"K{max_n + 1}"


def _kraj(dto) -> str:
    """Kraj z formularza; pusty = z prefiksu numeru VAT (cyfry → PL)."""
    return (dto.country or "").strip().upper() or kraj_z_vat(dto.nip)


def create_client(dto: ClientCreate) -> Dict:
    code = _next_client_code()
    with transaction() as conn:
        row = cx_execute_returning(
            conn,
            """
            INSERT INTO clients
                (id, code, name, display_name, nip, regon, address, postal_code, city,
                 contact_name, phone, email, language, dest_name, dest_address, dest_city,
                 dest_for_hdi, dest_for_cmr, halal_supervision, hdi_name_mode,
                 wz_uses_hdi_names, uslugi, country,
                 active, created_at)
            VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,true,%s)
            RETURNING *
            """,
            (
                cuid(),
                code,
                dto.name,
                dto.display_name or None,
                dto.nip,
                dto.regon,
                dto.address,
                dto.postal_code,
                dto.city,
                dto.contact_name,
                dto.phone,
                dto.email,
                dto.language,
                dto.dest_name,
                dto.dest_address,
                dto.dest_city,
                bool(dto.dest_for_hdi),
                bool(dto.dest_for_cmr),
                bool(dto.halal_supervision),
                _hdi_name_mode(dto.hdi_name_mode),
                bool(dto.wz_uses_hdi_names),
                bool(dto.uslugi),
                _kraj(dto),
                now_iso(),
            ),
        )
        _save_recipe_names(conn, row["id"], dto.hdi_recipe_names)
    logger.info("client.created", extra={"client_id": row["id"]})
    return row


def update_client(client_id: str, dto: ClientCreate) -> Dict:
    with transaction() as conn:
        row = cx_execute_returning(
            conn,
            """
            UPDATE clients
            SET name=%s, display_name=%s, nip=%s, regon=%s, address=%s, postal_code=%s, city=%s,
                contact_name=%s, phone=%s, email=%s,
                language=%s, dest_name=%s, dest_address=%s, dest_city=%s,
                dest_for_hdi=%s, dest_for_cmr=%s, halal_supervision=%s,
                hdi_name_mode=%s, wz_uses_hdi_names=%s, uslugi=%s, country=%s
            WHERE id=%s
            RETURNING *
            """,
            (
                dto.name,
                dto.display_name or None,
                dto.nip,
                dto.regon,
                dto.address,
                dto.postal_code,
                dto.city,
                dto.contact_name,
                dto.phone,
                dto.email,
                dto.language,
                dto.dest_name,
                dto.dest_address,
                dto.dest_city,
                bool(dto.dest_for_hdi),
                bool(dto.dest_for_cmr),
                bool(dto.halal_supervision),
                _hdi_name_mode(dto.hdi_name_mode),
                bool(dto.wz_uses_hdi_names),
                bool(dto.uslugi),
                _kraj(dto),
                client_id,
            ),
        )
        if row:
            _save_recipe_names(conn, client_id, dto.hdi_recipe_names)
    if not row:
        raise HTTPException(404, "Klient nie znaleziony")
    logger.info("client.updated", extra={"client_id": client_id})
    return row


def deactivate_client(client_id: str) -> None:
    with transaction() as conn:
        cx_execute(conn, "UPDATE clients SET active=false WHERE id=%s", (client_id,))
    logger.info("client.deactivated", extra={"client_id": client_id})


# ── Rozrachunki z odbiorcami ────────────────────────────────────────────
_WALUTY_ROZLICZEN = ("PLN", "EUR")


def ustaw_rozliczenie(client_id: str, enabled: bool, currency: str,
                      basis: Optional[str] = None) -> Dict[str, Any]:
    """Włącznik rozrachunków i waluta rozliczeniowa kontrahenta.

    Waluta jest PER KLIENT (decyzja właściciela 24.09.2026: „w zależności od
    klienta jest albo euro albo PLN"), więc saldo jest jedną liczbą zamiast
    dwóch równoległych.

    ZMIANY WALUTY PRZY NIEZEROWYM SALDZIE ODMAWIAMY. Kwot nie przeliczamy —
    zamiana jednostki zrobiłaby z długu 15 649 zł dług 15 649 €, a liczba
    wyglądałaby tak samo sensownie jak przedtem. Taki błąd nie ma jak się
    ujawnić inaczej niż awanturą z kontrahentem.
    """
    waluta = (currency or "PLN").upper()
    if waluta not in _WALUTY_ROZLICZEN:
        raise HTTPException(400, f"Nieznana waluta rozliczeń: {currency}")

    obecna = query_one(
        "SELECT settlement_currency FROM clients WHERE id=%s", (client_id,))
    if not obecna:
        raise HTTPException(404, "Kontrahent nie znaleziony")

    if obecna["settlement_currency"] != waluta:
        saldo = query_one(
            "SELECT COALESCE((SELECT amount FROM client_opening_balances "
            "                 WHERE client_id=%s), 0) "
            "     + COALESCE((SELECT SUM(amount) FROM client_charges "
            "                 WHERE client_id=%s), 0) "
            "     - COALESCE((SELECT SUM(amount) FROM client_payments "
            "                 WHERE client_id=%s), 0) AS s",
            (client_id, client_id, client_id))
        if abs(float((saldo or {}).get("s") or 0)) > 0.005:
            raise HTTPException(
                409,
                "Kontrahent ma niezerowe saldo — zmiana waluty nie przelicza "
                "kwot. Rozlicz saldo do zera albo popraw dokumenty, potem "
                "zmień walutę.")

    # `basis=None` znaczy „nie ruszaj", a nie „ustaw domyślne".
    #
    # Trasa ma semantykę PUT-a, a klient API wysyłał tylko `{enabled,
    # currency}` — każde użycie resetowało wtedy `settlement_basis` do
    # 'both' i kasowało ustawienie zrobione świadomie dla konkretnego
    # kontrahenta (recenzja 24.09.2026).
    podstawa = None if basis is None else str(basis).lower()
    if podstawa is not None and podstawa not in ("both", "wz", "invoice"):
        raise HTTPException(400, f"Nieznana podstawa rozliczenia: {basis}")

    if podstawa is None:
        execute("UPDATE clients SET settlement_enabled=%s, settlement_currency=%s "
                "WHERE id=%s", (bool(enabled), waluta, client_id))
    else:
        execute("UPDATE clients SET settlement_enabled=%s, settlement_currency=%s, "
                "settlement_basis=%s WHERE id=%s",
                (bool(enabled), waluta, podstawa, client_id))
    logger.info("client.settlement.set",
                extra={"client_id": client_id, "waluta": waluta, "podstawa": podstawa})
    return {"clientId": client_id, "enabled": bool(enabled), "currency": waluta,
            "basis": podstawa}
