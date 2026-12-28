"""Cennik klienta — cena netto za kilogram na rodzaj + recepturę (22.12.2026).

Jedna cena na POZYCJĘ CENNIKOWĄ, bez względu na gramaturę i tuleję — ta sama
zasada, po której scala się WZ klienta (`_scal_pozycje_cennikowe`). Cennik tylko
PODPOWIADA cenę na fakturze; biuro może ją tam zmienić bez ruszania cennika.

Ceny są osobne dla waluty: zmiana waluty klienta pokazuje ceny w nowej walucie,
nigdy nie zamienia po cichu 3 EUR w 3 zł.
"""
from decimal import Decimal, InvalidOperation
from typing import Any, Dict, List, Optional

from fastapi import HTTPException

from app.db import cx_execute, cx_query_all, cx_query_one, query_all, query_one, transaction
from app.services.hdi_service import client_recipe_names, klucz_nazwy, nazwa_u_odbiorcy
from app.services.wz_service import naming_context
from app.utils.ids import cuid

WALUTY = ("PLN", "EUR")
_MAX = Decimal("1000")


def _klient(client_id: str) -> Dict[str, Any]:
    k = query_one("SELECT id, name, country, invoice_currency FROM clients WHERE id=%s", (client_id,))
    if not k:
        raise HTTPException(404, "Kontrahent nie istnieje")
    return k


def waluta_faktury(klient: Dict[str, Any]) -> str:
    """Waluta faktur klienta; nieustawiona = PLN dla Polski, EUR dla zagranicy."""
    return klient.get("invoice_currency") or ("PLN" if (klient.get("country") or "PL") == "PL" else "EUR")


def _cena(x: Any) -> Optional[Decimal]:
    if x is None or str(x).strip() == "":
        return None
    try:
        c = Decimal(str(x).strip().replace(",", "."))
    except InvalidOperation:
        raise HTTPException(400, f"Nieprawidłowa cena: {x}")
    if not c.is_finite() or c <= 0 or c > _MAX:
        raise HTTPException(400, "Cena za kg musi być większa od 0 i nie większa niż 1000")
    if c != c.quantize(Decimal("0.0001")):
        raise HTTPException(400, "Cena może mieć najwyżej 4 miejsca po przecinku")
    return c


def cennik(client_id: str) -> Dict[str, Any]:
    """Pozycje, które klient zamawiał (bez usługi), i te z wpisaną ceną."""
    k = _klient(client_id)
    waluta = waluta_faktury(k)
    rows = query_all("""
        WITH poz AS (
            SELECT l.product_type_id, l.recipe_id, max(o.created_at) AS ostatnio
              FROM client_order_lines l JOIN client_orders o ON o.id = l.order_id
             WHERE o.client_id = %(c)s AND o.status <> 'cancelled' AND NOT coalesce(l.usluga, false)
               AND coalesce(l.product_type_id,'') <> '' AND coalesce(l.recipe_id,'') <> ''
             GROUP BY 1, 2
            UNION ALL
            SELECT product_type_id, recipe_id, NULL FROM client_prices WHERE client_id = %(c)s
        ), razem AS (SELECT product_type_id, recipe_id, max(ostatnio) AS ostatnio FROM poz GROUP BY 1, 2)
        SELECT r.*, t.name AS product_type_name, t.document_name, x.name AS recipe_name,
               p.price, p.updated_at, p.updated_by
          FROM razem r
          JOIN product_types t ON t.id = r.product_type_id
          JOIN recipes x ON x.id = r.recipe_id
          LEFT JOIN client_prices p ON p.client_id = %(c)s AND p.product_type_id = r.product_type_id
                                   AND p.recipe_id = r.recipe_id AND p.currency = %(w)s
         ORDER BY r.ostatnio DESC NULLS LAST, t.name, x.name""", {"c": client_id, "w": waluta})
    tryb, receptury, rodzaje = naming_context(client_id)
    wlasne = client_recipe_names(client_id)
    return {"client_id": client_id, "currency": waluta, "items": [{
        "product_type_id": r["product_type_id"], "recipe_id": r["recipe_id"],
        "product_type_name": r["product_type_name"], "recipe_name": r["recipe_name"],
        "name": nazwa_u_odbiorcy(r, rodzaje, receptury, tryb),
        "own_name": wlasne.get(klucz_nazwy(r["product_type_id"], r["recipe_id"]), ""),
        "last_ordered_at": r["ostatnio"],
        "price": None if r["price"] is None else float(r["price"]),
        "updated_at": r["updated_at"], "updated_by": r["updated_by"] or "",
    } for r in rows]}


