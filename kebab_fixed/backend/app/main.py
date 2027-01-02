"""FastAPI application factory.

Creates the app, registers routes, configures CORS, and serves the
SPA frontend from ``../dist`` when the build directory exists.
"""
from __future__ import annotations

import os
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, HTMLResponse
from fastapi.staticfiles import StaticFiles

from app.config import settings
from app.db import close_pool, init_pool
from app.logging_config import configure_logging, get_logger
from app.migrations import run_migrations
from app.utils.ids import now_iso

logger = get_logger(__name__)


def cors_is_wildcard(origins: list[str]) -> bool:
    """True jeśli konfiguracja CORS dopuszcza dowolny origin ("*")."""
    return "*" in origins


# ── Lifespan (startup + shutdown) ─────────────────────────────────────

@asynccontextmanager
async def _lifespan(app: FastAPI):
    configure_logging()
    logger.info("app.startup", extra={"version": settings.app_version})
    init_pool()
    run_migrations()
    from app.services.app_users_service import ensure_bootstrap_admin
    ensure_bootstrap_admin()
    from app.services.pdf_zapas import uruchom
    zapas_pdf = uruchom()
    yield
    zapas_pdf.set()
    logger.info("app.shutdown")
    close_pool()


# ── Build the FastAPI instance ────────────────────────────────────────

