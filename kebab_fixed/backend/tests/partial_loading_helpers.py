"""Operator confirmation for legacy integration scenarios that permit shortages.

Tests of the confirmation contract itself call the service directly. This helper
models TWO explicit requests; it never disables or mocks production validation.
"""
from fastapi import HTTPException
from app.services.loading_service import finalize_loading as submit


def finalize_loading(*args, **kwargs):
    try:
        return submit(*args, **kwargs)
    except HTTPException as exc:
        if not isinstance(exc.detail, dict) or exc.detail.get("code") != "PARTIAL_LOADING_CONFIRMATION_REQUIRED":
            raise
        return submit(*args, **kwargs, partial_confirmation=exc.detail["confirmation_token"])


def bez_reszty(order_id="o1"):
    """Stan sprzed części D (historyczne zamówienia z kilkoma kursami): reszta
    po niepełnym kursie wraca do zamówienia, szkic reszty znika. Tylko dla
    scenariuszy bez niezaładowanych palet (reszta = same sztuki)."""
    from app.db import execute, query_all, query_one
    src = query_one("SELECT order_no FROM client_orders WHERE id=%s", (order_id,))
    for s in query_all("SELECT id FROM client_orders WHERE status='draft' AND notes LIKE %s",
                       (f"Reszta z {src['order_no']} %",)):
        for l in query_all("SELECT * FROM client_order_lines WHERE order_id=%s", (s["id"],)):
            execute("UPDATE client_order_lines SET qty=qty+%s, total_kg=(qty+%s)*kg_per_unit "
                    "WHERE order_id=%s AND recipe_id=%s AND kg_per_unit=%s",
                    (l["qty"], l["qty"], order_id, l["recipe_id"], l["kg_per_unit"]))
        execute("DELETE FROM client_order_lines WHERE order_id=%s", (s["id"],))
        execute("DELETE FROM client_orders WHERE id=%s", (s["id"],))