def zapisz_cennik(client_id: str, currency: str, items: List[Dict[str, Any]], operator: str,
                  waluta_faktur: bool = True) -> Dict[str, Any]:
    """Zapisz podane pozycje (cena pusta = usuń). Wszystko albo nic. `waluta_faktur=False`: ceny z WZ, waluta faktur bez zmian."""
    _klient(client_id)
    waluta = (currency or "").strip().upper()
    if waluta not in WALUTY:
        raise HTTPException(400, f"Nieznana waluta: {currency}")
    nowe = {(str(i.get("product_type_id") or ""), str(i.get("recipe_id") or "")): _cena(i.get("price")) for i in items or []}
    # Nazwa przychodzi tylko, gdy ją zmieniono; pusta = wróć do nazwy składanej.
    nazwy = {(str(i.get("product_type_id") or ""), str(i.get("recipe_id") or "")): " ".join(str(i["name"]).split()).upper()
             for i in items or [] if i.get("name") is not None}
    if any(len(n) > 80 for n in nazwy.values()):
        raise HTTPException(400, "Nazwa może mieć najwyżej 80 znaków")
    with transaction() as conn:
        # Blokada klienta: dwa okna naraz nie mieszają historii.
        cx_query_one(conn, "SELECT id FROM clients WHERE id=%s FOR UPDATE", (client_id,))
        if waluta_faktur:
            cx_execute(conn, "UPDATE clients SET invoice_currency=%s WHERE id=%s", (waluta, client_id))
        stare = {(r["product_type_id"], r["recipe_id"]): r["price"] for r in cx_query_all(
            conn, "SELECT product_type_id, recipe_id, price FROM client_prices WHERE client_id=%s AND currency=%s",
            (client_id, waluta))}
        for (typ, rec), cena in nowe.items():
            if (typ, rec) in nazwy:
                _zapisz_nazwe(conn, client_id, typ, rec, nazwy[(typ, rec)], operator)
            if stare.get((typ, rec)) == cena:
                continue
            if cena is not None and not cx_query_one(
                    conn, "SELECT 1 AS ok FROM product_types t, recipes r WHERE t.id=%s AND r.id=%s", (typ, rec)):
                raise HTTPException(400, "Nie ma takiego rodzaju albo receptury")
            if cena is None:
                cx_execute(conn, "DELETE FROM client_prices WHERE client_id=%s AND product_type_id=%s "
                                 "AND recipe_id=%s AND currency=%s", (client_id, typ, rec, waluta))
            else:
                cx_execute(conn, """
                    INSERT INTO client_prices (client_id, product_type_id, recipe_id, currency, price, updated_by)
                    VALUES (%s,%s,%s,%s,%s,%s)
                    ON CONFLICT (client_id, product_type_id, recipe_id, currency)
                    DO UPDATE SET price=EXCLUDED.price, updated_by=EXCLUDED.updated_by, updated_at=now()""",
                           (client_id, typ, rec, waluta, cena, operator))
            cx_execute(conn, """
                INSERT INTO client_price_history (id, client_id, product_type_id, recipe_id, currency, old_price, new_price, changed_by)
                VALUES (%s,%s,%s,%s,%s,%s,%s,%s)""",
                       (cuid(), client_id, typ, rec, waluta, stare.get((typ, rec)), cena, operator))
    return cennik(client_id)


def _zapisz_nazwe(conn, client_id: str, typ: str, rec: str, nazwa: str, operator: str) -> None:
    cx_execute(conn, "DELETE FROM client_product_names WHERE client_id=%s AND product_type_id=%s AND recipe_id=%s",
               (client_id, typ, rec))
    if nazwa:
        cx_execute(conn, "INSERT INTO client_product_names (client_id, product_type_id, recipe_id, name, updated_by) "
                         "VALUES (%s,%s,%s,%s,%s)", (client_id, typ, rec, nazwa, operator))


def historia(client_id: str) -> List[Dict[str, Any]]:
    rows = query_all("""
        SELECT h.currency, h.old_price, h.new_price, h.changed_by, h.changed_at,
               t.name AS product_type_name, r.name AS recipe_name
          FROM client_price_history h
          LEFT JOIN product_types t ON t.id = h.product_type_id
          LEFT JOIN recipes r ON r.id = h.recipe_id
         WHERE h.client_id=%s ORDER BY h.changed_at DESC, h.seq DESC LIMIT 200""", (client_id,))
    return [{**r, "old_price": None if r["old_price"] is None else float(r["old_price"]),
             "new_price": None if r["new_price"] is None else float(r["new_price"])} for r in rows]