def create_app() -> FastAPI:
    app = FastAPI(
        title="Kebab MES API",
        version=settings.app_version,
        lifespan=_lifespan,
    )

    from app.auth.middleware import auth_middleware
    from app.auth.audit import audit_middleware, zapamietuj_powody
    # Kolejność: audit rejestrowane po auth → jest „na zewnątrz", więc po
    # await call_next subject (ustawiony przez auth) jest już dostępny.
    app.middleware("http")(auth_middleware)
    app.middleware("http")(audit_middleware)
    zapamietuj_powody(app)

    # CORS — rejestrowane NA KOŃCU, żeby było najbardziej "na zewnątrz" ze
    # wszystkich middleware (Starlette owija w odwrotnej kolejności rejestracji).
    # Inaczej odpowiedzi 401/403 zwracane bezpośrednio przez auth_middleware
    # (bez call_next) nigdy nie przechodzą przez CORSMiddleware, więc nie mają
    # nagłówka Access-Control-Allow-Origin — przeglądarka blokuje je jako błąd
    # CORS zamiast pokazać prawdziwy status/treść (potwierdzone na produkcji:
    # klient bez tokenu/uprawnień widział "CORS error", nie 401/403).
    #
    # Aplikacja nie używa uwierzytelniania cookie/sesją, więc allow_credentials
    # musi być False — inaczej w połączeniu z origin="*" przeglądarka i tak
    # odrzuca żądania (spec CORS), a włączone credentials niepotrzebnie
    # rozszerzałoby powierzchnię ataku. Klient desktop (Tauri) korzysta z
    # nagłówków bez credentials, więc to bezpieczne.
    if cors_is_wildcard(settings.cors_origins):
        logger.warning(
            "cors.wildcard_origin",
            extra={"hint": "Ustaw CORS_ORIGINS na konkretne domeny w produkcji"},
        )
    _cors_credentials = settings.cors_origins != ["*"]
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins,
        allow_credentials=_cors_credentials,
        allow_methods=["*"],
        allow_headers=["*"],
        # Bez tego aplikacja na komputerze nie widzi nazwy pliku z serwera.
        expose_headers=["Content-Disposition"],
        # Domyślne 600 s dawało 7 preflightów na jeden zapis (983 OPTIONS na
        # 138 POST, prod 2026-08-15). Na łączu hali, które potrafi zamilknąć
        # na całą minutę, każdy zbędny round-trip to ryzyko, że zapis ważenia
        # utknie. 7200 s to górna granica honorowana przez Chrome/WebView.
        max_age=7200,
    )

    # ── Register route modules ────────────────────────────────────
    from app.routes import (  # noqa: E402
        app_users,
        audit,
        analytics,
        auth,
        health,
        integrity,
        order_split,
        rozrachunki,
        production_cards,
        sledzenie,
        wycofanie,
        rozliczenia,
        druk,
        biuro,
        cennik,
        faktury_subiekt,
        towary,
        nazwy_faktury,
        wyjazdy_sztuk,
        label_designs,
        live,
        suppliers,
        clients,
        client_groups,
        carriers,
        raw_batches,
        receptions,
        reception_checks,
        signatures,
        meat_stock,
        ingredients,
        packaging,
        product_catalog,
        orders,
        pallets,
        dispatches,
        production_plans,
        production_reports,
        recipes,
        seasoned_meat,
        mixing,
        planowanie,
        inwentaryzacja,
        zamkniecie_dnia,
        bilans_dnia,
        wyrob_ruch,
        masownia,
        seasoned_pallets,
        finished_goods,
        finished_units,
        label_templates,
        labels_zebra,
        label_print_jobs,
        zebra_designer,
        hdi,
        cmr,
        invoices,
        workers,
        product_types,
        production_sessions,
        deboning,
        machine_locks,
        vies,
        vat_ue,
        kontrahenci,
        traceability,
        vehicles,
        day_closures,
        stubs,
        cost,
        desktop_updates,
        desktop_updates_rozbior_v7,
        desktop_updates_rozbior_v10,
        desktop_updates_produkcja,
        desktop_updates_masowanie,
        desktop_updates_magazyn,
        desktop_updates_protrima,
        day_materials,
        production_wrapping,
        production_rates,
        byproducts,
        meat_pallets,
        containers,
        wz,
        stock_cartons,
        magazyn,
        haccp_forms,
    )
    # Aliasujemy: app.routes.settings koliduje z app.config.settings używanym wyżej
    from app.routes import settings as settings_route  # noqa: E402

    for mod in (
        app_users,
        auth,
        health,
        suppliers,
        clients,
        client_groups,
        carriers,
        raw_batches,
        # reception_checks MUSI stać przed receptions: oba mają prefiks
        # /api/receptions, a receptions.get_reception („/{reception_id}")
        # dopasowuje się do GET /api/receptions/haccp-pending, gdyby ten
        # router był zarejestrowany wcześniej (sprawdzone empirycznie
        # Starlette Router.matches — receptions wygrywał jako pierwszy).
        reception_checks,
        receptions,
        signatures,
        signatures.samples_router,
        meat_stock,
        ingredients,
        packaging,
        product_catalog,
        orders,
        pallets,
        dispatches,
        production_plans,
        production_reports,
        recipes,
        seasoned_meat,
        mixing,
        planowanie,
        inwentaryzacja,
        zamkniecie_dnia,
        bilans_dnia,
        wyrob_ruch,
        masownia,
        seasoned_pallets,
        finished_goods,
        finished_units,
        label_templates,
        labels_zebra,
        label_print_jobs,
        zebra_designer,
        hdi,
        cmr,
        invoices,
        workers,
        product_types,
        production_sessions,
        deboning,
        machine_locks,
        vies,
        vies.gus_router,
        vat_ue,
        kontrahenci,
        audit,
        analytics,
        traceability,
        vehicles,
        day_closures,
        stubs,
        cost,
        desktop_updates,
        desktop_updates_rozbior_v7,
        desktop_updates_rozbior_v10,
        desktop_updates_produkcja,
        desktop_updates_masowanie,
        desktop_updates_magazyn,
        desktop_updates_protrima,
        day_materials,
        production_wrapping,
        production_rates,
        byproducts,
        meat_pallets,
        containers,
        wz,
        stock_cartons,
        magazyn,
        haccp_forms,
        settings_route,
        integrity,
        order_split,
        rozrachunki,
        production_cards,
        sledzenie,
        wycofanie,
        rozliczenia,
        druk,
        biuro,
        cennik,
        faktury_subiekt,
        towary,
        nazwy_faktury,
        wyjazdy_sztuk,
        label_designs,
        live,
    ):
        app.include_router(getattr(mod, "router", mod))
    app.include_router(faktury_subiekt.agent_router)

    # ── Root + SPA fallback ───────────────────────────────────────
    _dist = str(settings.dist_dir)

    @app.get("/api/health-full")
    def health_full():
        from app.db import healthcheck
        db_ok = healthcheck()
        return {
            "status": "ok" if db_ok else "degraded",
            "database": "connected" if db_ok else "error",
            "time": now_iso(),
            "version": settings.app_version,
        }

    @app.get("/", include_in_schema=False)
    def root():
        index = os.path.join(_dist, "index.html")
        if os.path.isfile(index):
            return FileResponse(
                index,
                headers={"Cache-Control": "no-cache, no-store, must-revalidate"},
            )
        return HTMLResponse("<h1>Kebab MES API</h1>")

    @app.get("/favicon.ico", include_in_schema=False)
    def favicon():
        ico_path = os.path.join(_dist, "favicon.ico")
        if os.path.isfile(ico_path):
            return FileResponse(ico_path)
        from fastapi.responses import Response
        return Response(content=b"", media_type="image/x-icon")

    # Mount static assets if dist exists
    if os.path.isdir(os.path.join(_dist, "assets")):
        app.mount(
            "/assets",
            StaticFiles(directory=os.path.join(_dist, "assets")),
            name="assets",
        )

    # SPA catch-all (must be last)
    @app.get("/{full_path:path}", include_in_schema=False)
    def spa_fallback(full_path: str):
        file_path = os.path.join(_dist, full_path)
        if os.path.isfile(file_path):
            return FileResponse(file_path)
        index = os.path.join(_dist, "index.html")
        if os.path.isfile(index):
            return FileResponse(
                index,
                headers={"Cache-Control": "no-cache, no-store, must-revalidate"},
            )
        return HTMLResponse("<h1>Kebab MES API</h1>", status_code=404)

    return app


app = create_app()
