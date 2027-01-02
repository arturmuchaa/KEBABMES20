"""Startup migrations — idempotent schema changes run once at boot.

Every statement MUST be safe to re-run (IF NOT EXISTS, ADD COLUMN IF NOT EXISTS).
Never DROP or ALTER TYPE in a way that destroys data.
"""
import json
import re
import uuid
from typing import Dict, List

from app.db import (
    cx_execute, cx_execute_returning, cx_query_all, cx_query_one, execute,
    query_all, query_one, transaction,
)
from app.logging_config import get_logger
from app.deboning_settlement_schema import DDL as DEBONING_SETTLEMENT_DDL
from app.production_cards_schema import DDL as PRODUCTION_CARDS_DDL
from app.recall_schema import DDL as RECALL_DDL
from app.mroznia_schema import DDL as MROZNIA_DDL
from app.vehicle_loading_colors_schema import SQL as VEHICLE_LOADING_COLORS_SQL
from app.live_schema import SQL as LIVE_SQL
from app.utils.pallets import pallet_containers
from app.services.product_catalog_service import (
    nadaj_kody_slownikowi_cx, odswiez_katalog_cx,
)
from app.utils.stock_codes import (
    kod_tulei, kod_z_licznika, prefiks_opakowania,
)

logger = get_logger(__name__)

_DDL: list[str] = [
    *DEBONING_SETTLEMENT_DDL,
    # ── Product types ──
    "ALTER TABLE product_types ADD COLUMN IF NOT EXISTS description TEXT",
    "ALTER TABLE product_types ADD COLUMN IF NOT EXISTS components JSONB DEFAULT '[]'",

    # ── Clients: nazwa wyświetlana (skrócona/zakładowa) ──
    "ALTER TABLE clients ADD COLUMN IF NOT EXISTS display_name TEXT",

    # ── Suppliers: kolumny dopisane na prod ręcznie — guard dla świeżych baz
    # (init_db.py tworzy tabelę bez nich; serwis je INSERT/UPDATE-uje) ──
    "ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS display_name TEXT DEFAULT ''",
    "ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS regon TEXT DEFAULT ''",
    "ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS address TEXT DEFAULT ''",
    "ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS city TEXT DEFAULT ''",
    "ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS postal_code TEXT DEFAULT ''",

    # ── App settings (klucz–wartość) ──
    """CREATE TABLE IF NOT EXISTS app_settings (
        key        TEXT PRIMARY KEY,
        value      JSONB NOT NULL,
        updated_at TIMESTAMPTZ DEFAULT now()
    )""",

    # ── Order pallets (palety wydania) ──
    """CREATE TABLE IF NOT EXISTS order_pallets (
        id         TEXT PRIMARY KEY,
        order_id   TEXT NOT NULL REFERENCES client_orders(id) ON DELETE CASCADE,
        pallet_no  INTEGER NOT NULL,
        notes      TEXT DEFAULT '',
        created_at TIMESTAMPTZ DEFAULT now(),
        UNIQUE (order_id, pallet_no)
    )""",
    "CREATE INDEX IF NOT EXISTS idx_order_pallets_order ON order_pallets(order_id)",

    """CREATE TABLE IF NOT EXISTS order_pallet_items (
        id            TEXT PRIMARY KEY,
        pallet_id     TEXT NOT NULL REFERENCES order_pallets(id) ON DELETE CASCADE,
        order_line_id TEXT NOT NULL REFERENCES client_order_lines(id) ON DELETE CASCADE,
        qty           INTEGER NOT NULL CHECK (qty > 0)
    )""",
    "CREATE INDEX IF NOT EXISTS idx_pallet_items_pallet ON order_pallet_items(pallet_id)",
    "CREATE INDEX IF NOT EXISTS idx_pallet_items_line   ON order_pallet_items(order_line_id)",

    # ── Tracking skanowania palet (kod QR) ──
    # Globalny unikalny numer kartonu (= paleta), sekwencyjny od 000001.
    # Nadawany przy tworzeniu palety (next_seq('carton_seq')); wyświetlany w UI
    # (lewy górny róg) i na etykiecie (mały, prawy górny róg).
    "ALTER TABLE order_pallets ADD COLUMN IF NOT EXISTS carton_no INTEGER",
    "ALTER TABLE order_pallets ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'created'",
    "ALTER TABLE order_pallets ADD COLUMN IF NOT EXISTS cold_storage_at TIMESTAMPTZ",
    "ALTER TABLE order_pallets ADD COLUMN IF NOT EXISTS loaded_at TIMESTAMPTZ",
    "CREATE INDEX IF NOT EXISTS idx_order_pallets_status ON order_pallets(status)",
    # Wspólny karton (30.12.2026): jedno pudło dla kilku zamówień — po wierszu na zamówienie,
    # ten sam carton_no i wspolny_id. `wspolny_at` = kiedy zmienił się skład klientów (nowa kartka).
    "ALTER TABLE order_pallets ADD COLUMN IF NOT EXISTS wspolny_id TEXT",
    "ALTER TABLE order_pallets ADD COLUMN IF NOT EXISTS wspolny_at TIMESTAMPTZ",
    "CREATE INDEX IF NOT EXISTS idx_order_pallets_wspolny ON order_pallets(wspolny_id) WHERE wspolny_id IS NOT NULL",

    """CREATE TABLE IF NOT EXISTS pallet_scans (
        id          TEXT PRIMARY KEY,
        pallet_id   TEXT NOT NULL REFERENCES order_pallets(id) ON DELETE CASCADE,
        action      TEXT NOT NULL,
        scanned_at  TIMESTAMPTZ DEFAULT now(),
        operator    TEXT DEFAULT ''
    )""",
    "CREATE INDEX IF NOT EXISTS idx_pallet_scans_pallet ON pallet_scans(pallet_id)",

    # ── Traceability v2 — batch→batch lineage ──
    "ALTER TABLE seasoned_meat ADD COLUMN IF NOT EXISTS source_deboning_ids TEXT[] DEFAULT '{}'",
    "ALTER TABLE mixing_orders ADD COLUMN IF NOT EXISTS source_seasoned_batch_ids TEXT[] DEFAULT '{}'",
    "ALTER TABLE production_sessions ADD COLUMN IF NOT EXISTS source_mixing_batch_ids TEXT[] DEFAULT '{}'",
    "ALTER TABLE production_sessions ADD COLUMN IF NOT EXISTS batch_allocation JSONB DEFAULT '{}'",
    "ALTER TABLE finished_goods ADD COLUMN IF NOT EXISTS source_production_id TEXT",
    # (legacy, nieużywane — karton magazynowy przeniesiony do stock_cartons)
    "ALTER TABLE finished_goods ADD COLUMN IF NOT EXISTS carton_no INTEGER",
    "ALTER TABLE finished_goods ADD COLUMN IF NOT EXISTS client_id TEXT",
    # ── Karton magazynowy = jednostka pakowa (bez zamówienia). Sztuki wpadają
    #    przez skan (finished_units.carton_id). Numer wspólny carton_seq z paletami.
    """CREATE TABLE IF NOT EXISTS stock_cartons (
        id                TEXT PRIMARY KEY,
        carton_no         INTEGER,
        client_id         TEXT,
        client_name       TEXT DEFAULT '',
        recipe_id         TEXT DEFAULT '',
        recipe_name       TEXT DEFAULT '',
        product_type_id   TEXT DEFAULT '',
        product_type_name TEXT DEFAULT '',
        packaging_id      TEXT DEFAULT '',
        packaging_name    TEXT DEFAULT '',
        kg_per_unit       NUMERIC NOT NULL DEFAULT 0,
        target_qty        INTEGER NOT NULL DEFAULT 0,
        packed_qty        INTEGER NOT NULL DEFAULT 0,
        status            TEXT NOT NULL DEFAULT 'open',
        linked_order_id   TEXT,
        linked_order_no   TEXT,
        created_at        TIMESTAMPTZ DEFAULT now(),
        closed_at         TIMESTAMPTZ
    )""",
    "CREATE INDEX IF NOT EXISTS idx_stock_cartons_status ON stock_cartons(status)",
    "CREATE INDEX IF NOT EXISTS idx_stock_cartons_client ON stock_cartons(client_id)",
    # Karton magazynowy w mroźni (25.09.2026). Osobna kolumna, NIE nowy status:
    # `status` open/packed czyta pokrycie zamówień i dopasowanie kartonów,
    # a mroźnia to miejsce, nie etap pakowania. Pełny karton znika z widoku
    # pakowania dopiero, gdy tu jest znacznik czasu.
    "ALTER TABLE stock_cartons ADD COLUMN IF NOT EXISTS cold_storage_at TIMESTAMPTZ",
    "ALTER TABLE stock_cartons ADD COLUMN IF NOT EXISTS loaded_vehicle_id TEXT",
    "ALTER TABLE stock_cartons ADD COLUMN IF NOT EXISTS loaded_at TIMESTAMPTZ",
    "ALTER TABLE stock_cartons ADD COLUMN IF NOT EXISTS shipped_at TIMESTAMPTZ",
    # Ważenie pełnego kartonu przy wjeździe do mroźni (29.09.2026). Jeden wiersz
    # na ważenie — ponowne ważenie DOPISUJE, ostatnie jest aktualne (dodruk).
    # Kontener to paleta zamówienia ALBO karton magazynowy; skład zapisany
    # w chwili ważenia, żeby dodruk etykiety nie zależał od późniejszych zmian.
    """CREATE TABLE IF NOT EXISTS cold_storage_weighings (
        id TEXT PRIMARY KEY,
        container_kind TEXT NOT NULL,
        container_id TEXT NOT NULL,
        carton_no TEXT, client_name TEXT, order_no TEXT,
        lines JSONB NOT NULL DEFAULT '[]'::jsonb,
        batches JSONB NOT NULL DEFAULT '[]'::jsonb,
        pallet_type_id TEXT, pallet_type_name TEXT,
        tare_min_kg NUMERIC, tare_max_kg NUMERIC, margin_pct NUMERIC,
        gross_kg NUMERIC NOT NULL, net_kg NUMERIC NOT NULL, diff_kg NUMERIC,
        ok BOOLEAN NOT NULL, weigh_mode TEXT NOT NULL DEFAULT 'auto',
        operator TEXT, weighed_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )""",
    "CREATE INDEX IF NOT EXISTS idx_cold_weighings_container ON cold_storage_weighings(container_id, weighed_at DESC)",
    # Sztuki ujęte ze spakowanego kartonu dla innego zamówienia (22.12.2026).
    # Bez klucza obcego do palety: odłożona i przypięta z powrotem trzyma swoje id.
    """CREATE TABLE IF NOT EXISTS carton_ujecia (
        id TEXT PRIMARY KEY,
        pallet_id TEXT NOT NULL,
        carton_no TEXT,
        order_line_id TEXT,
        recipe_id TEXT, recipe_name TEXT, product_type_id TEXT, product_type_name TEXT,
        packaging_id TEXT, packaging_name TEXT, kg_per_unit NUMERIC NOT NULL,
        qty INTEGER NOT NULL CHECK (qty > 0),
        tryb TEXT NOT NULL,
        target_order_id TEXT, target_order_no TEXT, target_client_name TEXT,
        operator TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        reduced_at TIMESTAMPTZ,
        settled_at TIMESTAMPTZ, settled_by TEXT, settled_how TEXT, settled_where TEXT
    )""",
    "CREATE INDEX IF NOT EXISTS idx_carton_ujecia_pallet ON carton_ujecia(pallet_id)",
    # Rejestr wydruków (19.11.2026): co, kto, na jakim komputerze i drukarce.
    # Bez niego nie było widać, czy kartki palet w ogóle wydrukowano (TRUVA).
    # `id` nadaje klient — ponowienie z kolejki offline nie dubluje wpisu.
    """CREATE TABLE IF NOT EXISTS print_log (
        id TEXT PRIMARY KEY,
        rodzaj TEXT NOT NULL,
        tytul TEXT,
        order_id TEXT,
        pallet_ids TEXT[] NOT NULL DEFAULT '{}',
        dokument_id TEXT,
        drukarka TEXT, zasobnik TEXT,
        kopie INTEGER NOT NULL DEFAULT 1,
        stron INTEGER,
        komputer TEXT, operator TEXT,
        at TIMESTAMPTZ NOT NULL DEFAULT now()
    )""",
    "CREATE INDEX IF NOT EXISTS idx_print_log_order ON print_log(order_id, at DESC)",
    "CREATE INDEX IF NOT EXISTS idx_print_log_pallets ON print_log USING GIN (pallet_ids)",
    # Druk z telefonu (2.01.2027): potwierdzone komputery biura i zlecenia, każde wydawane raz.
    """CREATE TABLE IF NOT EXISTS druk_komputery (
        id TEXT PRIMARY KEY,
        nazwa TEXT NOT NULL,
        drukarka TEXT,
        subiekt BOOLEAN NOT NULL DEFAULT false,
        potwierdzil TEXT,
        potwierdzono TIMESTAMPTZ NOT NULL DEFAULT now(),
        ostatnio TIMESTAMPTZ
    )""",
    """CREATE TABLE IF NOT EXISTS druk_zlecenia (
        id TEXT PRIMARY KEY,
        paczka TEXT NOT NULL,
        lp INTEGER NOT NULL DEFAULT 0,
        komputer_id TEXT NOT NULL,
        rodzaj TEXT NOT NULL,
        tytul TEXT NOT NULL,
        url TEXT,
        pdf BYTEA,
        kopie INTEGER NOT NULL DEFAULT 1,
        stan TEXT NOT NULL DEFAULT 'czeka',
        proba INTEGER NOT NULL DEFAULT 0,
        powod TEXT,
        zlecil TEXT,
        utworzono TIMESTAMPTZ NOT NULL DEFAULT now(),
        pobrano TIMESTAMPTZ,
        zakonczono TIMESTAMPTZ
    )""",
    "CREATE INDEX IF NOT EXISTS idx_druk_zlecenia_paczka ON druk_zlecenia(paczka, lp)",
    "CREATE INDEX IF NOT EXISTS idx_druk_zlecenia_czeka ON druk_zlecenia(komputer_id, utworzono) WHERE stan='czeka'",
    # Wykaz partii na etykiecie ważenia („3 szt 290926 591") — migawka z chwili ważenia.
    "ALTER TABLE cold_storage_weighings ADD COLUMN IF NOT EXISTS batches JSONB NOT NULL DEFAULT '[]'::jsonb",
    """CREATE TABLE IF NOT EXISTS warehouse_events (
        id TEXT PRIMARY KEY, container_id TEXT NOT NULL, unit_id TEXT,
        action TEXT NOT NULL, operator TEXT NOT NULL, created_at TIMESTAMPTZ DEFAULT now()
    )""",
    # ── Ważenie zbiorcze mięsa: równe palety i wózki dla masowni.
    #    To OPIS ułożenia, nie stan — mięso jest na stanie od rozbioru, więc
    #    ten zapis NIE generuje żadnych ruchów magazynowych.
    """CREATE TABLE IF NOT EXISTS meat_pallets (
        id              TEXT PRIMARY KEY,
        pallet_no       TEXT UNIQUE NOT NULL,
        target_kg       NUMERIC NOT NULL,
        stack_kg        NUMERIC,
        kg_net          NUMERIC NOT NULL,
        containers      INTEGER NOT NULL DEFAULT 0,
        carrier_label   TEXT NOT NULL DEFAULT '',
        carrier_kg      NUMERIC NOT NULL DEFAULT 0,
        operator        TEXT DEFAULT '',
        production_date DATE NOT NULL,
        expiry_date     DATE,
        created_at      TIMESTAMPTZ DEFAULT now()
    )""",
    """CREATE TABLE IF NOT EXISTS meat_pallet_lots (
        id        TEXT PRIMARY KEY,
        pallet_id TEXT NOT NULL REFERENCES meat_pallets(id) ON DELETE CASCADE,
        lot_no    TEXT NOT NULL,
        kg        NUMERIC NOT NULL,
        seq       INTEGER NOT NULL DEFAULT 0
    )""",
    "CREATE INDEX IF NOT EXISTS idx_meat_pallet_lots_pallet ON meat_pallet_lots(pallet_id)",
    "CREATE INDEX IF NOT EXISTS idx_meat_pallets_day ON meat_pallets(production_date)",
    "ALTER TABLE production_plan_lines ADD COLUMN IF NOT EXISTS batch_allocation JSONB DEFAULT '{}'",
    "ALTER TABLE production_plan_lines ADD COLUMN IF NOT EXISTS seasoned_batch_nos TEXT[] DEFAULT '{}'",
    "ALTER TABLE production_plan_lines ADD COLUMN IF NOT EXISTS client_order_line_id TEXT",
    "CREATE INDEX IF NOT EXISTS idx_plan_lines_order_line ON production_plan_lines(client_order_line_id) WHERE client_order_line_id IS NOT NULL",

    # ── Traceability v3 — full chain in production_sessions + finished_goods ──
    "ALTER TABLE production_sessions ADD COLUMN IF NOT EXISTS source_seasoned_ids TEXT[] DEFAULT '{}'",
    "ALTER TABLE production_sessions ADD COLUMN IF NOT EXISTS source_deboning_ids TEXT[] DEFAULT '{}'",
    "ALTER TABLE finished_goods ADD COLUMN IF NOT EXISTS source_mixing_ids TEXT[] DEFAULT '{}'",
    "ALTER TABLE finished_goods ADD COLUMN IF NOT EXISTS source_seasoned_ids TEXT[] DEFAULT '{}'",
    "ALTER TABLE finished_goods ADD COLUMN IF NOT EXISTS source_deboning_ids TEXT[] DEFAULT '{}'",

    # ── Ważenie automatyczne RS232 (HMI rozbiór v10) — audyt brutto/tara/tryb ──
    "ALTER TABLE deboning_entries ADD COLUMN IF NOT EXISTS kg_gross NUMERIC(10,3)",
    "ALTER TABLE deboning_entries ADD COLUMN IF NOT EXISTS tare_cart_kg NUMERIC(10,3)",
    "ALTER TABLE deboning_entries ADD COLUMN IF NOT EXISTS tare_e2_kg NUMERIC(10,3)",
    "ALTER TABLE deboning_entries ADD COLUMN IF NOT EXISTS e2_count INTEGER",
    "ALTER TABLE deboning_entries ADD COLUMN IF NOT EXISTS weigh_mode TEXT",
    "ALTER TABLE deboning_entries ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'complete'",
    # Czas domknięcia pobrania mięsem (dwufazowy rozbiór) — „Ostatnie wpisy"
    # sortują po nim, żeby wpis nie wskakiwał wg czasu POBRANIA (created_at).
    "ALTER TABLE deboning_entries ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ",
    # Wpisy zapisane „za jednym razem" (ZAPISZ na HMI) nie miały completed_at,
    # więc kartoteka pracownika pokazywała pustą kolumnę „Zważono" przy
    # ważeniach zrobionych na wadze (prod 2026-08-14, DAWID 75 kg). Dla wpisu
    # jednoetapowego moment zapisu JEST momentem zważenia. Idempotentne —
    # po przebiegu nie ma już wierszy do uzupełnienia.
    "UPDATE deboning_entries SET completed_at = created_at "
    "WHERE completed_at IS NULL AND COALESCE(status, 'complete') = 'complete'",

    # ── Stock reservation model ──
    "ALTER TABLE meat_stock ADD COLUMN IF NOT EXISTS kg_reserved NUMERIC(10,3) DEFAULT 0",
    "ALTER TABLE meat_stock ADD COLUMN IF NOT EXISTS kg_used NUMERIC(10,3) DEFAULT 0",
    # Reservation model rozszerzony na seasoned_meat — plany rezerwują kg_reserved,
    # finish_day (faktyczne wyprodukowanie) zdejmuje kg_reserved + kg_available.
    "ALTER TABLE seasoned_meat ADD COLUMN IF NOT EXISTS kg_reserved NUMERIC(10,3) DEFAULT 0",

    # ── Mixing machine tracking ──
    "ALTER TABLE mixing_orders ADD COLUMN IF NOT EXISTS kg_in_machine NUMERIC(10,3) DEFAULT 0",

    # ── Ingredient receipts metadata ──
    "ALTER TABLE ingredient_stock ADD COLUMN IF NOT EXISTS price_per_unit NUMERIC(10,4) DEFAULT 0",
    "ALTER TABLE ingredient_stock ADD COLUMN IF NOT EXISTS invoice_no TEXT",
    "ALTER TABLE ingredient_stock ADD COLUMN IF NOT EXISTS received_date DATE",
    "ALTER TABLE ingredient_stock ADD COLUMN IF NOT EXISTS notes TEXT DEFAULT ''",

    # ── Worker payroll fields ──
    "ALTER TABLE workers ADD COLUMN IF NOT EXISTS rate_per_kg NUMERIC(10,4) DEFAULT 0",
    "ALTER TABLE workers ADD COLUMN IF NOT EXISTS contract_type TEXT DEFAULT 'zlecenie'",
    "ALTER TABLE workers ADD COLUMN IF NOT EXISTS employer_cost_pct NUMERIC(5,2) DEFAULT 0",
    "ALTER TABLE workers ADD COLUMN IF NOT EXISTS employer_cost_amount NUMERIC(10,2) DEFAULT 0",

    # ── Faktury: trwałe powiązanie pozycji (kalkulacja kosztu wg ceny z FZ) ──
    "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS ingredient_id TEXT",
    "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS packaging_id TEXT",

    # ── Payroll tables ──
    """CREATE TABLE IF NOT EXISTS payroll_settlements (
        id TEXT PRIMARY KEY,
        worker_id TEXT NOT NULL,
        worker_name TEXT NOT NULL,
        worker_role TEXT,
        date_from DATE NOT NULL,
        date_to DATE NOT NULL,
        kg_total NUMERIC(10,3) DEFAULT 0,
        rate_per_kg NUMERIC(10,4) DEFAULT 0,
        gross_amount NUMERIC(10,2) DEFAULT 0,
        employer_cost_pct NUMERIC(5,2) DEFAULT 0,
        employer_cost_amount NUMERIC(10,2) DEFAULT 0,
        deductions_total NUMERIC(10,2) DEFAULT 0,
        net_amount NUMERIC(10,2) DEFAULT 0,
        contract_type TEXT DEFAULT 'zlecenie',
        work_dates_detail JSONB DEFAULT '[]',
        notes TEXT DEFAULT '',
        created_at TIMESTAMPTZ DEFAULT now()
    )""",
    """CREATE TABLE IF NOT EXISTS settlement_deductions (
        id TEXT PRIMARY KEY,
        settlement_id TEXT NOT NULL,
        description TEXT NOT NULL,
        amount NUMERIC(10,2) NOT NULL
    )""",
    "ALTER TABLE payroll_settlements ADD COLUMN IF NOT EXISTS work_dates_detail JSONB DEFAULT '[]'",
    """CREATE TABLE IF NOT EXISTS settled_days (
        worker_id TEXT NOT NULL,
        work_date DATE NOT NULL,
        settlement_id TEXT NOT NULL,
        PRIMARY KEY (worker_id, work_date)
    )""",
    # Korekty kilogramów liczone WYŁĄCZNIE do płacy — nie ruszają
    # deboning_entries ani stanów magazynowych (praca nieujęta w ważeniu).
    """CREATE TABLE IF NOT EXISTS payroll_kg_adjustments (
        id TEXT PRIMARY KEY,
        worker_id TEXT NOT NULL,
        work_date DATE NOT NULL,
        kg_delta NUMERIC(10,3) NOT NULL,
        reason TEXT NOT NULL,
        created_by TEXT,
        created_at TIMESTAMPTZ DEFAULT now()
    )""",
    "CREATE INDEX IF NOT EXISTS idx_pka_worker_date "
    "ON payroll_kg_adjustments (worker_id, work_date)",

    # ── Postęp produkcji per linia (live update z tabletu) ──
    # Kolejność pozycji planu = kolejność wpisywania przez planistę. Bez tej
    # kolumny odczyty szły bez ORDER BY, więc baza zwracała pozycje w dowolnej
    # kolejności (i innej po każdej edycji) — karta produkcji dla kierownika
    # musi mieć je dokładnie tak, jak je zaplanowano.
    "ALTER TABLE production_plan_lines ADD COLUMN IF NOT EXISTS position INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE production_plan_lines ADD COLUMN IF NOT EXISTS qty_done INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE production_plan_lines ADD COLUMN IF NOT EXISTS worker_entries JSONB NOT NULL DEFAULT '[]'",
    "ALTER TABLE production_plan_lines ADD COLUMN IF NOT EXISTS line_status TEXT NOT NULL DEFAULT 'PLANNED'",
    "ALTER TABLE production_plan_lines ADD COLUMN IF NOT EXISTS progress_updated_at TIMESTAMPTZ",

    # ── Production plan — tablet → office confirmation flow ──
    # Tablet klika "Zakończ produkcję": stempluje tablet_finished_at i zapisuje
    # entries do tablet_pending_entries. Kebab NIE wchodzi jeszcze na magazyn.
    # Biuro w panelu klika "Potwierdź": stempluje office_confirmed_at i URUCHAMIA
    # finish_day (tworzy finished_goods, zwalnia kg_reserved, status='done').
    "ALTER TABLE production_plans ADD COLUMN IF NOT EXISTS tablet_finished_at TIMESTAMPTZ",
    "ALTER TABLE production_plans ADD COLUMN IF NOT EXISTS office_confirmed_at TIMESTAMPTZ",
    "ALTER TABLE production_plans ADD COLUMN IF NOT EXISTS tablet_pending_entries JSONB",

    # ── Day closures (biuro zamyka dzień osobno dla każdej sekcji) ──
    """CREATE TABLE IF NOT EXISTS day_closures (
        id           TEXT PRIMARY KEY,
        closure_date DATE NOT NULL,
        section      TEXT NOT NULL,
        closed_at    TIMESTAMPTZ DEFAULT now(),
        closed_by    TEXT DEFAULT '',
        notes        TEXT DEFAULT '',
        UNIQUE (closure_date, section)
    )""",
    "CREATE INDEX IF NOT EXISTS idx_day_closures_date_section ON day_closures(closure_date, section)",

    # ── Samochody / pojazdy do załadunku ──
    """CREATE TABLE IF NOT EXISTS vehicles (
        id          TEXT PRIMARY KEY,
        name        TEXT NOT NULL,
        plate       TEXT DEFAULT '',
        kind        TEXT NOT NULL DEFAULT 'own',
        vehicle_type TEXT NOT NULL DEFAULT 'dostawczy',
        sort_order  INTEGER NOT NULL DEFAULT 0,
        active      BOOLEAN NOT NULL DEFAULT true,
        notes       TEXT DEFAULT '',
        created_at  TIMESTAMPTZ DEFAULT now()
    )""",
    "CREATE INDEX IF NOT EXISTS idx_vehicles_active ON vehicles(active)",
    "ALTER TABLE pallet_scans ADD COLUMN IF NOT EXISTS vehicle_id TEXT",
    "ALTER TABLE order_pallets ADD COLUMN IF NOT EXISTS loaded_vehicle_id TEXT",

    # ── CHECK constraints (NOT VALID — dotyczą tylko nowych wierszy) ──
    # Sens: blokuj ujemne kg. Stare wiersze nie są skanowane przy ADD;
    # po sprawdzeniu czystości danych admin może VALIDATE CONSTRAINT.
    # Każdy statement w osobnym DO bo CHECK nie wspiera IF NOT EXISTS.
    """DO $$ BEGIN
        ALTER TABLE meat_stock ADD CONSTRAINT meat_stock_kg_nonneg_ck
            CHECK (
                COALESCE(kg_initial, 0) >= 0
                AND COALESCE(kg_available, 0) >= 0
                AND COALESCE(kg_reserved, 0) >= 0
                AND COALESCE(kg_used, 0) >= 0
            ) NOT VALID;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$""",
    """DO $$ BEGIN
        ALTER TABLE seasoned_meat ADD CONSTRAINT seasoned_meat_kg_nonneg_ck
            CHECK (
                COALESCE(kg_produced, 0) >= 0
                AND COALESCE(kg_available, 0) >= 0
                AND COALESCE(kg_reserved, 0) >= 0
                AND COALESCE(kg_used, 0) >= 0
            ) NOT VALID;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$""",
    """DO $$ BEGIN
        ALTER TABLE raw_batches ADD CONSTRAINT raw_batches_kg_nonneg_ck
            CHECK (
                COALESCE(kg_received, 0) >= 0
                AND COALESCE(kg_available, 0) >= 0
            ) NOT VALID;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$""",
    """DO $$ BEGIN
        ALTER TABLE packaging ADD CONSTRAINT packaging_kg_nonneg_ck
            CHECK (
                COALESCE(kg_initial, 0) >= 0
                AND COALESCE(kg_available, 0) >= 0
                AND COALESCE(kg_used, 0) >= 0
            ) NOT VALID;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$""",
    """DO $$ BEGIN
        ALTER TABLE ingredient_stock ADD CONSTRAINT ingredient_stock_qty_nonneg_ck
            CHECK (
                COALESCE(qty_initial, 0) >= 0
                AND COALESCE(qty_available, 0) >= 0
            ) NOT VALID;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$""",
    """DO $$ BEGIN
        ALTER TABLE mixing_orders ADD CONSTRAINT mixing_orders_kg_nonneg_ck
            CHECK (
                COALESCE(meat_kg, 0) >= 0
                AND COALESCE(kg_done, 0) >= 0
                AND COALESCE(kg_in_machine, 0) >= 0
            ) NOT VALID;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$""",
    """DO $$ BEGIN
        ALTER TABLE finished_goods ADD CONSTRAINT finished_goods_qty_nonneg_ck
            CHECK (
                COALESCE(qty, 0) >= 0
                AND COALESCE(qty_available, 0) >= 0
                AND COALESCE(qty_shipped, 0) >= 0
                AND COALESCE(kg_per_unit, 0) >= 0
                AND COALESCE(total_kg, 0) >= 0
            ) NOT VALID;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$""",

    # ── QR per sztuka — finished_units + cartons ──
    """CREATE TABLE IF NOT EXISTS finished_units (
        id            TEXT PRIMARY KEY,
        qr_code       TEXT NOT NULL UNIQUE,
        qr_seq        INTEGER,
        plan_line_id  TEXT,
        order_id      TEXT,
        client_name   TEXT DEFAULT '',
        product_type_id TEXT DEFAULT '',
        recipe_id     TEXT DEFAULT '',
        tuleja        TEXT DEFAULT '',
        weight_kg     NUMERIC NOT NULL DEFAULT 0,
        batch_no      TEXT DEFAULT '',
        produced_date TEXT DEFAULT '',
        status        TEXT NOT NULL DEFAULT 'planned',
        trolley_id    TEXT,
        produced_at   TIMESTAMPTZ,
        carton_id     TEXT,
        created_at    TIMESTAMPTZ DEFAULT now()
    )""",
    "CREATE INDEX IF NOT EXISTS idx_finished_units_status   ON finished_units(status)",
    "CREATE INDEX IF NOT EXISTS idx_finished_units_batch    ON finished_units(batch_no)",
    "CREATE INDEX IF NOT EXISTS idx_finished_units_planline ON finished_units(plan_line_id)",
    "CREATE INDEX IF NOT EXISTS idx_finished_units_carton   ON finished_units(carton_id) WHERE carton_id IS NOT NULL",
    "ALTER TABLE finished_units ADD COLUMN IF NOT EXISTS pallet_id TEXT",
    "ALTER TABLE finished_units ADD COLUMN IF NOT EXISTS packing_previous JSONB",
    "CREATE INDEX IF NOT EXISTS idx_finished_units_pallet ON finished_units(pallet_id) WHERE pallet_id IS NOT NULL",

    """CREATE TABLE IF NOT EXISTS dispatches (
        id            TEXT PRIMARY KEY,
        trip_id       TEXT,
        client_id     TEXT,
        client_name   TEXT NOT NULL DEFAULT '',
        vehicle_id    TEXT,
        cmr_requested BOOLEAN NOT NULL DEFAULT false,
        status        TEXT NOT NULL DEFAULT 'open',
        operator      TEXT DEFAULT '',
        notes         TEXT DEFAULT '',
        created_at    TIMESTAMPTZ DEFAULT now(),
        shipped_at    TIMESTAMPTZ
    )""",
    "CREATE INDEX IF NOT EXISTS idx_dispatches_status ON dispatches(status)",
    "CREATE INDEX IF NOT EXISTS idx_dispatches_client ON dispatches(client_id)",
    # Wydanie pojedynczych sztuk z kiosku magazynu (30.09.2026): skąd wydanie,
    # jak jedzie, kiedy przekazane do biura; sztuka pamięta karton, z którego
    # wyszła (Cofnij), a ważenie kartonu po wyjęciu sztuki traci ważność.
    "ALTER TABLE dispatches ADD COLUMN IF NOT EXISTS source TEXT",
    "ALTER TABLE dispatches ADD COLUMN IF NOT EXISTS pickup TEXT",
    "ALTER TABLE dispatches ADD COLUMN IF NOT EXISTS handed_at TIMESTAMPTZ",
    "ALTER TABLE finished_units ADD COLUMN IF NOT EXISTS dispatch_from JSONB",
    "ALTER TABLE cold_storage_weighings ADD COLUMN IF NOT EXISTS invalid_at TIMESTAMPTZ",
    "ALTER TABLE finished_units ADD COLUMN IF NOT EXISTS dispatch_id TEXT",
    "CREATE INDEX IF NOT EXISTS idx_finished_units_dispatch ON finished_units(dispatch_id) WHERE dispatch_id IS NOT NULL",

    # ── Twardy link sztuka → wyrób gotowy (traceability fundament B) ──
    "ALTER TABLE finished_units ADD COLUMN IF NOT EXISTS source_finished_goods_id TEXT",
    "CREATE INDEX IF NOT EXISTS idx_finished_units_goods ON finished_units(source_finished_goods_id) WHERE source_finished_goods_id IS NOT NULL",

    # ── Produkty uboczne rozbioru (ABP — kości/grzbiety/inne) z utylizacją (C) ──
    """CREATE TABLE IF NOT EXISTS byproduct_lots (
        id TEXT PRIMARY KEY,
        deboning_entry_id TEXT REFERENCES deboning_entries(id) ON DELETE CASCADE,
        raw_batch_id TEXT,
        raw_batch_no TEXT,
        kind TEXT NOT NULL,
        kg NUMERIC(10,3) NOT NULL DEFAULT 0,
        destination TEXT,
        doc_ref TEXT,
        status TEXT NOT NULL DEFAULT 'open',
        disposed_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ DEFAULT now(),
        CONSTRAINT byproduct_lots_kg_nonneg_ck CHECK (kg >= 0)
    )""",
    "CREATE INDEX IF NOT EXISTS idx_byproduct_lots_entry ON byproduct_lots(deboning_entry_id)",
    "CREATE INDEX IF NOT EXISTS idx_byproduct_lots_raw ON byproduct_lots(raw_batch_id)",
    "CREATE INDEX IF NOT EXISTS idx_byproduct_lots_status ON byproduct_lots(status)",

    # ── Dokument WZ (Wydanie Zewnętrzne) — SP-1 ──
    """CREATE TABLE IF NOT EXISTS wz_documents (
        id TEXT PRIMARY KEY,
        number TEXT NOT NULL,
        seq INTEGER NOT NULL DEFAULT 0,
        year_month TEXT NOT NULL DEFAULT '',
        source_type TEXT,
        source_id TEXT,
        seller JSONB DEFAULT '{}',
        buyer_name TEXT,
        buyer_address TEXT,
        buyer_nip TEXT,
        valued BOOLEAN NOT NULL DEFAULT true,
        lines JSONB DEFAULT '[]',
        total_value NUMERIC(12,2) DEFAULT 0,
        place TEXT,
        issued_date TEXT,
        release_date TEXT,
        status TEXT NOT NULL DEFAULT 'wstepny',
        notes TEXT,
        created_at TIMESTAMPTZ DEFAULT now()
    )""",
    "CREATE INDEX IF NOT EXISTS idx_wz_source ON wz_documents(source_type, source_id)",
    "CREATE INDEX IF NOT EXISTS idx_wz_number ON wz_documents(number)",
    "CREATE INDEX IF NOT EXISTS idx_wz_ym ON wz_documents(year_month)",
    # ── WZ: waluta dokumentu + kurs EUR/PLN (NBP) z dnia wystawienia ──
    "ALTER TABLE wz_documents ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'PLN'",
    "ALTER TABLE wz_documents ADD COLUMN IF NOT EXISTS eur_rate NUMERIC(10,4)",
    # ── WZ: weryfikacja przy załadunku (dokument wstępny vs faktyczny załadunek) ──
    "ALTER TABLE wz_documents ADD COLUMN IF NOT EXISTS loading_status TEXT",       # NULL|potwierdzony|rozjazd
    "ALTER TABLE wz_documents ADD COLUMN IF NOT EXISTS loading_diff JSONB",        # [{name,batch_no,doc_qty,loaded_qty,diff}]
    "ALTER TABLE wz_documents ADD COLUMN IF NOT EXISTS loaded_at TIMESTAMPTZ",
    "ALTER TABLE wz_documents ADD COLUMN IF NOT EXISTS vehicle_plate TEXT",

    # ── HDI fundament: język + miejsce przeznaczenia klienta ──
    "ALTER TABLE clients ADD COLUMN IF NOT EXISTS language TEXT DEFAULT ''",
    "ALTER TABLE clients ADD COLUMN IF NOT EXISTS dest_name TEXT DEFAULT ''",
    "ALTER TABLE clients ADD COLUMN IF NOT EXISTS dest_address TEXT DEFAULT ''",
    "ALTER TABLE clients ADD COLUMN IF NOT EXISTS dest_city TEXT DEFAULT ''",
    # Ptaszki per dokument: na których dokumentach stosować miejsce
    # przeznaczenia (np. ISSA: CMR → Farmex, HDI → adres odbiorcy).
    # Default true = dotychczasowe zachowanie (przeznaczenie wszędzie).
    # Kod pocztowy odbiorcy OSOBNO od adresu (CMR pole 2). Na produkcji kolumna
    # powstala recznie i nie bylo jej ani w init_db, ani tutaj — swieza baza
    # (nowy klient, baza testowa CI) wywracala zakladanie kontrahenta na
    # UndefinedColumn. Ujawnil to test kartoteki z 31.08.2026.
    "ALTER TABLE clients ADD COLUMN IF NOT EXISTS postal_code TEXT DEFAULT ''",
    "ALTER TABLE clients ADD COLUMN IF NOT EXISTS dest_for_hdi BOOLEAN NOT NULL DEFAULT true",
    # Nazwa pozycji HDI per odbiorca (31.08.2026). POLAT chce na dokumencie sam
    # rodzaj i kilogramy, TRUVA odwrotnie — rodzaj ORAZ recepture, zeby odroznic
    # dwa wyroby z jednej receptury. Tryby: type_recipe (domyslny) | type | recipe.
    "ALTER TABLE clients ADD COLUMN IF NOT EXISTS hdi_name_mode TEXT NOT NULL DEFAULT 'type_recipe'",
    # Czy wlasne nazewnictwo odbiorcy obowiazuje TAKZE na WZ (12.09.2026).
    # Do tej pory reczny WZ skladal nazwe w przegladarce i kartoteki nie
    # widzial — tego samego dnia HDI mowilo „KEBAB UDO 80KG", a WZ
    # „KEBAB UDO 100% WROCLAW 80kg". Domyslnie TRUE: zgodnosc jest tym,
    # czego oczekuje biuro, a odznaczenie zostaje na wypadek odbiorcy,
    # ktory ma widziec na WZ co innego niz na HDI.
    "ALTER TABLE clients ADD COLUMN IF NOT EXISTS wz_uses_hdi_names BOOLEAN NOT NULL DEFAULT true",
    # ZALADUNEK JAKO ZDARZENIE (12.09.2026). Magazynier potwierdza kurs,
    # a biuro ma dostac powiadomienie i wydrukowac papiery — magazynier nie ma
    # ani drukarki, ani uprawnien. Do tej pory po zaladunku nie zostawal zaden
    # slad jako po zdarzeniu: dokumenty mialy wlasne `loaded_at`, nic ich nie
    # laczylo i nic nie pamietalo, czy biuro je wydrukowalo.
    #
    # Osobny wiersz na kurs, a NIE grupowanie po numerze auta i godzinie:
    # ta sama solowka potrafi jechac dwa razy dziennie, a okno czasowe byloby
    # zgadywaniem.
    """
    CREATE TABLE IF NOT EXISTS loadings (
        id          TEXT PRIMARY KEY,
        vehicle_id  TEXT,
        plate       TEXT NOT NULL DEFAULT '',
        finished_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        finished_by TEXT NOT NULL DEFAULT '',
        printed_at  TIMESTAMPTZ,
        printed_by  TEXT NOT NULL DEFAULT ''
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS loading_orders (
        loading_id TEXT NOT NULL REFERENCES loadings(id) ON DELETE CASCADE,
        order_id   TEXT NOT NULL,
        wz_id      TEXT,
        wz_status  TEXT,
        -- Co FAKTYCZNIE wyjechalo tym kursem: pozycje magazynu ze sztukami.
        -- Bez tego biuro wystawiajace papiery PO zaladunku musialoby zgadywac
        -- z planu, a caly sens odwroconej kolejnosci jest taki, ze dokument
        -- opisuje auto, nie plan (wlasciciel, 12.09.2026).
        pozycje    JSONB NOT NULL DEFAULT '[]'::jsonb,
        PRIMARY KEY (loading_id, order_id)
    )
    """,
    "ALTER TABLE loading_orders ADD COLUMN IF NOT EXISTS pozycje JSONB NOT NULL DEFAULT '[]'::jsonb",
    # Partial dispatch documents are scoped to the recorded shipment, not the
    # full order. Existing documents remain NULL-scoped and are never rewritten.
    "ALTER TABLE loading_orders ADD COLUMN IF NOT EXISTS document_snapshot JSONB",
    "ALTER TABLE loadings ADD COLUMN IF NOT EXISTS request_id TEXT",
    "ALTER TABLE loadings ADD COLUMN IF NOT EXISTS response JSONB",
    "CREATE UNIQUE INDEX IF NOT EXISTS idx_loadings_request ON loadings(request_id) WHERE request_id IS NOT NULL",
    "CREATE INDEX IF NOT EXISTS idx_loadings_do_wydruku ON loadings(printed_at) WHERE printed_at IS NULL",
    # Wlasna nazwa receptury dla odbiorcy — u POLATA „BEYAZ AFIYET" ma schodzic
    # na dokument jako samo „BEYAZ". Rodzaj zostaje wspolny, zmienia sie tylko
    # to, co odbiorca widzi na papierze.
    """
    CREATE TABLE IF NOT EXISTS client_recipe_names (
        client_id TEXT NOT NULL,
        recipe_id TEXT NOT NULL,
        name      TEXT NOT NULL,
        PRIMARY KEY (client_id, recipe_id)
    )
    """,
    "ALTER TABLE clients ADD COLUMN IF NOT EXISTS dest_for_cmr BOOLEAN NOT NULL DEFAULT true",

    # ── HDI dokumenty ──
    """CREATE TABLE IF NOT EXISTS hdi_documents (
        id           TEXT PRIMARY KEY,
        number       TEXT NOT NULL,
        seq          INTEGER NOT NULL,
        year_month   TEXT NOT NULL,
        order_id     TEXT,
        client_name  TEXT DEFAULT '',
        language     TEXT DEFAULT 'pl',
        status       TEXT NOT NULL DEFAULT 'wstepny',
        incomplete   BOOLEAN NOT NULL DEFAULT false,
        header       JSONB NOT NULL DEFAULT '{}',
        items        JSONB NOT NULL DEFAULT '[]',
        totals       JSONB NOT NULL DEFAULT '{}',
        issue_date   TEXT DEFAULT '',
        created_at   TIMESTAMPTZ DEFAULT now()
    )""",
    "CREATE INDEX IF NOT EXISTS idx_hdi_status ON hdi_documents(status)",
    "CREATE INDEX IF NOT EXISTS idx_hdi_order ON hdi_documents(order_id)",
    # Grupy odbiorców: jeden kontrahent bywa kilkoma spółkami (YALCIN — dwie,
    # oddziały Wrocławia — pięć). Towar zrobiony dla jednej ma pokrywać
    # zamówienia pozostałych, bo dla hali to jeden odbiorca.
    """CREATE TABLE IF NOT EXISTS client_groups (
        id          text PRIMARY KEY,
        name        text NOT NULL,
        created_at  timestamptz DEFAULT now()
    )""",
    "ALTER TABLE clients ADD COLUMN IF NOT EXISTS group_id text",
    "CREATE INDEX IF NOT EXISTS idx_clients_group ON clients(group_id)",
    # HDI do RĘCZNEGO WZ (sprzedaż wyrobu z magazynu, bez zamówienia).
    # `order_id` zostaje wtedy puste — dokument wisi na WZ.
    "ALTER TABLE hdi_documents ADD COLUMN IF NOT EXISTS wz_id text",
    "CREATE INDEX IF NOT EXISTS idx_hdi_wz ON hdi_documents(wz_id)",

    # ── Przewoźnicy (słownik) ──
    """CREATE TABLE IF NOT EXISTS carriers (
        id            TEXT PRIMARY KEY,
        name          TEXT NOT NULL,
        address       TEXT DEFAULT '',
        postal_code   TEXT DEFAULT '',
        city          TEXT DEFAULT '',
        country       TEXT DEFAULT '',
        nip           TEXT DEFAULT '',
        vat_eu        TEXT DEFAULT '',
        default_plate TEXT DEFAULT '',
        phone         TEXT DEFAULT '',
        notes         TEXT DEFAULT '',
        active        BOOLEAN NOT NULL DEFAULT true,
        created_at    TIMESTAMPTZ DEFAULT now()
    )""",
    "CREATE INDEX IF NOT EXISTS idx_carriers_active ON carriers(active)",

    # ── CMR dokumenty ──
    """CREATE TABLE IF NOT EXISTS cmr_documents (
        id           TEXT PRIMARY KEY,
        number       TEXT NOT NULL,
        seq          INTEGER NOT NULL,
        order_id     TEXT,
        client_name  TEXT DEFAULT '',
        carrier_id   TEXT,
        status       TEXT NOT NULL DEFAULT 'wystawiony',
        payload      JSONB NOT NULL DEFAULT '{}',
        issue_date   TEXT DEFAULT '',
        created_at   TIMESTAMPTZ DEFAULT now()
    )""",
    "CREATE INDEX IF NOT EXISTS idx_cmr_order ON cmr_documents(order_id)",
    "CREATE INDEX IF NOT EXISTS idx_cmr_created ON cmr_documents(created_at)",
    "ALTER TABLE wz_documents ADD COLUMN IF NOT EXISTS loading_id TEXT",
    "ALTER TABLE hdi_documents ADD COLUMN IF NOT EXISTS loading_id TEXT",
    "ALTER TABLE cmr_documents ADD COLUMN IF NOT EXISTS loading_id TEXT",

    # ── Numeracja CMR jak HDI: NN/MM/RR, od 1 w każdym miesiącu ──
    "ALTER TABLE cmr_documents ADD COLUMN IF NOT EXISTS year_month TEXT",
    # Backfill starych dokumentów: year_month z created_at, a płaskie numery
    # ('1', '2') na format NN/MM/RR — porządkowa część zostaje ta sama.
    "UPDATE cmr_documents SET year_month = to_char(created_at, 'YYMM') WHERE year_month IS NULL",
    "UPDATE cmr_documents SET number = seq::text || '/' || to_char(created_at, 'MM/YY') "
    "WHERE position('/' in number) = 0",
    # Numer CMR-a ma być UNIKALNY, nie „zwykle unikalny". `generate_cmr` bierze
    # go z `MAX(seq)+1` BEZ blokady: powtórny odczyt w transakcji zamyka okno
    # dwukliku (ten sam order_id + scope), ale dwie NAPRAWDĘ równoległe
    # transakcje w READ COMMITTED — dwa zamówienia, dwie osoby w biurze —
    # policzą to samo `MAX+1` i obie wstawią swój wiersz. HDI tego problemu
    # nie ma (`_next_hdi_seq` bierze `FOR UPDATE` na wierszu licznika).
    # Indeks nie naprawia numeracji; zamienia CICHY duplikat numeru na głośny
    # `UniqueViolation`. Dwa listy przewozowe o tym samym numerze to dokumenty
    # handlowe nie do rozróżnienia — cicho jest tu najgorzej. Na produkcji
    # duplikatów (year_month, seq) nie ma, więc indeks powstaje czysto
    # (review końcowy, I5, 2026-09-11). Przebudowa numeracji na licznik
    # z `FOR UPDATE` świadomie NIE wchodzi w tę falę.
    "CREATE UNIQUE INDEX IF NOT EXISTS ux_cmr_ym_seq ON cmr_documents(year_month, seq)",

    # ── Konfiguracja układu druku CMR (pozycje pól nakładanych na druk) ──
    """CREATE TABLE IF NOT EXISTS cmr_layout (
        id          TEXT PRIMARY KEY,
        positions   JSONB NOT NULL DEFAULT '{}',
        updated_at  TIMESTAMPTZ DEFAULT now()
    )""",

    """CREATE TABLE IF NOT EXISTS cartons (
        id              TEXT PRIMARY KEY,
        order_id        TEXT,
        client_name     TEXT DEFAULT '',
        product_type_id TEXT DEFAULT '',
        recipe_id       TEXT DEFAULT '',
        tuleja          TEXT DEFAULT '',
        target_qty      INTEGER NOT NULL DEFAULT 0,
        target_weight_kg NUMERIC NOT NULL DEFAULT 0,
        packed_qty      INTEGER NOT NULL DEFAULT 0,
        status          TEXT NOT NULL DEFAULT 'open',
        pallet_id       TEXT,
        created_at      TIMESTAMPTZ DEFAULT now(),
        closed_at       TIMESTAMPTZ
    )""",
    "CREATE INDEX IF NOT EXISTS idx_cartons_status ON cartons(status)",

    # ── QR per sztuka — Faza 2: termin przydatności w recepturze ──
    "ALTER TABLE recipes ADD COLUMN IF NOT EXISTS shelf_life_days INTEGER NOT NULL DEFAULT 5",
    # Czas masowania jest cechą receptury: standard 50 min, ale np. YAPRAK
    # masuje się pół godziny. NULL = standard, żeby stare receptury nie
    # udawały, że ktoś świadomie ustawił im czas.
    "ALTER TABLE recipes ADD COLUMN IF NOT EXISTS mixing_minutes INTEGER",

    # ── QR per sztuka — Faza 3: szablony etykiet (per klient+receptura) ──
    """CREATE TABLE IF NOT EXISTS label_templates (
        id              TEXT PRIMARY KEY,
        client_id       TEXT NOT NULL DEFAULT '',
        recipe_id       TEXT NOT NULL DEFAULT '',
        kind            TEXT NOT NULL DEFAULT 'overlay',
        background_data TEXT DEFAULT '',
        field_positions JSONB NOT NULL DEFAULT '{}',
        page_size       TEXT NOT NULL DEFAULT 'a4',
        labels_per_sheet INTEGER NOT NULL DEFAULT 2,
        zpl             TEXT DEFAULT '',
        updated_at      TIMESTAMPTZ DEFAULT now(),
        UNIQUE (client_id, recipe_id)
    )""",
    "CREATE INDEX IF NOT EXISTS idx_label_templates_client_recipe ON label_templates(client_id, recipe_id)",

    # ── QR per sztuka — Faza 3+: oryginalny PDF tła etykiety (wektorowy) ──
    "ALTER TABLE label_templates ADD COLUMN IF NOT EXISTS background_pdf TEXT DEFAULT ''",

    # ── QR per sztuka — Faza 3++: korekta offsetu per slot (auto 2. etykieta) ──
    "ALTER TABLE label_templates ADD COLUMN IF NOT EXISTS slot_offsets JSONB DEFAULT '[]'",
    # ── Kalibracja druku: kompensacja ucinanego paska (przesunięcie X/Y w mm + skala %) ──
    "ALTER TABLE label_templates ADD COLUMN IF NOT EXISTS print_calib JSONB NOT NULL DEFAULT '{}'",
    # ── Pozycje pól per slot (etykieta 2+): ręczne ustawienie KAŻDEGO pola osobno na
    #    nierównej etykiecie (gdy globalny offset nie wystarcza). {slot: {fieldKey: {x,y,...}}} ──
    "ALTER TABLE label_templates ADD COLUMN IF NOT EXISTS slot_field_positions JSONB NOT NULL DEFAULT '{}'",

    # ── Rodzaje surowca — przyjęcie nie tylko ćwiartki (filet, indyk; ──
    # ── w przyszłości kategoria 'czerwone': wołowina 80/20, łój itd.) ──
    """CREATE TABLE IF NOT EXISTS raw_material_types (
        id                TEXT PRIMARY KEY,
        name              TEXT NOT NULL UNIQUE,
        requires_deboning BOOLEAN NOT NULL DEFAULT false,
        category          TEXT NOT NULL DEFAULT 'drob',
        active            BOOLEAN NOT NULL DEFAULT true,
        created_at        TIMESTAMPTZ DEFAULT now()
    )""",
    # Rozróżnienie kontekstu rodzaju surowca:
    #   receivable=true            → pokazuje się przy PRZYJĘCIU (ćwiartka, filet, indyk,
    #                                mięso z/s — od 2026-07 także dostawy zewnętrzne z/s)
    #   requires_deboning=false    → MASOWALNY wprost, pokazuje się w SKŁADZIE rodzaju
    #                                (mięso z/s, filet, indyk — NIE ćwiartka)
    # 'Mięso z/s' powstaje z rozbioru ORAZ bywa kupowane z zewnątrz: receivable=true,
    # requires_deboning=false → przyjęcie od razu tworzy lot w meat_stock (ta sama
    # ścieżka co filet), material_type_id=mat-mieso-zs włącza je w Auto-FEFO masowania.
    "ALTER TABLE raw_material_types ADD COLUMN IF NOT EXISTS receivable BOOLEAN NOT NULL DEFAULT true",
    "ALTER TABLE raw_batches ADD COLUMN IF NOT EXISTS material_type_id TEXT",
    "ALTER TABLE raw_batches ADD COLUMN IF NOT EXISTS material_name TEXT DEFAULT ''",
    # Rodzaj płynie przez cały łańcuch: magazyn mięsa → masowanie → mięso
    # przyprawione (komponenty kebaba w Fazie B wybierają partie po rodzaju).
    "ALTER TABLE meat_stock ADD COLUMN IF NOT EXISTS material_type_id TEXT",
    "ALTER TABLE meat_stock ADD COLUMN IF NOT EXISTS material_name TEXT DEFAULT ''",
    "ALTER TABLE seasoned_meat ADD COLUMN IF NOT EXISTS material_type_id TEXT",
    "ALTER TABLE seasoned_meat ADD COLUMN IF NOT EXISTS material_name TEXT DEFAULT ''",
    # ── Plan dnia masowania: kolejność zleceń (operator jedzie 1→n) ──
    "ALTER TABLE mixing_orders ADD COLUMN IF NOT EXISTS day_seq INTEGER DEFAULT 0",

    # ── Skład produkcyjny receptury (kebab komponentowy, np. 70/30) ──
    # [{"materialTypeId","materialName","pct"}] — pusta lista = produkt
    # jednoskładnikowy (dotychczasowe zachowanie bez zmian)
    "ALTER TABLE recipes ADD COLUMN IF NOT EXISTS components JSONB DEFAULT '[]'",

    # ── Auth: konta i sesje ──
    "ALTER TABLE workers ADD COLUMN IF NOT EXISTS departments JSONB DEFAULT '[]'",
    "ALTER TABLE workers ADD COLUMN IF NOT EXISTS pin_hash TEXT",
    "ALTER TABLE workers ADD COLUMN IF NOT EXISTS failed_attempts INT DEFAULT 0",
    "ALTER TABLE workers ADD COLUMN IF NOT EXISTS locked_until TIMESTAMPTZ",
    """CREATE TABLE IF NOT EXISTS app_users (
        id TEXT PRIMARY KEY,
        login TEXT UNIQUE NOT NULL,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'office',
        display_name TEXT NOT NULL DEFAULT '',
        active BOOLEAN NOT NULL DEFAULT true,
        must_change_password BOOLEAN NOT NULL DEFAULT false,
        failed_attempts INT NOT NULL DEFAULT 0,
        locked_until TIMESTAMPTZ,
        created_at TEXT NOT NULL
    )""",
    """CREATE TABLE IF NOT EXISTS sessions (
        token TEXT PRIMARY KEY,
        subject_type TEXT NOT NULL,
        subject_id TEXT NOT NULL,
        label TEXT DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL,
        last_seen TIMESTAMPTZ NOT NULL,
        expires_at TIMESTAMPTZ
    )""",
    # Bazy utworzone przed dodaniem idle-timeoutu sesji mogą nie mieć kolumny.
    "ALTER TABLE sessions ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ",
    # Tokeny sesji jako sha256 (app/services/auth_service.py, _skrot). Jawne tokeny sprzed zmiany
    # → skróty; wiersze już w formacie skrótu (64 hex) zostają — idempotentne. Gdyby ta instrukcja
    # się nie wykonała, resolve_session i tak przenosi starą sesję na skrót przy pierwszym użyciu.
    "UPDATE sessions SET token = encode(sha256(convert_to(token, 'UTF8')), 'hex') WHERE token !~ '^[0-9a-f]{64}$'",

    # ── Przyprawione: rozdzielenie partii per (produkt + surowiec + dzień) ──
    "ALTER TABLE seasoned_meat ADD COLUMN IF NOT EXISTS production_day date DEFAULT CURRENT_DATE",
    "UPDATE seasoned_meat SET production_day = created_at::date WHERE production_day IS NULL",
    "ALTER TABLE seasoned_meat DROP CONSTRAINT IF EXISTS seasoned_meat_batch_no_key",
    "CREATE UNIQUE INDEX IF NOT EXISTS seasoned_meat_recipe_batch_day_key "
    "ON seasoned_meat (recipe_id, batch_no, production_day)",

    # ── Audit log (kto/co/kiedy — compliance/ślad zmian) ──
    """CREATE TABLE IF NOT EXISTS audit_log (
        id      BIGSERIAL PRIMARY KEY,
        at      TIMESTAMPTZ NOT NULL DEFAULT now(),
        subject TEXT,
        method  TEXT NOT NULL,
        path    TEXT NOT NULL,
        status  INTEGER,
        ip      TEXT
    )""",
    "CREATE INDEX IF NOT EXISTS idx_audit_log_at ON audit_log(at DESC)",
    "ALTER TABLE audit_log ADD COLUMN IF NOT EXISTS powod TEXT",

    # ── Karton magazynowy: nagłówek + pozycje (skład mieszany) ──
    """CREATE TABLE IF NOT EXISTS stock_carton_lines (
        id                TEXT PRIMARY KEY,
        carton_id         TEXT NOT NULL,
        recipe_id         TEXT DEFAULT '',
        recipe_name       TEXT DEFAULT '',
        product_type_id   TEXT DEFAULT '',
        product_type_name TEXT DEFAULT '',
        packaging_id      TEXT DEFAULT '',
        packaging_name    TEXT DEFAULT '',
        kg_per_unit       NUMERIC NOT NULL DEFAULT 0,
        target_qty        INTEGER NOT NULL DEFAULT 0,
        packed_qty        INTEGER NOT NULL DEFAULT 0
    )""",
    "CREATE INDEX IF NOT EXISTS idx_stock_carton_lines_carton ON stock_carton_lines(carton_id)",

    # ── Wizualny projektant etykiet Zebra (Z-Design-1) ──
    """CREATE TABLE IF NOT EXISTS zebra_label_designs (
        id          TEXT PRIMARY KEY,
        recipe_id   TEXT NOT NULL DEFAULT '',
        size_key    TEXT NOT NULL DEFAULT '',
        width_mm    NUMERIC NOT NULL DEFAULT 100,
        height_mm   NUMERIC NOT NULL DEFAULT 150,
        dpi         INTEGER NOT NULL DEFAULT 203,
        elements    JSONB NOT NULL DEFAULT '[]',
        updated_at  TIMESTAMPTZ DEFAULT now()
    )""",
    "CREATE UNIQUE INDEX IF NOT EXISTS uq_zebra_designs_recipe_size ON zebra_label_designs(recipe_id, size_key)",
    "CREATE INDEX IF NOT EXISTS idx_zebra_designs_recipe ON zebra_label_designs(recipe_id)",
    # Tło ZPL wklejone z Zebra Designer (statyka 1:1) — pola dynamiczne nakładane na wierzch.
    "ALTER TABLE zebra_label_designs ADD COLUMN IF NOT EXISTS background_zpl TEXT NOT NULL DEFAULT ''",
    # Projekt Zebra teraz per (klient + receptura) — jak szablon PDF. Wybieramy klienta
    # i recepturę, tworzymy etykietę. size_key zostaje jako metadana rozmiaru.
    "ALTER TABLE zebra_label_designs ADD COLUMN IF NOT EXISTS client_id TEXT NOT NULL DEFAULT ''",
    "DROP INDEX IF EXISTS uq_zebra_designs_recipe_size",
    "CREATE UNIQUE INDEX IF NOT EXISTS uq_zebra_designs_client_recipe ON zebra_label_designs(client_id, recipe_id)",
    # Klient pod nadzorem HALAL → etykieta dostaje pole „kod nadzoru" (org_code).
    "ALTER TABLE clients ADD COLUMN IF NOT EXISTS halal_supervision BOOLEAN NOT NULL DEFAULT false",
    # Klient usługowy (VATAN, 13.11.2026): dla niego część towaru robimy na
    # usługę, więc edytor jego zamówień pokazuje kolumnę „Usługa". U reszty
    # klientów zamówienie wygląda jak dotąd.
    "ALTER TABLE clients ADD COLUMN IF NOT EXISTS uslugi BOOLEAN NOT NULL DEFAULT false",
    # Kolejność składników receptury — bez niej Postgres nie gwarantuje kolejności
    # wierszy (SELECT bez ORDER BY), więc operator widział przyprawy w innej
    # kolejności niż planista je dodawał. seq ustawiany przy tworzeniu/edycji
    # receptury wg kolejności w formularzu (recipes_service.py).
    "ALTER TABLE recipe_ingredients ADD COLUMN IF NOT EXISTS seq INTEGER NOT NULL DEFAULT 0",
    # Dzień PLANOWANEJ produkcji, odróżniony od created_at (kiedy wiersz
    # powstał w bazie) — pozwala zaplanować masowanie na przyszły dzień,
    # zanim surowiec fizycznie trafi na magazyn. Bez tego "dzień planu"
    # był zawsze created_at::date (tylko dziś).
    "ALTER TABLE mixing_orders ADD COLUMN IF NOT EXISTS plan_date DATE",
    # Rodzaj mięsa zlecenia, zanim biuro przypisze partie (udko i filet masuje się osobno, 29.12.2026).
    "ALTER TABLE mixing_orders ADD COLUMN IF NOT EXISTS material_type_id TEXT",
    "ALTER TABLE mixing_orders ADD COLUMN IF NOT EXISTS material_name TEXT",
    "UPDATE mixing_orders SET plan_date = created_at::date WHERE plan_date IS NULL",
    # Żywy licznik pojemników na locie ubocznych (grzbiety/kości) — do tej
    # pory "containers" na WZ było tylko wyliczane z palet ważenia (zawsze
    # PEŁNA liczba, nigdy nie malało przy wydaniu). Teraz WZ dekrementuje
    # tę kolumnę, edycja/anulowanie WZ koryguje ją z powrotem.
    "ALTER TABLE byproduct_lots ADD COLUMN IF NOT EXISTS containers_available INTEGER",
    # Materiały zużyte w dniu produkcyjnym (folia stretch i kolejne).
    # `packaging.kg_used` jest NARASTAJĄCE — nie odpowie na pytanie „ile folii
    # poszło 25.08", a tego potrzebuje koszt dnia. Zapis musi też przeżyć
    # zamknięcie planu, bo koszt liczy się po fakcie, czasem po tygodniu.
    """
    CREATE TABLE IF NOT EXISTS production_day_materials (
        id           TEXT PRIMARY KEY,
        work_date    DATE NOT NULL,
        packaging_id TEXT NOT NULL,
        qty          NUMERIC(12,3) NOT NULL,
        kind         TEXT NOT NULL,
        created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
        created_by   TEXT DEFAULT '',
        CONSTRAINT production_day_materials_kind_ck
            CHECK (kind IN ('pobranie','zwrot')),
        CONSTRAINT production_day_materials_qty_ck CHECK (qty > 0)
    )
    """,
    "CREATE INDEX IF NOT EXISTS production_day_materials_dzien_idx "
    "ON production_day_materials (work_date, packaging_id)",

    # Foliowanie — kilogramy zafoliowane przez konkretną osobę w danym dniu.
    # Pracy foliowczyka nie widać w liczniku sztuk (foliuje to, co zrobiła cała
    # linia), a wchodzi do płacy tak samo jak układanie. UNIQUE na (dzień,
    # pracownik), bo poprawka ma nadpisywać, nie dopisywać drugiej kwoty.
    """
    CREATE TABLE IF NOT EXISTS production_wrapping (
        id          TEXT PRIMARY KEY,
        work_date   DATE NOT NULL,
        worker_id   TEXT NOT NULL,
        worker_name TEXT DEFAULT '',
        kg          NUMERIC(12,2) NOT NULL,
        created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
        created_by  TEXT DEFAULT '',
        CONSTRAINT production_wrapping_kg_ck CHECK (kg > 0)
    )
    """,
    "CREATE UNIQUE INDEX IF NOT EXISTS production_wrapping_dzien_osoba_idx "
    "ON production_wrapping (work_date, worker_id)",

    # Tuleje zdejmowane NA BIEŻĄCO przy zapisie sztuk. Licznik mówi, ile już
    # zeszło z tej linii, żeby finish_day nie zdjął ich drugi raz przy
    # potwierdzeniu biura (i żeby dni bez kiosku działały jak dotąd).
    "ALTER TABLE production_plan_lines ADD COLUMN IF NOT EXISTS packaging_used INTEGER NOT NULL DEFAULT 0",

    # Sztuka weszła na magazyn wyrobu gotowego już przy skanie QR na hali.
    # Bez tego znacznika potwierdzenie dnia dopisałoby ją drugi raz (skan
    # tworzy wyrób „na bieżąco", finish_day dopisuje wyłącznie resztę).
    "ALTER TABLE finished_units ADD COLUMN IF NOT EXISTS stock_booked_at TIMESTAMPTZ",

    # Foliowczyk — znacznik w kartotece pracownika. Kiosk proponuje wpis
    # zafoliowanych kilogramów tylko tym osobom; bez tego okno foliowania
    # pokazuje całą zmianę i operator szuka dwóch nazwisk w dziesięciu.
    # Znacznik, nie osobna rola: foliowczyk zwykle też układa, a płaca sumuje
    # jedno i drugie.
    "ALTER TABLE workers ADD COLUMN IF NOT EXISTS is_wrapper BOOLEAN NOT NULL DEFAULT false",

    # Ślad przeniesienia sztuk między pracownikami. Sam `worker_entries` po
    # poprawce wygląda tak, jakby pomyłki nigdy nie było — a kilogramy idą do
    # wypłaty, więc musi zostać zapis kto, komu, ile i kiedy przepisał.
    """
    CREATE TABLE IF NOT EXISTS production_worker_moves (
        id             TEXT PRIMARY KEY,
        plan_id        TEXT NOT NULL,
        plan_line_id   TEXT NOT NULL,
        from_worker_id TEXT NOT NULL,
        to_worker_id   TEXT NOT NULL,
        pieces         INTEGER NOT NULL,
        moved_by       TEXT DEFAULT '',
        moved_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT production_worker_moves_pieces_ck CHECK (pieces > 0)
    )
    """,
    "CREATE INDEX IF NOT EXISTS production_worker_moves_linia_idx "
    "ON production_worker_moves (plan_line_id, moved_at DESC)",

    # CHECK w bazie nie nadążył za app/utils/stock.py: VALID_MOVEMENT_TYPES
    # ma od dawna też ADJUST/CANCEL, ale baza znała tylko IN/OUT/TRANSFORM —
    # każdy ruch tych dwóch typów (np. zwrot stanu po anulowaniu WZ) padał
    # na CheckViolation. Poszerzamy CHECK do zgodności z kodem.
    "ALTER TABLE stock_movements DROP CONSTRAINT IF EXISTS stock_movements_movement_type_check",
    "ALTER TABLE stock_movements ADD CONSTRAINT stock_movements_movement_type_check "
    "CHECK (movement_type = ANY (ARRAY['IN','OUT','TRANSFORM','ADJUST','CANCEL']))",
    # Ręczna korekta/zamknięcie partii przyprawionej (uzgodnienie teoria↔fizyka):
    # ślad audytowy (kto/kiedy/dlaczego) dla kosztu i dokumentów weterynaryjnych.
    "ALTER TABLE seasoned_meat ADD COLUMN IF NOT EXISTS reconciled_at TIMESTAMPTZ",
    "ALTER TABLE seasoned_meat ADD COLUMN IF NOT EXISTS reconcile_reason TEXT",
    # Ręczne zamknięcie ważenia ubocznych partii. Kafel na HMI trzyma się
    # bilansu masy, więc partia z ŚWIADOMĄ korektą z biura (np. usunięta
    # paleta, której fizycznie nie było — 437, 28.07.2026) wisiałaby
    # operatorowi w nieskończoność jako „niedoważona". Zamknięcie to decyzja
    # biura ze śladem kto/kiedy/dlaczego — nie zmienia ani kilogramów, ani
    # procentów, wyłącznie zdejmuje kafel.
    # Mięso b/s (bez skóry) z rozbioru — rzadka ścieżka (~30 kg/tydzień) obok
    # z/s. Rodzaj zapisujemy i na wpisie (raport/uzysk: b/s ma normę ~50–55%,
    # nie 63–68%), i na KAŻDEJ porcji ważenia (porcja trafia na lot od razu,
    # więc to ona decyduje, dokąd idzie mięso). Domyślnie 'zs' — przełącznik
    # na HMI nie może zmieniać zachowania zwykłej ścieżki.
    "ALTER TABLE deboning_entries ADD COLUMN IF NOT EXISTS meat_type TEXT NOT NULL DEFAULT 'zs'",
    # Obsada stanowiska rozbioru: część brygady pracuje we DWOJE, a wpisy idą
    # na jedno nazwisko. Bez tego surowe kg/h takiego stanowiska jest dwa razy
    # zawyżone (Anatolii 214 kg/h vs Olha 104 — w rzeczywistości 107 vs 104,
    # lipiec 2026). Wpływa WYŁĄCZNIE na tempo: kilogramy i uzysk zostają, bo
    # akord płaci się za kg i zmiana ustawienia w biurze nie może ruszyć płac.
    "ALTER TABLE workers ADD COLUMN IF NOT EXISTS crew_size INTEGER NOT NULL DEFAULT 1",
    "ALTER TABLE deboning_take_weighings ADD COLUMN IF NOT EXISTS meat_type TEXT NOT NULL DEFAULT 'zs'",
    "ALTER TABLE batch_byproducts ADD COLUMN IF NOT EXISTS closed_at TIMESTAMPTZ",
    "ALTER TABLE batch_byproducts ADD COLUMN IF NOT EXISTS closed_by TEXT",
    "ALTER TABLE batch_byproducts ADD COLUMN IF NOT EXISTS closed_reason TEXT",
    # Historia korekt wpisów rozbioru z biura (zmiana pracownika/kg PO
    # zatwierdzeniu zmiany). Powód jest WYMAGANY — wsteczna zmiana akordu
    # musi mieć ślad. Diff PRZED/PO w JSONB: to czysty zapis audytowy,
    # nikt po nim nie filtruje ani nie liczy.
    """
    CREATE TABLE IF NOT EXISTS deboning_entry_corrections (
        id         TEXT PRIMARY KEY,
        entry_id   TEXT NOT NULL,
        at         TIMESTAMPTZ NOT NULL DEFAULT now(),
        by_subject TEXT,
        reason     TEXT NOT NULL,
        changes    JSONB NOT NULL DEFAULT '{}'::jsonb
    )
    """,
    "CREATE INDEX IF NOT EXISTS idx_dec_entry ON deboning_entry_corrections(entry_id)",
    # Korekty palet ważenia zbiorczego (2026-08-24). Ten sam wzorzec co przy
    # rozbiorze: zapisujemy stan SPRZED zmiany, bo bez niego korekta jest
    # nieodróżnialna od zmyślenia.
    """
    CREATE TABLE IF NOT EXISTS meat_pallet_corrections (
        id         TEXT PRIMARY KEY,
        pallet_id  TEXT NOT NULL,
        at         TIMESTAMPTZ NOT NULL DEFAULT now(),
        by_subject TEXT,
        reason     TEXT NOT NULL,
        changes    JSONB NOT NULL DEFAULT '{}'::jsonb
    )
    """,
    "CREATE INDEX IF NOT EXISTS idx_mpc_pallet ON meat_pallet_corrections(pallet_id)",
    # Korekty wazen ubocznych (2026-08-24). Wazenie uboczne to PALETA w JSON-ie
    # wewnatrz batch_byproducts, wiec bez tego sladu po korekcie nie zostaje
    # zadna informacja, co i dlaczego zniknelo.
    """
    CREATE TABLE IF NOT EXISTS byproduct_weighing_corrections (
        id           TEXT PRIMARY KEY,
        raw_batch_id TEXT NOT NULL,
        at           TIMESTAMPTZ NOT NULL DEFAULT now(),
        by_subject   TEXT,
        reason       TEXT NOT NULL,
        changes      JSONB NOT NULL DEFAULT '{}'::jsonb
    )
    """,
    "CREATE INDEX IF NOT EXISTS idx_bwc_batch ON byproduct_weighing_corrections(raw_batch_id)",
    # Częściowe ważenia mięsa z otwartego pobrania — porcja = wiersz (2026-07-18).
    # Mięso schodzi z hali porcjami zanim pracownik wykroi całość; każda porcja
    # od razu wchodzi na lot mięsa, wpis zostaje 'pending' aż do domknięcia.
    """
    CREATE TABLE IF NOT EXISTS deboning_take_weighings (
        id TEXT PRIMARY KEY,
        entry_id TEXT NOT NULL REFERENCES deboning_entries(id) ON DELETE CASCADE,
        kg_meat NUMERIC NOT NULL CHECK (kg_meat > 0),
        kg_gross NUMERIC,
        tare_cart_kg NUMERIC,
        tare_e2_kg NUMERIC,
        e2_count INTEGER,
        weigh_mode TEXT,
        weighed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
    """,
    "CREATE INDEX IF NOT EXISTS idx_dtw_entry ON deboning_take_weighings(entry_id)",
    # Miesięczne migawki KPI — fundament trendu w raporcie dla zarządu.
    # Korekty rozbioru wchodzą WSTECZ (storno, zmiana partii, korekty biurowe),
    # więc liczony na żywo trend zmieniałby historię pod prezesem: lipiec
    # wydrukowany 1 sierpnia i ten sam lipiec we wrześniu podawałyby inne
    # liczby. Zamknięty miesiąc jest zamrożony; przeliczenie po korekcie to
    # świadoma decyzja biura (force) ze śladem kto/kiedy.
    # Dane rozbioru zaczynają się 7.07.2026 — tabela startuje pusta i zapełnia
    # się z każdym domkniętym miesiącem.
    """
    CREATE TABLE IF NOT EXISTS kpi_monthly_snapshots (
        id                 TEXT PRIMARY KEY,
        year_month         TEXT NOT NULL UNIQUE,
        closed_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
        closed_by          TEXT,
        kg_quarter         NUMERIC NOT NULL DEFAULT 0,
        kg_meat            NUMERIC NOT NULL DEFAULT 0,
        kg_backs           NUMERIC NOT NULL DEFAULT 0,
        kg_bones           NUMERIC NOT NULL DEFAULT 0,
        missing_kg         NUMERIC NOT NULL DEFAULT 0,
        avg_yield          NUMERIC,
        kg_per_hour        NUMERIC,
        quarter_cost       NUMERIC,
        labor_cost         NUMERIC,
        byproduct_revenue  NUMERIC,
        meat_cost_per_kg   NUMERIC,
        yield_point_value  NUMERIC,
        entries            INTEGER NOT NULL DEFAULT 0,
        batches            INTEGER NOT NULL DEFAULT 0,
        workers            INTEGER NOT NULL DEFAULT 0,
        prod_days          INTEGER NOT NULL DEFAULT 0,
        suppliers          JSONB NOT NULL DEFAULT '[]'::jsonb
    )
    """,
    # Usunięte przyjęcia trzymały swój numer (UNIQUE), więc nie dało się przyjąć
    # ponownie pod tym samym numerem — prod 2026-07-20: „Partia 423 już istnieje".
    # Anulowana dostawa jest z definicji nieruszona (bez rozbioru/mięsa/ubocznych),
    # więc numer wraca do puli; pierwotny numer zostaje w internal_batch_seq.
    # left() zamiast LIKE 'ANUL-%': psycopg2 czyta % w SQL jako placeholder
    # parametru (IndexError przy starcie), a runner połyka błąd instrukcji.
    "UPDATE raw_batches SET internal_batch_no = 'ANUL-' || id "
    "WHERE status='cancelled' AND left(internal_batch_no, 5) <> 'ANUL-'",

    # ── Saldo pojemników (2026-07-29) ────────────────────────────────
    # Kartoteka tożsamości: dostawca i odbiorca o TYM SAMYM NIP-ie to jeden
    # partner, więc mają jedno saldo. `suppliers`/`clients` zostają nietknięte
    # — to warstwa wyłącznie na potrzeby nośników zwrotnych.
    """CREATE TABLE IF NOT EXISTS container_partners (
        id         TEXT PRIMARY KEY,
        nip        TEXT,
        name       TEXT NOT NULL,
        address    TEXT DEFAULT '',
        active     BOOLEAN NOT NULL DEFAULT true,
        created_at TIMESTAMPTZ DEFAULT now()
    )""",
    "CREATE UNIQUE INDEX IF NOT EXISTS idx_container_partners_nip "
    "ON container_partners(nip) WHERE nip IS NOT NULL AND nip <> ''",
    """CREATE TABLE IF NOT EXISTS container_partner_links (
        partner_id TEXT NOT NULL REFERENCES container_partners(id),
        ref_type   TEXT NOT NULL,
        ref_id     TEXT NOT NULL,
        PRIMARY KEY (ref_type, ref_id)
    )""",
    # UWAGA KOLEJNOŚCI: container_docs MUSI powstać przed container_movements
    # (FK doc_id). Migracje wykonują się po kolei, a błąd pojedynczej
    # instrukcji jest tylko logowany — odwrotna kolejność dałaby CICHĄ awarię
    # widoczną dopiero przy pierwszym zapisie.
    """CREATE TABLE IF NOT EXISTS container_docs (
        id               TEXT PRIMARY KEY,
        number           TEXT NOT NULL,
        seq              INTEGER NOT NULL DEFAULT 0,
        year_month       TEXT NOT NULL DEFAULT '',
        partner_id       TEXT NOT NULL REFERENCES container_partners(id),
        partner_snapshot JSONB DEFAULT '{}',
        seller           JSONB DEFAULT '{}',
        doc_date         DATE NOT NULL,
        driver           TEXT DEFAULT '',
        vehicle          TEXT DEFAULT '',
        lines            JSONB DEFAULT '[]',
        balance_after    JSONB DEFAULT '{}',
        status           TEXT NOT NULL DEFAULT 'wystawiony',
        notes            TEXT DEFAULT '',
        created_by       TEXT,
        created_at       TIMESTAMPTZ DEFAULT now()
    )""",
    "CREATE INDEX IF NOT EXISTS idx_container_docs_partner ON container_docs(partner_id)",
    "CREATE INDEX IF NOT EXISTS idx_container_docs_ym ON container_docs(year_month)",
    # Księga nośników. qty ZE ZNAKIEM: dodatnie = przyjechało do nas (my
    # winni), ujemne = wyjechało od nas (oni winni). Saldo = SUM(qty).
    """CREATE TABLE IF NOT EXISTS container_movements (
        id            TEXT PRIMARY KEY,
        partner_id    TEXT NOT NULL REFERENCES container_partners(id),
        asset_type    TEXT NOT NULL,
        qty           INTEGER NOT NULL,
        source_type   TEXT NOT NULL,
        source_id     TEXT,
        doc_id        TEXT REFERENCES container_docs(id),
        movement_date DATE NOT NULL,
        confirmed     BOOLEAN NOT NULL DEFAULT false,
        note          TEXT DEFAULT '',
        created_by    TEXT,
        created_at    TIMESTAMPTZ DEFAULT now(),
        CONSTRAINT container_movements_asset_ck
            CHECK (asset_type = ANY (ARRAY['e2','pallet_h1','pallet_other']))
    )""",
    "CREATE INDEX IF NOT EXISTS idx_container_mov_partner "
    "ON container_movements(partner_id, asset_type)",
    "CREATE INDEX IF NOT EXISTS idx_container_mov_source "
    "ON container_movements(source_type, source_id)",
    "CREATE INDEX IF NOT EXISTS idx_container_mov_date ON container_movements(movement_date)",
    # Kaliber i nośniki na przyjęciu surowca. container_kg NULL = niekalibrowany
    # (containers_count wpisuje wtedy operator).
    "ALTER TABLE raw_batches ADD COLUMN IF NOT EXISTS container_kg NUMERIC(6,2)",
    "ALTER TABLE raw_batches ADD COLUMN IF NOT EXISTS containers_count INTEGER",
    "ALTER TABLE raw_batches ADD COLUMN IF NOT EXISTS pallets_h1 INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE raw_batches ADD COLUMN IF NOT EXISTS pallets_other INTEGER NOT NULL DEFAULT 0",
    # Palety na dokumencie WZ. Palety są na POZIOMIE DOKUMENTU (transport wiezie
    # N palet łącznie), pojemniki zostają na pozycjach (wynikają z masy partii).
    "ALTER TABLE wz_documents ADD COLUMN IF NOT EXISTS pallets_h1 INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE wz_documents ADD COLUMN IF NOT EXISTS pallets_other INTEGER NOT NULL DEFAULT 0",
    # Powiązanie dokumentu pojemnikowego z konkretną dostawą. Przyjęcie surowca
    # JUŻ zaksięgowało nośniki, więc przy powiązaniu kolumna „Dostawa/odbiór"
    # jest tylko REFERENCJĄ na papierze — księguje się wyłącznie zwrot.
    # Bez tego jedna fizyczna dostawa 600 sztuk podbiłaby saldo o 1200.
    "ALTER TABLE container_docs ADD COLUMN IF NOT EXISTS linked_source_type TEXT",
    "ALTER TABLE container_docs ADD COLUMN IF NOT EXISTS linked_source_id TEXT",
    # Jedna dostawa bywa rozbita na KILKA partii przyjęcia (jedna ciężarówka
    # Koko → dwie partie), a druk pojemnikowy ma objąć je razem. Stąd lista
    # źródeł; kolumny pojedyncze zostają dla zgodności i prostych odczytów.
    # Liczba pojemników wpisana na WZ przez operatora. NULL = weź sumę
    # z pozycji. Bez tej kolumny pole „Pojemniki" na dokumencie sterowało
    # tylko drukiem, a saldo księgowało po cichu sumę z pozycji — operator
    # wpisywał 0, a saldo schodziło o 1741 (prod 2026-07-30).
    "ALTER TABLE wz_documents ADD COLUMN IF NOT EXISTS containers_total INTEGER",
    # Przyjęcie NA USŁUGĘ: mięso powierzone przez klienta, z którego robimy
    # kebab na jego zlecenie. Osobna seria numerów (48U, 49U…), bo towar jest
    # cudzy — mimo że leży w tym samym magazynie i normalnie się go masuje.
    "ALTER TABLE raw_batches ADD COLUMN IF NOT EXISTS is_service BOOLEAN NOT NULL DEFAULT false",
    # Rodzaje nośników rozbite na osobne salda (siatka E1, europaleta,
    # plastik, drewno) — siatki nie zwraca się europaletą. CHECK musi je
    # znać, inaczej każdy taki ruch padłby na CheckViolation.
    "ALTER TABLE container_movements DROP CONSTRAINT IF EXISTS container_movements_asset_ck",
    "ALTER TABLE container_movements ADD CONSTRAINT container_movements_asset_ck "
    "CHECK (asset_type = ANY (ARRAY['e2','net_e1','pallet_h1','pallet_euro',"
    "'pallet_plastic','pallet_wood','pallet_other']))",
    # Rodzaj wybrany w polu „inne opakowania / palety" na przyjęciu i WZ.
    "ALTER TABLE raw_batches ADD COLUMN IF NOT EXISTS pallets_other_kind TEXT",
    "ALTER TABLE wz_documents ADD COLUMN IF NOT EXISTS pallets_other_kind TEXT",
    # Pierwszy numer usługowy ma być 48U — sekwencja startuje z 47.
    "INSERT INTO sequences (key, value) VALUES ('service_batch_seq', 47) "
    "ON CONFLICT (key) DO NOTHING",
    "ALTER TABLE container_docs ADD COLUMN IF NOT EXISTS linked_sources JSONB DEFAULT '[]'",
    "UPDATE container_docs SET linked_sources = "
    "  jsonb_build_array(jsonb_build_object('sourceType', linked_source_type, "
    "                                       'sourceId',   linked_source_id)) "
    "WHERE linked_source_id IS NOT NULL "
    "  AND COALESCE(jsonb_array_length(linked_sources), 0) = 0",
    "CREATE INDEX IF NOT EXISTS idx_container_docs_sources "
    "ON container_docs USING gin (linked_sources)",

    # ── Godziny pracowników ogólnych ──
    # Jeden wiersz na (pracownik, dzień). `time_to` NULL = zmiana OTWARTA:
    # biuro zapisuje rano sam start (6:00) i domyka po południu, czasem
    # dopiero po dwóch dniach. `status` jest osobno, bo BRAK WIERSZA znaczy
    # „jeszcze nie wpisane", a to zupełnie co innego niż „wolne".
    "ALTER TABLE workers ADD COLUMN IF NOT EXISTS rate_per_hour NUMERIC(10,2) DEFAULT 0",
    """CREATE TABLE IF NOT EXISTS worker_hours (
        id          TEXT PRIMARY KEY,
        worker_id   TEXT NOT NULL,
        work_date   DATE NOT NULL,
        status      TEXT NOT NULL DEFAULT 'work',
        time_from   TEXT,
        time_to     TEXT,
        hours       NUMERIC(5,2),
        note        TEXT DEFAULT '',
        created_by  TEXT,
        created_at  TIMESTAMPTZ DEFAULT now(),
        updated_at  TIMESTAMPTZ DEFAULT now(),
        UNIQUE (worker_id, work_date)
    )""",
    "CREATE INDEX IF NOT EXISTS idx_worker_hours_date ON worker_hours (work_date)",
    "ALTER TABLE worker_hours DROP CONSTRAINT IF EXISTS worker_hours_status_ck",
    "ALTER TABLE worker_hours ADD CONSTRAINT worker_hours_status_ck "
    "CHECK (status = ANY (ARRAY['work','off','vacation','sick','absent']))",

    # ── Potrącenia oczekujące ──
    # Dopisywane w dowolnym momencie (np. w poniedziałek) i czekające na
    # rozliczenie. Przy rozliczeniu przepisywane do settlement_deductions,
    # które pozostaje JEDYNYM źródłem dla paska wypłaty i druku zbiorczego.
    """CREATE TABLE IF NOT EXISTS worker_deductions (
        id             TEXT PRIMARY KEY,
        worker_id      TEXT NOT NULL,
        deduction_date DATE NOT NULL,
        description    TEXT NOT NULL,
        amount         NUMERIC(10,2) NOT NULL,
        source_type    TEXT DEFAULT 'manual',
        source_id      TEXT,
        status         TEXT DEFAULT 'pending',
        settlement_id  TEXT,
        created_by     TEXT,
        created_at     TIMESTAMPTZ DEFAULT now()
    )""",
    "CREATE INDEX IF NOT EXISTS idx_worker_deductions_worker "
    "ON worker_deductions (worker_id, status, deduction_date)",
    "CREATE INDEX IF NOT EXISTS idx_worker_deductions_source "
    "ON worker_deductions (source_type, source_id)",

    # ── Rozliczenie na podstawie godzin ──
    "ALTER TABLE payroll_settlements ADD COLUMN IF NOT EXISTS hours_total NUMERIC(10,2) DEFAULT 0",
    "ALTER TABLE payroll_settlements ADD COLUMN IF NOT EXISTS rate_per_hour NUMERIC(10,2) DEFAULT 0",
    "ALTER TABLE payroll_settlements ADD COLUMN IF NOT EXISTS basis TEXT DEFAULT 'kg'",

    # ── Premia niedzielna (godzinowi) ──
    # Dodatek do stawki liczony WYŁĄCZNIE za godziny przepracowane
    # w niedzielę. Osobny przełącznik, bo kwotę chcemy zachować także wtedy,
    # gdy premia jest chwilowo wyłączona.
    "ALTER TABLE workers ADD COLUMN IF NOT EXISTS sunday_bonus_enabled BOOLEAN DEFAULT false",
    "ALTER TABLE workers ADD COLUMN IF NOT EXISTS sunday_bonus_per_hour NUMERIC(10,2) DEFAULT 0",
    # Na rozliczeniu zapisujemy migawkę — pasek ma pokazać, ile godzin
    # niedzielnych i po jakim dodatku poszło, nawet gdy stawka się potem zmieni.
    "ALTER TABLE payroll_settlements ADD COLUMN IF NOT EXISTS sunday_hours NUMERIC(10,2) DEFAULT 0",
    "ALTER TABLE payroll_settlements ADD COLUMN IF NOT EXISTS sunday_bonus_per_hour NUMERIC(10,2) DEFAULT 0",

    # ── Druga zmiana w tym samym dniu (sporadycznie: 6-15, potem 18-20) ──
    # Unikalność schodzi z (pracownik, dzień) na (pracownik, dzień, nr) —
    # samo zdjęcie constraintu wpuściłoby przypadkowe duplikaty tej samej
    # zmiany. Istniejące wiersze dostają seq=1, więc nic nie ginie.
    "ALTER TABLE worker_hours ADD COLUMN IF NOT EXISTS seq INTEGER NOT NULL DEFAULT 1",
    "ALTER TABLE worker_hours DROP CONSTRAINT IF EXISTS worker_hours_worker_id_work_date_key",
    "ALTER TABLE worker_hours DROP CONSTRAINT IF EXISTS worker_hours_worker_date_seq_key",
    "ALTER TABLE worker_hours ADD CONSTRAINT worker_hours_worker_date_seq_key "
    "UNIQUE (worker_id, work_date, seq)",

    # ── Uznania (odwrotność potrącenia: dodatek, zwrot, premia uznaniowa) ──
    # Ta sama kolejka co potrącenia, tylko znak przeciwny. `amount` zostaje
    # DODATNIA, o kierunku decyduje `kind` — ujemne kwoty w tabeli pieniędzy
    # to proszenie się o pomyłkę przy sumowaniu.
    "ALTER TABLE worker_deductions ADD COLUMN IF NOT EXISTS kind TEXT DEFAULT 'deduction'",
    "ALTER TABLE worker_deductions DROP CONSTRAINT IF EXISTS worker_deductions_kind_ck",
    "ALTER TABLE worker_deductions ADD CONSTRAINT worker_deductions_kind_ck "
    "CHECK (kind = ANY (ARRAY['deduction','credit']))",
    "ALTER TABLE settlement_deductions ADD COLUMN IF NOT EXISTS kind TEXT DEFAULT 'deduction'",

    # ── Premia sobotnia (bliźniacza do niedzielnej) ──
    "ALTER TABLE workers ADD COLUMN IF NOT EXISTS saturday_bonus_enabled BOOLEAN DEFAULT false",
    "ALTER TABLE workers ADD COLUMN IF NOT EXISTS saturday_bonus_per_hour NUMERIC(10,2) DEFAULT 0",
    "ALTER TABLE payroll_settlements ADD COLUMN IF NOT EXISTS saturday_hours NUMERIC(10,2) DEFAULT 0",
    "ALTER TABLE payroll_settlements ADD COLUMN IF NOT EXISTS saturday_bonus_per_hour NUMERIC(10,2) DEFAULT 0",

    # ── Dniówka: płatne za OBECNOŚĆ, nie za godziny ──
    # Myjący dostaje 150 zł za dzień, w którym był — godziny nie mają dla
    # niego znaczenia, więc w grafiku wybiera się tylko obecny/nieobecny.
    "ALTER TABLE workers ADD COLUMN IF NOT EXISTS pay_mode TEXT DEFAULT 'hourly'",
    # Kto dostaje wypłatę raz w miesiącu, nie zaznacza się sam w wypłatach tygodnia.
    "ALTER TABLE workers ADD COLUMN IF NOT EXISTS pay_period TEXT NOT NULL DEFAULT 'weekly'",
    "ALTER TABLE workers DROP CONSTRAINT IF EXISTS workers_pay_mode_ck",
    "ALTER TABLE workers ADD CONSTRAINT workers_pay_mode_ck "
    "CHECK (pay_mode = ANY (ARRAY['hourly','daily']))",
    "ALTER TABLE workers ADD COLUMN IF NOT EXISTS rate_per_day NUMERIC(10,2) DEFAULT 0",
    "ALTER TABLE payroll_settlements ADD COLUMN IF NOT EXISTS days_total NUMERIC(10,2) DEFAULT 0",
    "ALTER TABLE payroll_settlements ADD COLUMN IF NOT EXISTS rate_per_day NUMERIC(10,2) DEFAULT 0",

    # ── Przyjęcie = dokument całej dostawy ──
    # Jedna dostawa (np. 10 t ćwiartki) dostaje JEDEN numer przyjęcia
    # („12/08/2026") i rozpada się na kilka numerów porządkowych (471, 472).
    # Dotąd numeru przyjęcia nie było wcale i nic nie łączyło tych partii —
    # karta HACCP 1.1.1 ma na niego osobną kolumnę (a).
    """CREATE TABLE IF NOT EXISTS receptions (
        id               TEXT PRIMARY KEY,
        reception_no     TEXT NOT NULL,
        reception_seq    INTEGER NOT NULL DEFAULT 0,
        reception_period TEXT NOT NULL DEFAULT '',
        received_date    DATE,
        supplier_id      TEXT,
        supplier_name    TEXT DEFAULT '',
        document_no      TEXT DEFAULT '',
        notes            TEXT DEFAULT '',
        created_at       TEXT
    )""",
    # Numer przyjęcia (12/08) NIE jest unikalny w skali lat — „1/08" wraca
    # w każdym sierpniu, bo zakład tak go zapisuje na kartach HACCP.
    # Unikalności pilnuje prawdziwy klucz: miesiąc dostawy + numer w miesiącu.
    "DROP INDEX IF EXISTS uq_receptions_no",
    # Przyjęcie NA USŁUGĘ ma własną serię („1/08U"), więc ta sama para
    # (miesiąc, numer) występuje legalnie dwa razy — raz w każdej serii.
    "ALTER TABLE receptions ADD COLUMN IF NOT EXISTS is_service BOOLEAN NOT NULL DEFAULT false",
    "DROP INDEX IF EXISTS uq_receptions_period_seq",
    "CREATE UNIQUE INDEX IF NOT EXISTS uq_receptions_period_seq_series "
    "ON receptions(reception_period, reception_seq, is_service)",
    # HDI dostawcy ma WŁASNY numer („33656") i osobno wskazuje dokument
    # handlowy („do dokumentu: WZ 388/MDU/08/2026"). Karta 1.1.1 kol. (e)
    # dopuszcza jedno albo drugie, więc trzymamy oba.
    "ALTER TABLE receptions ADD COLUMN IF NOT EXISTS hdi_no TEXT DEFAULT ''",
    # Sumy ZE STOPKI HDI: „Masa netto: 9 000,00" i „Ilość pojemników: 600".
    # Służą wyłącznie kontroli przepisania dokumentu — stan magazynu liczy się
    # z pozycji, nie stąd.
    "ALTER TABLE receptions ADD COLUMN IF NOT EXISTS doc_kg NUMERIC(12,3)",
    "ALTER TABLE receptions ADD COLUMN IF NOT EXISTS doc_containers INTEGER",
    # Skan HDI dostawcy przypięty do przyjęcia — dokument do okazania przy
    # kontroli („na podstawie czego przyjęliście ten surowiec").
    "ALTER TABLE receptions ADD COLUMN IF NOT EXISTS hdi_scan TEXT DEFAULT ''",
    "CREATE INDEX IF NOT EXISTS idx_receptions_date ON receptions(received_date)",
    "CREATE INDEX IF NOT EXISTS idx_receptions_supplier ON receptions(supplier_id)",
    "ALTER TABLE raw_batches ADD COLUMN IF NOT EXISTS reception_id TEXT",
    "CREATE INDEX IF NOT EXISTS idx_raw_batches_reception ON raw_batches(reception_id)",

    # Partie DOSTAWCY w obrębie przyjęcia. Dotąd ginęły: formularz zbierał
    # pozycje HDI (numer + kg + data uboju), a backend sklejał same numery
    # w jeden string `raw_batches.supplier_batch_no` i gubił kilogramy —
    # nie dało się udowodnić, że A001-A005 (6000 kg) poszły w numer 400.
    # raw_batch_id = do którego numeru porządkowego trafiła dana partia.
    """CREATE TABLE IF NOT EXISTS reception_supplier_batches (
        id                TEXT PRIMARY KEY,
        reception_id      TEXT NOT NULL,
        raw_batch_id      TEXT,
        supplier_batch_no TEXT NOT NULL DEFAULT '',
        kg                NUMERIC(12,3),
        slaughter_date    DATE,
        expiry_date       DATE,
        seq               INTEGER NOT NULL DEFAULT 0
    )""",
    # Rozbicie wsadów surowca NA SESJĘ masowania (jedna sesja = jedna partia
    # przyprawionego). Operator wpisuje je przy potwierdzaniu masowania, ale
    # dotąd ginęło: ruch zużycia zapisuje source_id=zlecenie, więc gdy jedno
    # zlecenie rodziło kilka partii, nie dało się powiedzieć ile kg poszło do
    # której. Bez tego karta 2.5.1 nie odpowiada na pytanie weterynarii,
    # skąd wzięła się partia PP.
    """CREATE TABLE IF NOT EXISTS mixing_session_lots (
        id            TEXT PRIMARY KEY,
        session_id    TEXT NOT NULL REFERENCES mixing_sessions(id) ON DELETE CASCADE,
        meat_stock_id TEXT,
        raw_batch_no  TEXT,
        kg            NUMERIC(12,3) NOT NULL DEFAULT 0
    )""",
    "CREATE INDEX IF NOT EXISTS idx_msl_session ON mixing_session_lots(session_id)",
    # Numer karty realizacji produkcji (PK/N/MM/RR wg instrukcji 2.5). Numer
    # NADAJEMY RAZ i przechowujemy: to numer dokumentu HACCP, który spina
    # numery przyjęć surowca, dodatków i opakowań — nie może się przesunąć,
    # gdy w minionym dniu dojdzie kolejna receptura.
    """CREATE TABLE IF NOT EXISTS production_cards (
        id         TEXT PRIMARY KEY,
        plan_date  DATE NOT NULL,
        recipe_id  TEXT NOT NULL,
        card_no    TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        UNIQUE (plan_date, recipe_id)
    )""",
    # Karta PK: ewidencja zużycia dostaw DF (oPRP 2.5.1) — po tabeli kart.
    *PRODUCTION_CARDS_DDL,
    # Wycofanie z rynku i test wycofania (oPRP 2.7).
    *RECALL_DDL,

    # Numery zwolnione anulowaniem — wracają do puli, żeby seria była CIĄGŁA
    # (decyzja właściciela 20.08.2026). Rejestr zamiast szukania dziur w całej
    # historii: wolno użyć ponownie tylko numeru, który MY zwolniliśmy, a nie
    # takiego, który zniknął przy dawnych ręcznych porządkach (416, 448-450).
    """CREATE TABLE IF NOT EXISTS numery_zwolnione (
        seria      TEXT NOT NULL,
        seq        INTEGER NOT NULL,
        zwolniony  TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY (seria, seq)
    )""",

    # Układ palety u dostawcy: ile pojemników wchodzi na jedną paletę.
    # KOKO układa 9 na warstwę × 4 warstwy = 36, inni po 8 = 32. Biuro drukuje
    # z tego zawieszki na palety, więc liczba musi siedzieć przy dostawcy.
    # NULL = nieustawiony, wtedy ekran bierze DEFAULT_CONTAINERS_PER_PALLET.
    "ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS containers_per_pallet INTEGER",

    # Numery WZ wracają do puli po anulowaniu (21.08.2026), więc o pomyłkę
    # łatwiej niż dotąd — unikat jest ostatnią linią obrony przed dwoma
    # dokumentami o tym samym numerze. Anulowane siedzą poza serią (seq >= 9000)
    # i też są unikalne, więc indeks przechodzi na istniejących danych.
    #
    # Definicja historyczna była `(year_month, seq)` — usunięta stąd (2026-09-09),
    # bo po dodaniu serii WM jest trwałym no-opem: nazwa indeksu już istnieje,
    # `IF NOT EXISTS` nie podmieni jej kolumn. Właściwa, dopisywana po serii
    # definicja żyje w `_zapewnij_unikat_wz_seria` (patrz niżej w tym pliku).

    "CREATE INDEX IF NOT EXISTS idx_rsb_reception ON reception_supplier_batches(reception_id)",
    "CREATE INDEX IF NOT EXISTS idx_rsb_raw_batch ON reception_supplier_batches(raw_batch_id)",

    # ── Prognoza zakończenia produkcji ────────────────────────────────
    #
    # Log zapisów sztuk. Bez niego po dniu produkcyjnym nie zostaje ŻADEN
    # ślad czasowy: `progress_updated_at` trzyma tylko ostatni zapis, a
    # `worker_entries[].addedAt` tylko pierwszy wpis osoby na pozycji.
    """CREATE TABLE IF NOT EXISTS production_work_events (
        id           TEXT PRIMARY KEY,
        plan_id      TEXT NOT NULL,
        plan_line_id TEXT NOT NULL,
        recipe_id    TEXT,
        recipe_name  TEXT,
        kg_per_unit  NUMERIC NOT NULL DEFAULT 0,
        pieces_delta INTEGER NOT NULL,
        worker_id    TEXT,
        worker_name  TEXT,
        crew_size    INTEGER NOT NULL DEFAULT 0,
        at           TIMESTAMPTZ NOT NULL DEFAULT now()
    )""",
    "CREATE INDEX IF NOT EXISTS idx_work_events_plan ON production_work_events (plan_id, at)",

    # Przerwy. Do tej pory żyły w `useState` ekranu i ginęły przy odświeżeniu
    # — razem z blokadą zapisu sztuk, która na nich stoi.
    """CREATE TABLE IF NOT EXISTS production_breaks (
        id         TEXT PRIMARY KEY,
        plan_id    TEXT NOT NULL,
        started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        ended_at   TIMESTAMPTZ
    )""",
    "CREATE INDEX IF NOT EXISTS idx_breaks_plan ON production_breaks (plan_id, started_at)",

    # Próbki tempa — JEDNA na (dzień, receptura). Trzymamy próbki, a nie
    # gotową średnią: `tablet_reopen` pozwala cofnąć zamknięcie dnia, a
    # średniej doliczanej przyrostowo nie da się cofnąć.
    """CREATE TABLE IF NOT EXISTS production_rate_samples (
        plan_id      TEXT NOT NULL,
        recipe_id    TEXT NOT NULL DEFAULT '',
        plan_date    DATE,
        kg           NUMERIC NOT NULL DEFAULT 0,
        person_hours NUMERIC NOT NULL DEFAULT 0,
        computed_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY (plan_id, recipe_id)
    )""",

    # Zakres dostaw dostawcy — kolumna karty 1.3.2 oPRP („Lista dostawców
    # opakowań, przypraw, dodatków technologicznych…"). Wpisywana ręcznie
    # w kartotece, bo to deklaracja zakresu współpracy, a nie historia dostaw.
    "ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS supply_scope TEXT",

    # Nazwa rodzaju NA DOKUMENTACH (HDI). Rodzaj w MES nazywa się tak, jak go
    # planuje produkcja („KEBAB MIX 95/5"), a klient ma na dokumencie widzieć
    # nazwę handlową („KEBAB MIX") — proporcji składu nie pokazujemy odbiorcy.
    # NULL/puste = na dokumencie idzie zwykła nazwa rodzaju.
    "ALTER TABLE product_types ADD COLUMN IF NOT EXISTS document_name TEXT",

    # Ziarno prognozy: 120 kg/h na osobę układającą (wartość od właściciela,
    # 27.08.2026) i planowana przerwa. W app_settings, żeby biuro mogło je
    # poprawić bez wdrożenia.
    """INSERT INTO app_settings (key, value)
       VALUES ('production.seed_kg_per_person_hour', '120'::jsonb)
       ON CONFLICT (key) DO NOTHING""",
    """INSERT INTO app_settings (key, value)
       VALUES ('production.planned_break_minutes', '30'::jsonb)
       ON CONFLICT (key) DO NOTHING""",

    # ── Stan surowca: chłodzony / mrożony (mięso czerwone, 30.08.2026) ──
    # Cecha DOSTAWY, nie rodzaju surowca: ta sama wołowina 80/20 i ten sam łój
    # otokowy przyjeżdżają raz świeże, raz w blokach. Podwojenie słownika
    # zmusiłoby recepturę (product_types.components) do wyboru między
    # mrożonym a świeżym, a instrukcja 2.5 pkt 5.1.1 i tak każe blok
    # rozdrobnić na wilku i wymieszać z mięsem chłodzonym.
    # Stan decyduje o progu temperatury na karcie 1.1.1 i o magazynie:
    # chłodzony → pom. 3 (+3 °C), mrożony → pom. 6 (−18 °C).
    "ALTER TABLE raw_batches ADD COLUMN IF NOT EXISTS storage_state TEXT NOT NULL DEFAULT 'chlodzony'",
    "ALTER TABLE meat_stock ADD COLUMN IF NOT EXISTS storage_state TEXT NOT NULL DEFAULT 'chlodzony'",

    # ── Przyjęcie DDFiP: przyprawy, dodatki, opakowania (instrukcja 1.3) ──
    #
    # DOKUMENT dostawy artykułów pomocniczych — odpowiednik `receptions` dla
    # surowca. Osobna seria numerów „DF/1/08" (litera odróżnia go od numeru
    # przyjęcia mięsa „1/08") i osobna karta 1.3.1.
    #
    # Kolumny odwzorowują karta 1.3.1 (a-k):
    #   a reception_no · b supplier_name · c assortment · d received_date
    #   e document_no · f visual_check · g compliance_check · h notes
    #   i decision · j done_by · k checked_by
    #
    # `assortment` jest DENORMALIZOWANY z pozycji, bo dostawa ODRZUCONA
    # (decision='N') nie tworzy żadnych lotów magazynu, a instrukcja 1.3 każe
    # ją mimo to zarejestrować („posłużyć ono może w przyszłości do oceny
    # dostawców"). Bez tej kolumny odrzucona dostawa nie miałaby czym wypełnić
    # kolumny „Asortyment".
    """CREATE TABLE IF NOT EXISTS ingredient_receptions (
        id               TEXT PRIMARY KEY,
        reception_no     TEXT NOT NULL,
        reception_seq    INTEGER NOT NULL DEFAULT 0,
        reception_period TEXT NOT NULL DEFAULT '',
        received_date    DATE,
        supplier_id      TEXT,
        supplier_name    TEXT DEFAULT '',
        assortment       TEXT DEFAULT '',
        document_no      TEXT DEFAULT '',
        visual_check     TEXT DEFAULT 'bz',
        compliance_check TEXT DEFAULT 'bz',
        notes            TEXT DEFAULT '',
        decision         TEXT NOT NULL DEFAULT 'K',
        done_by          TEXT DEFAULT '',
        checked_by       TEXT DEFAULT '',
        created_at       TEXT
    )""",
    # Numer jest unikalny w obrębie MIESIĄCA, nie w skali lat — „DF/1/08"
    # wraca w każdym sierpniu, dokładnie jak numer przyjęcia mięsa.
    "CREATE UNIQUE INDEX IF NOT EXISTS uq_ingredient_receptions_period_seq "
    "ON ingredient_receptions (reception_period, reception_seq)",
    # Kategoria składnika (spice_mix | functional | other). Kolumnę tworzył
    # WYŁĄCZNIE `init_db.py migrate`, a `create_ingredient` wstawia ją zawsze —
    # więc baza postawiona samymi migracjami (tak stawia ją CI i tak stawiał
    # test DB) wywracała się na pierwszym dodanym składniku. Produkcja ma tę
    # kolumnę od dawna, tu tylko domykamy ścieżkę świeżej instalacji.
    "ALTER TABLE ingredients ADD COLUMN IF NOT EXISTS category TEXT DEFAULT 'other'",
    # Pozycja dostawy = lot magazynu przypraw. Dokument wiąże je w jedno auto.
    "ALTER TABLE ingredient_stock ADD COLUMN IF NOT EXISTS reception_id TEXT",
    "CREATE INDEX IF NOT EXISTS idx_ingredient_stock_reception "
    "ON ingredient_stock (reception_id)",
    # Opakowaniowe pozycje dostawy DDFiP. OSOBNA tabela, bo magazyn opakowań
    # nie jest lotowy: `packaging` scala pozycje po nazwie, więc jeden wiersz
    # magazynu pochodzi z wielu dostaw i `packaging.reception_id` byłby
    # kłamstwem. Tu siedzi to, co było NA DOKUMENCIE — ilość, partia dostawcy
    # i termin z konkretnego auta — czyli dokładnie to, czego karta 1.3.1
    # i etykieta palety potrzebują.
    """CREATE TABLE IF NOT EXISTS ingredient_reception_packaging (
        id              TEXT PRIMARY KEY,
        reception_id    TEXT NOT NULL,
        packaging_id    TEXT NOT NULL,
        packaging_name  TEXT NOT NULL DEFAULT '',
        unit            TEXT NOT NULL DEFAULT 'szt',
        qty             DOUBLE PRECISION NOT NULL DEFAULT 0,
        batch_no        TEXT,
        expiry_date     TEXT,
        price_per_unit  DOUBLE PRECISION NOT NULL DEFAULT 0,
        created_at      TEXT NOT NULL
    )""",
    "CREATE INDEX IF NOT EXISTS idx_ingredient_reception_packaging_doc "
    "ON ingredient_reception_packaging (reception_id)",
    # Cofnięta dostawa DF: stan zdjęty, numer i powód zostają (luka w numeracji musi mieć wyjaśnienie).
    # Pozycje cofniętej i odrzuconej dostawy nie mają wierszy magazynu, więc siedzą na dokumencie.
    "ALTER TABLE ingredient_receptions ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ",
    "ALTER TABLE ingredient_receptions ADD COLUMN IF NOT EXISTS cancel_reason TEXT",
    "ALTER TABLE ingredient_receptions ADD COLUMN IF NOT EXISTS lines_snapshot JSONB",
    # Kod katalogowy rodzaju i receptury. Identyfikatory w bazie to cuid-y
    # („7e3090df935f4f509658" = KEBAB MIX) — czytelne dla maszyny, bezużyteczne
    # w cenniku i w wymianie z księgowością.
    "ALTER TABLE product_types ADD COLUMN IF NOT EXISTS code TEXT",
    "ALTER TABLE recipes ADD COLUMN IF NOT EXISTS code TEXT",
    # KATALOG WYROBÓW. Pozycja katalogu to nie sam rodzaj, tylko to, co
    # faktycznie się sprzedaje: rodzaj × receptura × tuleja × gramatura.
    # Ta czwórka jest już kluczem pokrycia zamówień — katalog nie wprowadza
    # nowej tożsamości, tylko nadaje jej numer.
    """CREATE TABLE IF NOT EXISTS product_catalog (
        id                TEXT PRIMARY KEY,
        code              TEXT NOT NULL,
        product_type_id   TEXT NOT NULL DEFAULT '',
        product_type_name TEXT NOT NULL DEFAULT '',
        recipe_id         TEXT NOT NULL DEFAULT '',
        recipe_name       TEXT NOT NULL DEFAULT '',
        packaging_id      TEXT NOT NULL DEFAULT '',
        packaging_name    TEXT NOT NULL DEFAULT '',
        kg_per_unit       DOUBLE PRECISION NOT NULL DEFAULT 0,
        active            BOOLEAN NOT NULL DEFAULT true,
        created_at        TEXT NOT NULL
    )""",
    # Tożsamość pozycji to CZWÓRKA, nie kod — kod wolno zmienić, czwórki nie.
    "CREATE UNIQUE INDEX IF NOT EXISTS uq_product_catalog_tuple "
    "ON product_catalog (product_type_name, recipe_name, packaging_name, kg_per_unit)",
    # Usunięcie palety ważenia zbiorczego. MIĘKKIE: paleta zostaje w bazie ze
    # śladem, kto i dlaczego ją zdjął. Twarde DELETE zabrałoby jedyny dowód,
    # że numer w serii kiedykolwiek istniał — a numery są dzienne i ciągłe.
    "ALTER TABLE meat_pallets ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ",
    "ALTER TABLE meat_pallets ADD COLUMN IF NOT EXISTS deleted_by TEXT",
    "ALTER TABLE meat_pallets ADD COLUMN IF NOT EXISTS deleted_reason TEXT",
    # ── Kontrola HACCP przy przyjęciu (karta 1.1.1, kolumny f-k) ──
    #
    # OSOBNA tabela, nie kolumny w `receptions`: PUT /api/receptions/{id}
    # przepisuje CAŁY dokument dostawy, więc poprawka kilogramów zrobiona
    # formularzem bez sekcji HACCP wyzerowałaby zmierzoną temperaturę.
    # Wpis powstaje też PÓŹNIEJ niż dostawa (biuro uzupełnia go po pół
    # godziny) i docelowo w innym miejscu — przy rampie.
    """CREATE TABLE IF NOT EXISTS reception_checks (
        reception_id   TEXT PRIMARY KEY REFERENCES receptions(id) ON DELETE CASCADE,
        visual         TEXT,
        temp_chamber   NUMERIC(4,1),
        temp_meat      NUMERIC(4,1),
        kg_match       TEXT,
        notes          TEXT NOT NULL DEFAULT '',
        verdict        TEXT,
        nc_description TEXT NOT NULL DEFAULT '',
        nc_action      TEXT NOT NULL DEFAULT '',
        nc_at          TIMESTAMPTZ,
        created_at     TIMESTAMPTZ NOT NULL,
        updated_at     TIMESTAMPTZ NOT NULL
    )""",

    # ── Przyjęcie dostawy na magazynie (HMI, właściciel 25.12.2026) ──
    #
    # Kto i kiedy przyjął towar oraz ile pustych pojemników i palet oddał kierowcy.
    # Temperatury i ocena idą do `reception_checks`, podpis do `document_signatures`.
    """CREATE TABLE IF NOT EXISTS reception_hall (
        reception_id   TEXT PRIMARY KEY REFERENCES receptions(id) ON DELETE CASCADE,
        accepted_at    TIMESTAMPTZ NOT NULL,
        accepted_by    TEXT NOT NULL DEFAULT '',
        verdict        TEXT NOT NULL,
        ret_e2         INTEGER NOT NULL DEFAULT 0,
        ret_h1         INTEGER NOT NULL DEFAULT 0
    )""",

    # ── Podpisy elektroniczne ──
    #
    # WZÓR rysowany raz, na HMI rozbioru pod kodem serwisowym 0099 — to
    # jedyny dotykowy ekran w zakładzie. Jeden wzór na osobę.
    """CREATE TABLE IF NOT EXISTS signature_samples (
        worker_id  TEXT PRIMARY KEY REFERENCES workers(id) ON DELETE CASCADE,
        png        TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL
    )""",
    # AKT PODPISANIA. `png` i `signer_name` są KOPIĄ, nie referencją:
    # przerysowanie wzoru albo odejście pracownika nie może zmienić
    # dokumentu sprzed roku. `content_hash` wiąże podpis z treścią —
    # zmiana danych po podpisaniu ustawia `superseded_at`.
    """CREATE TABLE IF NOT EXISTS document_signatures (
        id            TEXT PRIMARY KEY,
        doc_type      TEXT NOT NULL,
        doc_id        TEXT NOT NULL,
        role          TEXT NOT NULL,
        worker_id     TEXT NOT NULL REFERENCES workers(id),
        signer_name   TEXT NOT NULL,
        png           TEXT NOT NULL,
        content_hash  TEXT NOT NULL,
        signed_at     TIMESTAMPTZ NOT NULL,
        superseded_at TIMESTAMPTZ
    )""",
    # Jeden AKTYWNY podpis na (dokument, rola). Indeks CZĘŚCIOWY, nie zwykły
    # UNIQUE: unieważnione podpisy zostają jako historia i muszą móc się
    # powtarzać, inaczej ponowne podpisanie po korekcie byłoby niemożliwe.
    "CREATE UNIQUE INDEX IF NOT EXISTS uq_document_signatures_active "
    "ON document_signatures (doc_type, doc_id, role) WHERE superseded_at IS NULL",
    "CREATE INDEX IF NOT EXISTS idx_document_signatures_doc "
    "ON document_signatures (doc_type, doc_id)",
    # Uprawnienia podpisu — dwa, bo kolumny l i m karty 1.1.1 znaczą co innego:
    # „wykonał" to magazynier, „sprawdził" to kierownik albo technolog.
    "ALTER TABLE workers ADD COLUMN IF NOT EXISTS can_sign_performed BOOLEAN NOT NULL DEFAULT false",
    "ALTER TABLE workers ADD COLUMN IF NOT EXISTS can_sign_checked BOOLEAN NOT NULL DEFAULT false",
    # Pelne imie i nazwisko NA DOKUMENTY. Kartoteka trzyma krotkie nazwy
    # robocze („ABY") — dobre na przyciski HMI, bezuzyteczne dla kontroli
    # weterynaryjnej, ktora musi wiedziec, kto podpisal karte HACCP.
    "ALTER TABLE workers ADD COLUMN IF NOT EXISTS full_name TEXT",

    # ── Kolejność pozycji zamówienia ──
    #
    # Biuro (2026-09-02, YALCIN): „pomieszały się receptury i wagi". Dokument
    # nie miał gdzie zapisać swojej kolejności, a `update_order` kasuje
    # wszystkie wiersze i wstawia je od nowa z NOWYMI, losowymi id — więc ani
    # kolejność wpisania, ani `ORDER BY id` nic nie znaczyły.
    "ALTER TABLE client_order_lines ADD COLUMN IF NOT EXISTS position INTEGER NOT NULL DEFAULT 0",
    "CREATE INDEX IF NOT EXISTS idx_client_order_lines_order_pos "
    "ON client_order_lines (order_id, position)",

    # ── Podział wysyłki na fakturę i WZ (właściciel, 2026-09-09). NULL = brak
    # podziału, czyli zamówienie zachowuje się jak przed tą zmianą.
    "ALTER TABLE client_order_lines ADD COLUMN IF NOT EXISTS qty_invoice INTEGER",
    "ALTER TABLE client_orders ADD COLUMN IF NOT EXISTS invoice_kg_target NUMERIC",
    # Pozycja USŁUGOWA (VATAN, 13.11.2026): towar usługobiorcy — produkujemy go
    # na usługę, a fakturuje go sam. Jedzie w tych samych kartonach co nasza
    # sprzedaż, ale idzie tylko na WM (rozchód) i na osobne HDI „usługa";
    # nigdy na WZ klienta ani na fakturę. Decyzja per zamówienie, nie per
    # receptura. False = zwykła sprzedaż, czyli zachowanie sprzed zmiany.
    "ALTER TABLE client_order_lines ADD COLUMN IF NOT EXISTS usluga BOOLEAN NOT NULL DEFAULT false",
    # Priorytet zamówienia dla planowania (21.12.2026): 0 Normalny, 1 Wysoki, 2 Najwyższy.
    "ALTER TABLE client_orders ADD COLUMN IF NOT EXISTS priorytet SMALLINT NOT NULL DEFAULT 0",
    # Produkcja do przodu (31.12.2026): zamówienie z prognozy, bez terminu; prawdziwe zamówienie przejmuje jego sztuki.
    "ALTER TABLE client_orders ADD COLUMN IF NOT EXISTS do_przodu BOOLEAN NOT NULL DEFAULT false",
    # Papiery z podziału przed załadunkiem (21.12.2026): WZ klienta i CMR wystawione
    # z rozpisu, zanim magazyn zeskanuje — pierwszy zakończony kurs przejmuje numer.
    "ALTER TABLE wz_documents ADD COLUMN IF NOT EXISTS przed_zaladunkiem BOOLEAN NOT NULL DEFAULT false",
    "ALTER TABLE cmr_documents ADD COLUMN IF NOT EXISTS przed_zaladunkiem BOOLEAN NOT NULL DEFAULT false",
    # Komplet bez CMR (klienci z Polski, 30.12.2026): numer faktury i auto nie mają wtedy listu, na którym by były.
    "ALTER TABLE loading_orders ADD COLUMN IF NOT EXISTS faktura_nr TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE client_orders ADD COLUMN IF NOT EXISTS papiery_przed JSONB",

    # Seria dokumentu wydania: 'WZ' wychodzi do klienta, 'WM' zostaje w biurze
    # (WZ wewnętrzny na całość dostawy, gdy klient bierze część na fakturę).
    # Przebudowa unikatu ux_wz_ym_seq (żeby liczył się też po serii) siedzi w
    # `_zapewnij_unikat_wz_seria` — DROP+CREATE musi być atomowe (jedna
    # transakcja) i uruchamiać się tylko gdy naprawdę trzeba, nie na każdym
    # DDL-owym statemencie tej listy.
    "ALTER TABLE wz_documents ADD COLUMN IF NOT EXISTS doc_series TEXT DEFAULT 'WZ'",

    # Rozróżnienie dokumentu z PODZIAŁU wysyłki od zwykłego WZ (review Task 4,
    # fix round 1, 2026-09-10). `doc_series` + `source_id` NIE wystarczają:
    # `create_wz_from_order` (stara ścieżka) zapisuje DOKŁADNIE tę samą parę
    # (doc_series='WZ', source_type='order', source_id=order_id), co
    # `wystaw_wz_klienta` — `_istniejacy()` w `split_documents_service.py`
    # znajdowałby stary, niezwiązany z podziałem dokument i uznawał go za
    # "już wystawiony". BRAK DEFAULT — NULL dla wszystkich 177 historycznych
    # dokumentów i każdego przyszłego zwykłego WZ; `'calosc'` dla WZ
    # wewnętrznego (WM), `'wz_klienta'` dla WZ na część niefakturowaną.
    # Nazewnictwo spójne z `scope`, które specyfikacja przewiduje dla CMR i
    # HDI w kolejnych zadaniach tej serii.
    "ALTER TABLE wz_documents ADD COLUMN IF NOT EXISTS split_scope TEXT",

    # Wariant CMR-a: 'calosc' — list przewozowy NA DROGĘ (cała wysyłka, jedzie
    # z kierowcą), 'fv' — list pod fakturę (tylko część fakturowana, liczona
    # z `client_order_lines.qty_invoice`). Oba warianty istnieją OBOK SIEBIE
    # dla tego samego zamówienia, więc idempotencja CMR-a jest per
    # (order_id, scope), a nie per order_id.
    # DEFAULT 'calosc' jest tu WŁAŚCIWY (inaczej niż przy wz_documents.
    # split_scope, gdzie celowo go nie ma): na produkcji są 2 historyczne
    # dokumenty (numery 1/07/26 i 2/07/26, z 2026-07-16 i 2026-07-17), każdy
    # jedyny dla swojego zamówienia — powstały PRZED podziałem wysyłki, czyli
    # na całość — a poprawnie wypełniona kolumna sprawia, że stary CMR nadal
    # odnajduje się jako 'calosc' i nic w zachowaniu biura się nie zmienia.
    "ALTER TABLE cmr_documents ADD COLUMN IF NOT EXISTS scope TEXT DEFAULT 'calosc'",
    # Bezpiecznik na bazę, gdzie kolumna powstała bez DEFAULT (albo wiersz
    # wszedł z jawnym NULL-em): `scope = NULL` NIGDY nie pasuje do WHERE,
    # więc taki dokument byłby dla wyszukiwania niewidzialny i biuro dostałoby
    # DRUGI dokument tego samego wariantu.
    "UPDATE cmr_documents SET scope='calosc' WHERE scope IS NULL",
    # HDI w dwóch wariantach: na całość (zawsze) i do faktury (opcjonalnie).
    # Do części wydawanej na WZ HDI nie powstaje w ogóle — patrz
    # `hdi_service._sprawdz_zakres`. Wszystkie dotychczasowe dokumenty
    # powstały przed podziałem wysyłki, czyli na całość.
    "ALTER TABLE hdi_documents ADD COLUMN IF NOT EXISTS scope TEXT DEFAULT 'calosc'",
    "CREATE UNIQUE INDEX IF NOT EXISTS ux_wz_shipment_scope ON wz_documents(source_id,loading_id,split_scope) WHERE loading_id IS NOT NULL AND COALESCE(status,'')<>'anulowany'",
    "CREATE UNIQUE INDEX IF NOT EXISTS ux_hdi_shipment_scope ON hdi_documents(order_id,loading_id,scope) WHERE loading_id IS NOT NULL AND COALESCE(status,'')<>'anulowany'",
    "UPDATE hdi_documents SET scope='calosc' WHERE scope IS NULL",
    # ── Panel masowania: pojemniki z przyprawami i wsady w masownicach ──
    #
    # Masownica chodzi 50 min, więc operator odważa przyprawy na następne wsady
    # W TYM CZASIE, do ponumerowanych pojemników (numer przeżyje mycie, papierowa
    # etykieta na mokrym pojemniku odpadnie). Pojemnik rezerwuje kilogramy
    # zlecenia — inaczej operator rozpisałby dwa razy to samo.
    """CREATE TABLE IF NOT EXISTS mixing_spice_carts (
        id          TEXT PRIMARY KEY,
        cart_no     INTEGER NOT NULL,
        order_id    TEXT NOT NULL REFERENCES mixing_orders(id) ON DELETE CASCADE,
        recipe_id   TEXT NOT NULL DEFAULT '',
        kg_target   NUMERIC(10,3) NOT NULL DEFAULT 0,
        status      TEXT NOT NULL DEFAULT 'prepared',
        ingredients JSONB NOT NULL DEFAULT '[]'::jsonb,
        created_at  TIMESTAMPTZ DEFAULT now(),
        dumped_at   TIMESTAMPTZ,
        charge_id   TEXT,
        CONSTRAINT mixing_spice_carts_cart_no_ck CHECK (cart_no BETWEEN 1 AND 6)
    )""",
    # Jeden numer pojemnika = jedne przyprawy. Pojemnik wsypany albo anulowany
    # zwalnia numer, więc indeks obejmuje tylko te stojące.
    "CREATE UNIQUE INDEX IF NOT EXISTS idx_spice_cart_no_live "
    "ON mixing_spice_carts(cart_no) WHERE status = 'prepared'",
    "CREATE INDEX IF NOT EXISTS idx_spice_cart_order ON mixing_spice_carts(order_id)",
    # Hala pakuje przyprawy do WORKÓW, nie do pojemników (18.09.2026): jeden
    # wsad to jeden albo kilka worków (200 kg → 1, 600 kg → 3). Liczbę worków
    # wpisuje operator na koniec ważenia — z niej wie, ile sztuk zabrać do
    # maszyny, żeby nie wsypać połowy przypraw.
    "ALTER TABLE mixing_spice_carts ADD COLUMN IF NOT EXISTS bags INTEGER",
    # Ważalnia (19.12.2026): paczka z zapisanymi dostawami przypraw zdjęła je
    # ze stanu przy zamknięciu — odbiór wsadu nie może zdjąć ich drugi raz.
    "ALTER TABLE mixing_spice_carts ADD COLUMN IF NOT EXISTS lots_recorded BOOLEAN NOT NULL DEFAULT false",
    "ALTER TABLE mixing_spice_carts ADD COLUMN IF NOT EXISTS weighed_by TEXT",
    # Numer paczki leci CIĄGLE OD 1 (bez miesiąca i roku), więc stary limit
    # 1–6 z czasów sześciu fizycznych pojemników musi odpaść razem z unikalnym
    # indeksem po numerze „stojących" — numery już się nie powtarzają.
    "ALTER TABLE mixing_spice_carts DROP CONSTRAINT IF EXISTS mixing_spice_carts_cart_no_ck",
    "DROP INDEX IF EXISTS idx_spice_cart_no_live",
    # Unikalność TYLKO dla paczek z nowej numeracji (`bags` wypełnione).
    # Stare pojemniki mają numery zdublowane, bo 1–6 wracały do puli po umyciu:
    # indeks na całej tabeli nie ma prawa powstać i na produkcji padł po cichu
    # (18.09.2026), zostawiając numer bez żadnego strażnika.
    "DROP INDEX IF EXISTS idx_spice_cart_no",
    "CREATE UNIQUE INDEX IF NOT EXISTS idx_spice_cart_no_nowe "
    "ON mixing_spice_carts(cart_no) WHERE bags IS NOT NULL",
    # Licznik paczek startuje za najwyższym numerem, jaki już jest w bazie —
    # inaczej pierwsza paczka po wdrożeniu zderzyłaby się ze starym numerem.
    """INSERT INTO sequences (key, value)
       SELECT 'spice_pack_seq', COALESCE(MAX(cart_no), 0) FROM mixing_spice_carts
       ON CONFLICT (key) DO NOTHING""",
    # Wsad stojący w masownicy. Istnieje po to, żeby paleta znikała z ekranu
    # w chwili ZAŁADOWANIA, a nie dopiero po odbiorze — inaczej dwa wsady
    # wzięłyby tę samą paletę.
    """CREATE TABLE IF NOT EXISTS mixing_charges (
        id          TEXT PRIMARY KEY,
        order_id    TEXT REFERENCES mixing_orders(id) ON DELETE CASCADE,
        machine_id  INTEGER NOT NULL,
        cart_id     TEXT,
        kg_meat     NUMERIC(10,3) NOT NULL DEFAULT 0,
        water_l     NUMERIC(10,3) NOT NULL DEFAULT 0,
        batch_no    TEXT NOT NULL DEFAULT '',
        status      TEXT NOT NULL DEFAULT 'mixing',
        started_at  TIMESTAMPTZ DEFAULT now(),
        finished_at TIMESTAMPTZ,
        session_id  TEXT
    )""",
    "CREATE INDEX IF NOT EXISTS idx_mixing_charges_status ON mixing_charges(status)",
    "CREATE INDEX IF NOT EXISTS idx_mixing_charges_order ON mixing_charges(order_id)",
    # After CREATE TABLE: fresh installations must not lose this column.
    # Wsad niesie własną kopię czasu, niezależną od późniejszych zmian receptury.
    "ALTER TABLE mixing_charges ADD COLUMN IF NOT EXISTS mix_minutes INTEGER",
    # Wsad ZAŁADOWANY, ale jeszcze nie puszczony: maszyna stoi pełna i czeka,
    # aż operator ją świadomie uruchomi — sam albo razem z pozostałymi
    # (właściciel 18.09.2026: „żeby się nie puszczały automatycznie").
    # `started_at` zostaje pusty do startu, bo to od niego liczy się 50 minut.
    "ALTER TABLE mixing_charges ADD COLUMN IF NOT EXISTS loaded_at TIMESTAMPTZ",
    # Paleta mięsa przyprawionego dostaje przy odbiorze WŁASNY numer, ciągiem
    # od 1 — osobnym torem niż paczki przypraw (decyzja właściciela
    # 18.09.2026). Numer idzie na etykietę i jest tym, po czym halę pyta się
    # „która to paleta", gdy dwie partie tej samej receptury stoją obok siebie.
    "ALTER TABLE mixing_charges ADD COLUMN IF NOT EXISTS out_pallet_no INTEGER",
    "CREATE UNIQUE INDEX IF NOT EXISTS idx_mixing_charges_out_pallet "
    "ON mixing_charges(out_pallet_no) WHERE out_pallet_no IS NOT NULL",
    """INSERT INTO sequences (key, value)
       SELECT 'seasoned_pallet_seq', COALESCE(MAX(out_pallet_no), 0) FROM mixing_charges
       ON CONFLICT (key) DO NOTHING""",
    "ALTER TABLE mixing_charges ALTER COLUMN started_at DROP DEFAULT",
    "UPDATE mixing_charges SET loaded_at = started_at WHERE loaded_at IS NULL",
    # Jedna masownica = jeden wsad naraz. Załadowana, choć jeszcze nie puszczona,
    # jest tak samo zajęta jak pracująca.
    "DROP INDEX IF EXISTS idx_mixing_charges_machine_live",
    "CREATE UNIQUE INDEX IF NOT EXISTS idx_mixing_charges_machine_live2 "
    "ON mixing_charges(machine_id) WHERE status IN ('loaded','mixing')",
    """CREATE TABLE IF NOT EXISTS mixing_charge_pallets (
        id            TEXT PRIMARY KEY,
        charge_id     TEXT NOT NULL REFERENCES mixing_charges(id) ON DELETE CASCADE,
        pallet_id     TEXT,
        lot_no        TEXT NOT NULL DEFAULT '',
        meat_stock_id TEXT,
        kg            NUMERIC(12,3) NOT NULL DEFAULT 0
    )""",
    "CREATE INDEX IF NOT EXISTS idx_charge_pallets_charge ON mixing_charge_pallets(charge_id)",
    "CREATE INDEX IF NOT EXISTS idx_charge_pallets_pallet ON mixing_charge_pallets(pallet_id)",
    # Kilogramy ZWAŻONE paleciakiem przy odbiorze. Księgowanie liczy wyrób
    # z receptury (`calc_kg_output`), więc bez tej kolumny odczyt operatora
    # nie zostawiałby śladu — a rozjazd teorii z fizyką bywa na 1-3 kg i to
    # biuro musi go uzgodnić (`reconcile_seasoned_batch`).
    "ALTER TABLE mixing_charges ADD COLUMN IF NOT EXISTS kg_output NUMERIC(10,3) NOT NULL DEFAULT 0",
    # Przyprawy odważone PRZY MASZYNIE (brak gotowego pojemnika). Należą do
    # wsadu, bo nikt ich nigdzie nie odstawiał — pojemnik ma własną tabelę.
    "ALTER TABLE mixing_charges ADD COLUMN IF NOT EXISTS spices JSONB NOT NULL DEFAULT '[]'::jsonb",
    # Paleta ZUŻYTA — mięso z niej zostało wymieszane i przeszło w przyprawione.
    # Osobna kolumna od `deleted_at`: tamto znaczy „zapisana przez pomyłkę,
    # zdjęta ręcznie z powodem", a to jest normalny koniec życia palety.
    "ALTER TABLE meat_pallets ADD COLUMN IF NOT EXISTS consumed_at TIMESTAMPTZ",
    "ALTER TABLE meat_pallets ADD COLUMN IF NOT EXISTS consumed_charge_id TEXT",
    "CREATE INDEX IF NOT EXISTS idx_meat_pallets_zywe ON meat_pallets(production_date) "
    "WHERE deleted_at IS NULL AND consumed_at IS NULL",

    # Zamówienia WYBRANE na auto — wspólna lista wszystkich skanerów.
    #
    # Do 20.09.2026 ta lista (i jej kolejność) żyła w `localStorage` telefonu,
    # więc zamówienie wybrane na urządzeniu A nie istniało dla urządzenia B,
    # a zamówienie ZAKOŃCZONE na A nie miało jak zniknąć z ekranu B — serwer
    # był dociągany wyłącznie jako suma i nigdy nic nie odejmował.
    #
    # Sam skan od zawsze szedł na serwer, ale wybór „to zamówienie jedzie tym
    # autem" powstaje ZANIM padnie pierwszy skan i bez tej tabeli nie miał
    # gdzie zamieszkać.
    #
    # `UNIQUE (vehicle_id, order_id)` to idempotencja na poziomie bazy: dwa
    # skanery dopisujące to samo zamówienie w tej samej chwili nie zrobią
    # duplikatu, bo rozstrzyga constraint, a nie kolejność requestów.
    """CREATE TABLE IF NOT EXISTS vehicle_loading_orders (
        id         TEXT PRIMARY KEY,
        vehicle_id TEXT NOT NULL REFERENCES vehicles(id) ON DELETE CASCADE,
        order_id   TEXT NOT NULL REFERENCES client_orders(id) ON DELETE CASCADE,
        position   INTEGER NOT NULL DEFAULT 0,
        created_at TIMESTAMPTZ DEFAULT now(),
        created_by TEXT DEFAULT '',
        UNIQUE (vehicle_id, order_id)
    )""",
    "CREATE INDEX IF NOT EXISTS idx_vehicle_loading_orders_veh "
    "ON vehicle_loading_orders(vehicle_id, position)",

    # ── Rozrachunki z odbiorcami (24.09.2026) ───────────────────────────
    # Zastępują arkusz PŁATNOŚCI: 27 zakładek, a `PODSUMOWANIE` w nich
    # w całości `#REF!`. Domyślnie WYŁĄCZONE — właściciel rozlicza część
    # kontrahentów, nie wszystkich w kartotece.
    "ALTER TABLE clients ADD COLUMN IF NOT EXISTS "
    "settlement_enabled BOOLEAN NOT NULL DEFAULT false",
    # Waluta PER KLIENT, nie per dokument („w zależności od klienta jest albo
    # euro albo PLN"). Saldo jest wtedy jedną liczbą zamiast dwóch równoległych.
    "ALTER TABLE clients ADD COLUMN IF NOT EXISTS "
    "settlement_currency TEXT NOT NULL DEFAULT 'PLN'",
    # Saldo otwarcia = ODCIĘCIE. Do salda liczą się WYŁĄCZNIE dokumenty
    # o dacie PO `as_of_date`; wszystko wcześniejsze zawiera się w `amount`.
    # Bez tego 177 historycznych WZ doliczyłoby się na wierzchu.
    """CREATE TABLE IF NOT EXISTS client_opening_balances (
        client_id  TEXT PRIMARY KEY REFERENCES clients(id) ON DELETE CASCADE,
        amount     NUMERIC NOT NULL DEFAULT 0,
        currency   TEXT NOT NULL DEFAULT 'PLN',
        as_of_date DATE NOT NULL,
        note       TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ DEFAULT now()
    )""",
    # `kind`: 'wz' (zaciągane z MES) albo 'invoice' (wpisywane przez biuro).
    # `source_id` wskazuje `wz_documents.id` dla 'wz'; dla faktury zostaje
    # puste do czasu integracji z Subiektem.
    """CREATE TABLE IF NOT EXISTS client_charges (
        id         TEXT PRIMARY KEY,
        client_id  TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
        kind       TEXT NOT NULL,
        source_id  TEXT NOT NULL DEFAULT '',
        number     TEXT NOT NULL DEFAULT '',
        doc_date   DATE NOT NULL,
        qty_kg     NUMERIC NOT NULL DEFAULT 0,
        amount     NUMERIC NOT NULL DEFAULT 0,
        currency   TEXT NOT NULL DEFAULT 'PLN',
        note       TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ DEFAULT now()
    )""",
    "CREATE INDEX IF NOT EXISTS idx_client_charges_klient "
    "ON client_charges(client_id, doc_date)",
    # Numer faktury unikalny w obrębie kontrahenta: biuro wpisuje go ręcznie,
    # a pomyłka „wpisałem dwa razy" ma odbić się o bazę, nie o czyjeś oko.
    "CREATE UNIQUE INDEX IF NOT EXISTS uq_client_charges_faktura "
    "ON client_charges(client_id, number) WHERE kind='invoice' AND number <> ''",
    """CREATE TABLE IF NOT EXISTS client_payments (
        id         TEXT PRIMARY KEY,
        client_id  TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
        paid_date  DATE NOT NULL,
        amount     NUMERIC NOT NULL DEFAULT 0,
        currency   TEXT NOT NULL DEFAULT 'PLN',
        note       TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ DEFAULT now()
    )""",
    "CREATE INDEX IF NOT EXISTS idx_client_payments_klient "
    "ON client_payments(client_id, paid_date)",
    # CO OBCIĄŻA SALDO — ustawienie per klient, bo dane pokazują trzy różne
    # wzorce: TRUVA 49 wierszy WZ i 11 faktur, YBM 14 WZ i 63 faktury,
    # NAZAR 1 WZ i 31 faktur. 'both' odtwarza arkusz biura (SALDO ŁĄCZNIE
    # sumuje obie kolumny); 'wz' albo 'invoice' dla odbiorcy, u którego
    # faktura opisuje TĘ SAMĄ dostawę co wydanie — wtedy liczenie obu
    # podwoiłoby dług.
    "ALTER TABLE clients ADD COLUMN IF NOT EXISTS "
    "settlement_basis TEXT NOT NULL DEFAULT 'both'",

    # ── Rozliczenia z odbiorcami (09.11.2026) ──
    # Panel należności: dwie księgi (WZ / FV) liczone osobno, forma płatności
    # niezależna od księgi. Dokumenty z MES, ręczne i (docelowo) z Subiekta
    # w jednej tabeli; wpłaty, salda otwarcia, historia zmian i dziennik
    # kontaktów osobno. Znak kwot: minus = klient winien, plus = nadpłata.
    "ALTER TABLE clients ADD COLUMN IF NOT EXISTS "
    "rozl_termin_wz INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE clients ADD COLUMN IF NOT EXISTS "
    "rozl_termin_fv INTEGER NOT NULL DEFAULT 7",
    "ALTER TABLE clients ADD COLUMN IF NOT EXISTS "
    "rozl_forma_wz TEXT NOT NULL DEFAULT 'gotowka'",
    "ALTER TABLE clients ADD COLUMN IF NOT EXISTS "
    "rozl_forma_fv TEXT NOT NULL DEFAULT 'przelew'",
    "ALTER TABLE clients ADD COLUMN IF NOT EXISTS "
    "rozl_notatka TEXT NOT NULL DEFAULT ''",
    # client_id NULL = WZ bez kontrahenta (czeka na przypisanie).
    """CREATE TABLE IF NOT EXISTS rozl_dokumenty (
        id TEXT PRIMARY KEY,
        client_id TEXT REFERENCES clients(id) ON DELETE SET NULL,
        przypisano_recznie BOOLEAN NOT NULL DEFAULT false,
        ksiega TEXT NOT NULL CHECK (ksiega IN ('wz','fv')),
        zrodlo TEXT NOT NULL CHECK (zrodlo IN ('mes_wz','reczna','subiekt','kurs','otwarcie')),
        source_id TEXT NOT NULL DEFAULT '',
        external_id TEXT NOT NULL DEFAULT '',
        numer TEXT NOT NULL,
        data_dok DATE NOT NULL,
        kwota NUMERIC(14,2) DEFAULT 0,
        waluta TEXT NOT NULL DEFAULT 'PLN',
        termin DATE NOT NULL,
        termin_reczny BOOLEAN NOT NULL DEFAULT false,
        forma TEXT NOT NULL DEFAULT 'przelew' CHECK (forma IN ('gotowka','przelew')),
        stan_zrodla TEXT NOT NULL DEFAULT 'aktywny'
            CHECK (stan_zrodla IN ('aktywny','czeka_na_ceny','anulowany','czeka_na_kwote')),
        brak_vat BOOLEAN NOT NULL DEFAULT false,
        uwagi TEXT NOT NULL DEFAULT '',
        usuniety_at TIMESTAMPTZ,
        usuniety_przez TEXT,
        powod_usuniecia TEXT,
        utworzono TIMESTAMPTZ NOT NULL DEFAULT now(),
        utworzyl TEXT NOT NULL DEFAULT ''
    )""",
    "CREATE UNIQUE INDEX IF NOT EXISTS uq_rozl_dok_wz "
    "ON rozl_dokumenty(source_id) WHERE zrodlo='mes_wz'",
    "CREATE UNIQUE INDEX IF NOT EXISTS uq_rozl_dok_fv "
    "ON rozl_dokumenty(client_id, numer) WHERE ksiega='fv' AND usuniety_at IS NULL",
    "CREATE INDEX IF NOT EXISTS idx_rozl_dok_klient "
    "ON rozl_dokumenty(client_id, ksiega, data_dok)",
    # dokument_id bez FK: dokument może zniknąć, wpłata zostaje.
    # Klucze do clients bez kaskady (RESTRICT): usunięcie kontrahenta nie może
    # po cichu skasować jego wpłat, sald otwarcia ani dziennika — bazy sprzed
    # tej zmiany poprawia _rozl_klucze_bez_kaskady().
    """CREATE TABLE IF NOT EXISTS rozl_wplaty (
        id TEXT PRIMARY KEY,
        client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE RESTRICT,
        ksiega TEXT NOT NULL CHECK (ksiega IN ('wz','fv')),
        forma TEXT NOT NULL CHECK (forma IN ('gotowka','przelew')),
        kwota NUMERIC(14,2) NOT NULL CHECK (kwota > 0),
        waluta TEXT NOT NULL,
        data DATE NOT NULL,
        dokument_id TEXT,
        uwagi TEXT NOT NULL DEFAULT '',
        usuniety_at TIMESTAMPTZ,
        usuniety_przez TEXT,
        powod_usuniecia TEXT,
        utworzono TIMESTAMPTZ NOT NULL DEFAULT now(),
        utworzyl TEXT NOT NULL DEFAULT ''
    )""",
    "CREATE INDEX IF NOT EXISTS idx_rozl_wpl_klient "
    "ON rozl_wplaty(client_id, ksiega, data)",
    # Saldo otwarcia ze znakiem: minus dług, plus nadpłata.
    """CREATE TABLE IF NOT EXISTS rozl_otwarcia (
        client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE RESTRICT,
        ksiega TEXT NOT NULL CHECK (ksiega IN ('wz','fv')),
        kwota NUMERIC(14,2) NOT NULL DEFAULT 0,
        waluta TEXT NOT NULL,
        zalegle_od DATE,
        uwagi TEXT NOT NULL DEFAULT '',
        zmieniono TIMESTAMPTZ NOT NULL DEFAULT now(),
        zmienil TEXT NOT NULL DEFAULT '',
        PRIMARY KEY (client_id, ksiega)
    )""",
    # Historia bez FK: przeżywa usunięcie klienta/dokumentu.
    # obiekt: dokument|wplata|otwarcie|klient; akcja: dodano|kwota|termin|forma|
    # uwagi|anulowano|usunieto|przypisano|wycena|zmiana.
    """CREATE TABLE IF NOT EXISTS rozl_historia (
        id TEXT PRIMARY KEY,
        client_id TEXT,
        obiekt TEXT NOT NULL,
        obiekt_id TEXT NOT NULL DEFAULT '',
        akcja TEXT NOT NULL,
        opis TEXT NOT NULL DEFAULT '',
        przed JSONB,
        po JSONB,
        powod TEXT NOT NULL DEFAULT '',
        kto TEXT NOT NULL DEFAULT '',
        kiedy TIMESTAMPTZ NOT NULL DEFAULT now()
    )""",
    "CREATE INDEX IF NOT EXISTS idx_rozl_hist ON rozl_historia(client_id, kiedy)",
    "CREATE INDEX IF NOT EXISTS idx_rozl_hist_obiekt ON rozl_historia(obiekt, obiekt_id)",
    """CREATE TABLE IF NOT EXISTS rozl_dziennik (
        id TEXT PRIMARY KEY,
        client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE RESTRICT,
        tresc TEXT NOT NULL,
        przypomnij DATE,
        odhaczono_at TIMESTAMPTZ,
        kto TEXT NOT NULL DEFAULT '',
        kiedy TIMESTAMPTZ NOT NULL DEFAULT now()
    )""",
    # ── Rozliczenia — poprawki właściciela (12.11.2026) ──
    # Klient wyłączony z rozrachunków: znika z listy, sum i wydruków salda
    # (jego WZ dalej synchronizują się do księgi — dane nie giną).
    "ALTER TABLE clients ADD COLUMN IF NOT EXISTS "
    "rozl_wylaczony BOOLEAN NOT NULL DEFAULT false",
    # Saldo pod WZ do wyboru (właściciel 18.12.2026) — domyślnie drukowane, jak dotąd.
    "ALTER TABLE clients ADD COLUMN IF NOT EXISTS "
    "rozl_saldo_na_wz BOOLEAN NOT NULL DEFAULT true",
    # Które saldo (właściciel 31.12.2026): 'wszystko' (WZ i faktury), 'wz', 'fv'.
    # Obowiązuje, gdy rozl_saldo_na_wz = true.
    "ALTER TABLE clients ADD COLUMN IF NOT EXISTS "
    "rozl_saldo_zakres TEXT NOT NULL DEFAULT 'wszystko'",
    # WZ „nie licz do rozrachunków” (tylko WZ; FV zawsze liczone) — z powodem.
    # Synchronizacja z MES nigdy tych kolumn nie dotyka.
    "ALTER TABLE rozl_dokumenty ADD COLUMN IF NOT EXISTS "
    "nie_licz BOOLEAN NOT NULL DEFAULT false",
    "ALTER TABLE rozl_dokumenty ADD COLUMN IF NOT EXISTS nie_licz_powod TEXT",
    # Kilogramy dokumentu: WZ z MES — suma kg pozycji (synchronizacja, także
    # wstecznie), FV ręczna — opcjonalnie z okna faktury.
    "ALTER TABLE rozl_dokumenty ADD COLUMN IF NOT EXISTS kg NUMERIC(12,3)",
    # Notatki (dawniej dziennik ustaleń) — usuwane miękko.
    "ALTER TABLE rozl_dziennik ADD COLUMN IF NOT EXISTS usunieto_at TIMESTAMPTZ",
    "ALTER TABLE rozl_dziennik ADD COLUMN IF NOT EXISTS usunieto_przez TEXT",
    # FV z papierów kursu (`zrodlo='kurs'`) przychodzi BEZ KWOTY
    # (`stan_zrodla='czeka_na_kwote'`, kwota NULL) — kwotę wpisuje biuro.
    # Zaległe dokumenty sprzed startu (`zrodlo='otwarcie'`) — saldo otwarcia
    # rozpisane na dokumenty. CHECK-i poszerza `_rozl_poszerz_checki()`
    # (istniejąca baza ma stare definicje); NULL w kwocie tylko dla FV z kursu.
    "ALTER TABLE rozl_dokumenty ALTER COLUMN kwota DROP NOT NULL",
    # Numer zaległego dokumentu unikalny per klient i księga (dla FV pilnuje
    # tego już uq_rozl_dok_fv — dla każdego źródła).
    # FV z kursu: które zamówienia kursu ją zasilają i ile kg każde
    # (`{"<kurs>/<zamówienie>": kg}`) — kg FV to suma, także gdy biuro
    # wystawia kurs po kawałku.
    "ALTER TABLE rozl_dokumenty ADD COLUMN IF NOT EXISTS kurs_zamowienia JSONB",
    "CREATE UNIQUE INDEX IF NOT EXISTS uq_rozl_dok_otwarcie "
    "ON rozl_dokumenty(client_id, ksiega, numer) "
    "WHERE zrodlo='otwarcie' AND usuniety_at IS NULL",
    # Data startu rozliczeń (saldo otwarcia = stan na początek tego dnia).
    """INSERT INTO app_settings (key, value)
       VALUES ('rozliczenia_start', '"2026-11-09"'::jsonb)
       ON CONFLICT (key) DO NOTHING""",

    # ── Palety przeżywają usunięcie/anulowanie/zmianę zamówienia (07.10.2026) ──
    # Poczekalnia palet bez zamówienia (rozpis jako specyfikacja) i aliasy
    # starych kartek PAL|<zamówienie>|<nr> → paleta w nowym zamówieniu.
    """CREATE TABLE IF NOT EXISTS orphan_pallets (
        id               TEXT PRIMARY KEY,
        source_order_id  TEXT NOT NULL,
        source_order_no  TEXT DEFAULT '',
        client_id        TEXT DEFAULT '',
        client_name      TEXT DEFAULT '',
        pallet_no        INTEGER NOT NULL,
        carton_no        INTEGER,
        notes            TEXT DEFAULT '',
        status           TEXT NOT NULL DEFAULT 'created',
        cold_storage_at  TIMESTAMPTZ,
        created_at       TIMESTAMPTZ,
        items            JSONB NOT NULL DEFAULT '[]'::jsonb,
        reason           TEXT DEFAULT '',
        detached_at      TIMESTAMPTZ NOT NULL DEFAULT now()
    )""",
    "CREATE INDEX IF NOT EXISTS idx_orphan_pallets_source ON orphan_pallets(source_order_id, pallet_no)",
    """CREATE TABLE IF NOT EXISTS pallet_label_aliases (
        order_id         TEXT NOT NULL,
        pallet_no        INTEGER NOT NULL,
        target_order_id  TEXT NOT NULL,
        target_pallet_no INTEGER NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY (order_id, pallet_no)
    )""",
    # ── Palety mięsa przyprawionego (plan produkcji, etap 1, 26.11.2026) ──
    # Paleta po masowaniu = partia na hali. Kierownik skanuje jej QR (SP|id)
    # przy wywozie z chłodni; końcówka wraca zważona jako nowa paleta
    # (is_remainder, parent_id). Spec: docs/superpowers/specs/
    # 2026-11-26-plan-produkcji-partie-design.md
    """CREATE TABLE IF NOT EXISTS seasoned_pallets (
        id               TEXT PRIMARY KEY,
        pallet_no        INTEGER NOT NULL,
        charge_id        TEXT,
        seasoned_meat_id TEXT,
        batch_no         TEXT NOT NULL,
        recipe_id        TEXT DEFAULT '',
        recipe_name      TEXT DEFAULT '',
        kg_weighed       NUMERIC(10,3) NOT NULL,
        status           TEXT NOT NULL DEFAULT 'in_cold',
        parent_id        TEXT,
        is_remainder     BOOLEAN NOT NULL DEFAULT false,
        label_printed_at TIMESTAMPTZ,
        taken_at         TIMESTAMPTZ,
        taken_by         TEXT DEFAULT '',
        taken_plan_id    TEXT,
        returned_at      TIMESTAMPTZ,
        kg_returned      NUMERIC(10,3),
        created_at       TIMESTAMPTZ DEFAULT now()
    )""",
    "CREATE INDEX IF NOT EXISTS idx_seasoned_pallets_status ON seasoned_pallets(status)",
    "CREATE INDEX IF NOT EXISTS idx_seasoned_pallets_batch ON seasoned_pallets(batch_no)",
    "CREATE INDEX IF NOT EXISTS idx_seasoned_pallets_plan ON seasoned_pallets(taken_plan_id) WHERE taken_plan_id IS NOT NULL",
    "CREATE UNIQUE INDEX IF NOT EXISTS idx_seasoned_pallets_charge ON seasoned_pallets(charge_id) WHERE charge_id IS NOT NULL",
    """CREATE TABLE IF NOT EXISTS plan_line_pallets (
        plan_line_id TEXT NOT NULL,
        pallet_id    TEXT NOT NULL,
        PRIMARY KEY (plan_line_id, pallet_id)
    )""",
    "ALTER TABLE production_plans ADD COLUMN IF NOT EXISTS pallet_gate BOOLEAN NOT NULL DEFAULT false",
    # Plan B: kolejność palet w pozycji (biuro układa, z której palety najpierw).
    "ALTER TABLE plan_line_pallets ADD COLUMN IF NOT EXISTS position INTEGER NOT NULL DEFAULT 0",
    "CREATE INDEX IF NOT EXISTS idx_plan_line_pallets_pallet ON plan_line_pallets(pallet_id)",
    # Plan B: stan wydruku etykiet z PROTRIMA, teoria i czas masowania palety.
    "ALTER TABLE finished_units ADD COLUMN IF NOT EXISTS label_printed_at TIMESTAMPTZ NULL",
    "ALTER TABLE seasoned_pallets ADD COLUMN IF NOT EXISTS mixed_at TIMESTAMPTZ NULL",
    "ALTER TABLE seasoned_pallets ADD COLUMN IF NOT EXISTS kg_theory NUMERIC(10,3) NULL",
    # Paleta bez etykiety z QR (stan chłodni z dnia wdrożenia) — hala wywozi ją
    # z listy palet planu, bez skanu. Końcówka dziedziczy po rodzicu (27.11.2026).
    "ALTER TABLE seasoned_pallets ADD COLUMN IF NOT EXISTS no_label BOOLEAN NOT NULL DEFAULT false",
    # ── Projektor etykiet kebabów w PROTRIMA (27.11.2026) — szablon A4 z PDF albo
    #    Zebra z PRN/PDF; zawsze klienta, rodzaj/receptura '' = każdy. Spec:
    #    docs/superpowers/specs/2026-11-27-projektor-etykiet-design.md
    """CREATE TABLE IF NOT EXISTS label_designs (
        id               TEXT PRIMARY KEY,
        name             TEXT NOT NULL DEFAULT '',
        client_id        TEXT NOT NULL,
        product_type_id  TEXT NOT NULL DEFAULT '',
        recipe_id        TEXT NOT NULL DEFAULT '',
        print_mode       TEXT NOT NULL DEFAULT 'a4',
        active           BOOLEAN NOT NULL DEFAULT true,
        background_pdf   TEXT NOT NULL DEFAULT '',
        background_png   TEXT NOT NULL DEFAULT '',
        background_zpl   TEXT NOT NULL DEFAULT '',
        width_mm         NUMERIC(8,2) NOT NULL DEFAULT 0,
        height_mm        NUMERIC(8,2) NOT NULL DEFAULT 0,
        dpi              INTEGER NOT NULL DEFAULT 203,
        source_name      TEXT NOT NULL DEFAULT '',
        labels_per_sheet INTEGER NOT NULL DEFAULT 1,
        slot_offset      JSONB NOT NULL DEFAULT '{}',
        calibration      JSONB NOT NULL DEFAULT '{}',
        fields           JSONB NOT NULL DEFAULT '[]',
        slot2_fields     JSONB NOT NULL DEFAULT '{}',
        created_at       TIMESTAMPTZ DEFAULT now(),
        updated_at       TIMESTAMPTZ DEFAULT now(),
        updated_by       TEXT NOT NULL DEFAULT ''
    )""",
    "CREATE UNIQUE INDEX IF NOT EXISTS uq_label_designs_assignment ON label_designs(client_id, product_type_id, recipe_id) WHERE active",
    """CREATE TABLE IF NOT EXISTS label_design_revisions (
        id                TEXT PRIMARY KEY,
        design_id         TEXT NOT NULL,
        revision          INTEGER NOT NULL,
        snapshot          JSONB NOT NULL,
        background_sha256 TEXT NOT NULL DEFAULT '',
        actor             TEXT NOT NULL DEFAULT '',
        created_at        TIMESTAMPTZ DEFAULT now(),
        UNIQUE (design_id, revision)
    )""",
    """CREATE TABLE IF NOT EXISTS plan_batch_balance (
        plan_id     TEXT NOT NULL,
        batch_no    TEXT NOT NULL,
        recipe_id   TEXT NOT NULL DEFAULT '',
        kg_in       NUMERIC(10,3) NOT NULL DEFAULT 0,
        kg_goods    NUMERIC(10,3) NOT NULL DEFAULT 0,
        kg_returned NUMERIC(10,3) NOT NULL DEFAULT 0,
        kg_loss     NUMERIC(10,3) NOT NULL DEFAULT 0,
        created_at  TIMESTAMPTZ DEFAULT now(),
        PRIMARY KEY (plan_id, batch_no, recipe_id)
    )""",
    # ── Kontrahenci / VAT UE (27.11.2026) ──
    # Kraj jako pole (ISO-2), zamiast zgadywania z prefiksu VAT przy każdym
    # użyciu. Backfill tylko pustych: prefiks literowy numeru VAT, inaczej PL.
    "ALTER TABLE clients ADD COLUMN IF NOT EXISTS country TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS country TEXT NOT NULL DEFAULT ''",
    """UPDATE clients SET country = CASE
            WHEN upper(left(btrim(coalesce(nip,'')),2)) = 'EL' THEN 'GR'
            WHEN btrim(coalesce(nip,'')) ~ '^[A-Za-z]{2}' THEN upper(left(btrim(nip),2))
            ELSE 'PL' END
        WHERE country = ''""",
    """UPDATE suppliers SET country = CASE
            WHEN upper(left(btrim(coalesce(nip,'')),2)) = 'EL' THEN 'GR'
            WHEN btrim(coalesce(nip,'')) ~ '^[A-Za-z]{2}' THEN upper(left(btrim(nip),2))
            ELSE 'PL' END
        WHERE country = ''""",
    # Ostatni PEWNY wynik VIES (aktywny/nieaktywny). Błąd sprawdzenia tu nie
    # trafia — tylko do historii — żeby awaria VIES nie zmieniała stawki VAT.
    "ALTER TABLE clients ADD COLUMN IF NOT EXISTS vat_ue_status TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE clients ADD COLUMN IF NOT EXISTS vat_ue_checked_at TIMESTAMPTZ",
    "ALTER TABLE clients ADD COLUMN IF NOT EXISTS vat_ue_request_id TEXT NOT NULL DEFAULT ''",
    # Cennik klienta (22.12.2026): netto za kg na rodzaj + recepturę, osobno na walutę.
    "ALTER TABLE clients ADD COLUMN IF NOT EXISTS invoice_currency TEXT NOT NULL DEFAULT ''",
    """CREATE TABLE IF NOT EXISTS client_prices (
        client_id       TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
        product_type_id TEXT NOT NULL,
        recipe_id       TEXT NOT NULL,
        currency        TEXT NOT NULL CHECK (currency IN ('PLN','EUR')),
        price           NUMERIC(12,4) NOT NULL CHECK (price > 0),
        updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_by      TEXT NOT NULL DEFAULT '',
        PRIMARY KEY (client_id, product_type_id, recipe_id, currency)
    )""",
    """CREATE TABLE IF NOT EXISTS client_price_history (
        id              TEXT PRIMARY KEY,
        seq             BIGSERIAL,
        client_id       TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
        product_type_id TEXT NOT NULL,
        recipe_id       TEXT NOT NULL,
        currency        TEXT NOT NULL,
        old_price       NUMERIC(12,4),
        new_price       NUMERIC(12,4),
        changed_by      TEXT NOT NULL DEFAULT '',
        changed_at      TIMESTAMPTZ NOT NULL DEFAULT now()
    )""",
    "CREATE INDEX IF NOT EXISTS ix_client_price_history ON client_price_history (client_id, changed_at DESC)",
    # Własna nazwa WYROBU u odbiorcy (rodzaj + receptura) — na WZ, HDI, kartkach i w cenniku (22.12.2026).
    """CREATE TABLE IF NOT EXISTS client_product_names (
        client_id       TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
        product_type_id TEXT NOT NULL,
        recipe_id       TEXT NOT NULL,
        name            TEXT NOT NULL CHECK (name <> ''),
        updated_by      TEXT NOT NULL DEFAULT '',
        updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY (client_id, product_type_id, recipe_id)
    )""",
    # Faktury wystawiane w Subiekcie GT z papierów kursu (22.12.2026).
    """CREATE TABLE IF NOT EXISTS subiekt_polaczenie (
        id           INTEGER PRIMARY KEY CHECK (id = 1),
        token_hash   TEXT NOT NULL,
        podmiot      TEXT NOT NULL DEFAULT '',
        last_seen_at TIMESTAMPTZ,
        created_by   TEXT NOT NULL DEFAULT '',
        created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
    )""",
    """CREATE TABLE IF NOT EXISTS faktury_subiekt (
        id            TEXT PRIMARY KEY,
        loading_id    TEXT NOT NULL,
        order_id      TEXT NOT NULL,
        client_id     TEXT NOT NULL,
        client_name   TEXT NOT NULL DEFAULT '',
        currency      TEXT NOT NULL CHECK (currency IN ('PLN','EUR')),
        wdt           BOOLEAN NOT NULL,
        cel_kg        NUMERIC(12,3) NOT NULL,
        kg            NUMERIC(12,3) NOT NULL,
        lines         JSONB NOT NULL,
        net_value     NUMERIC(14,2) NOT NULL,
        status        TEXT NOT NULL CHECK (status IN ('czeka','w_toku','wystawiona','blad','do_sprawdzenia','anulowana')),
        invoice_no    TEXT NOT NULL DEFAULT '',
        invoice_net   NUMERIC(14,2),
        invoice_vat   NUMERIC(14,2),
        invoice_gross NUMERIC(14,2),
        due_date      DATE,
        pdf           BYTEA,
        error         TEXT NOT NULL DEFAULT '',
        created_by    TEXT NOT NULL DEFAULT '',
        created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
        claimed_at    TIMESTAMPTZ,
        issued_at     TIMESTAMPTZ
    )""",
    # Faktura wystawiona przed załadunkiem: `loading_id` = 'przed:<zamówienie>', aż przejmie ją kurs.
    "ALTER TABLE faktury_subiekt ADD COLUMN IF NOT EXISTS przed_zaladunkiem BOOLEAN NOT NULL DEFAULT false",
    # Płatność wybrana w oknie faktury; NULL (zlecenia sprzed 0.27.7) = termin z karty klienta.
    "ALTER TABLE faktury_subiekt ADD COLUMN IF NOT EXISTS gotowka BOOLEAN NOT NULL DEFAULT false",
    "ALTER TABLE faktury_subiekt ADD COLUMN IF NOT EXISTS termin_dni INTEGER",
    # Sztuki na fakturze per pozycja zamówienia; NULL (zlecenia sprzed 0.27.8) = równy podział.
    "ALTER TABLE faktury_subiekt ADD COLUMN IF NOT EXISTS szt JSONB",
    # Czy program przy Subiekcie umie fakturę gotówkową (starszy wystawiłby przelew).
    "ALTER TABLE subiekt_polaczenie ADD COLUMN IF NOT EXISTS gotowka BOOLEAN NOT NULL DEFAULT false",
    # Kwoty faktur wpisanych z ręcznym numerem, dociągane z Subiekta (24.12.2026): kiedy pytaliśmy i co wyszło.
    """CREATE TABLE IF NOT EXISTS rozl_subiekt_kwoty (
        dokument_id TEXT PRIMARY KEY REFERENCES rozl_dokumenty(id) ON DELETE CASCADE,
        pytano_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
        odpowiedz   BOOLEAN NOT NULL DEFAULT false,
        powod       TEXT NOT NULL DEFAULT ''
    )""",
    # Wydruk WZ: zbiorczo / wszystkie pozycje + nazwy wpisane przez biuro (24.12.2026).
    "ALTER TABLE wz_documents ADD COLUMN IF NOT EXISTS wydruk JSONB",
    # Roboczy stan klientów na 1.01.2027 — do „Zacznij” nie wchodzi do żadnego salda.
    """CREATE TABLE IF NOT EXISTS rozl_nowy_rok (
        client_id TEXT PRIMARY KEY REFERENCES clients(id) ON DELETE CASCADE,
        dane      JSONB NOT NULL,
        zapisano  TIMESTAMPTZ NOT NULL DEFAULT now(),
        zapisal   TEXT NOT NULL DEFAULT ''
    )""",
    # Inne towary (jogurt, tortilla) — poza HACCP, partiami i produkcją (24.12.2026).
    """CREATE TABLE IF NOT EXISTS towary (
        id           TEXT PRIMARY KEY,
        nazwa        TEXT NOT NULL,
        jednostka    TEXT NOT NULL CHECK (jednostka IN ('szt','kg','opak.')),
        kg_szt       NUMERIC(10,3),
        cena_pln     NUMERIC(12,4),
        cena_eur     NUMERIC(12,4),
        symbol       TEXT NOT NULL,
        nazwa_faktury TEXT NOT NULL,
        aktywny      BOOLEAN NOT NULL DEFAULT true,
        created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
    )""",
    "CREATE UNIQUE INDEX IF NOT EXISTS uq_towary_nazwa ON towary (lower(nazwa))",
    "CREATE UNIQUE INDEX IF NOT EXISTS uq_towary_symbol ON towary (lower(symbol))",
    """CREATE TABLE IF NOT EXISTS towary_ceny (
        client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
        towar_id  TEXT NOT NULL REFERENCES towary(id) ON DELETE CASCADE,
        waluta    TEXT NOT NULL,
        cena      NUMERIC(12,4) NOT NULL,
        zapisal   TEXT NOT NULL DEFAULT '',
        zapisano  TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY (client_id, towar_id, waluta)
    )""",
    # `loading_id` = auto, którym towar pojechał; NULL = jeszcze nie wyjechał.
    """CREATE TABLE IF NOT EXISTS zamowienie_towary (
        id         TEXT PRIMARY KEY,
        order_id   TEXT NOT NULL REFERENCES client_orders(id) ON DELETE CASCADE,
        towar_id   TEXT NOT NULL REFERENCES towary(id),
        position   INTEGER NOT NULL DEFAULT 0,
        ilosc      NUMERIC(12,3) NOT NULL CHECK (ilosc > 0),
        strona     TEXT NOT NULL DEFAULT 'auto' CHECK (strona IN ('auto','fv','wz')),
        loading_id TEXT
    )""",
    "CREATE INDEX IF NOT EXISTS ix_zamowienie_towary_order ON zamowienie_towary (order_id)",
    """CREATE TABLE IF NOT EXISTS towary_ruchy (
        id         TEXT PRIMARY KEY,
        towar_id   TEXT NOT NULL REFERENCES towary(id),
        rodzaj     TEXT NOT NULL CHECK (rodzaj IN ('przyjecie','wydanie','korekta')),
        ilosc      NUMERIC(12,3) NOT NULL,
        data       DATE NOT NULL DEFAULT CURRENT_DATE,
        dostawca   TEXT NOT NULL DEFAULT '',
        dokument   TEXT NOT NULL DEFAULT '',
        uwagi      TEXT NOT NULL DEFAULT '',
        pozycja_id TEXT UNIQUE,
        kto        TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )""",
    "CREATE INDEX IF NOT EXISTS ix_towary_ruchy_towar ON towary_ruchy (towar_id)",
    # Cena zakupu (zł netto) do pilnowania marży i stawka VAT do założenia towaru w Subiekcie (24.12.2026).
    "ALTER TABLE towary ADD COLUMN IF NOT EXISTS cena_zakupu NUMERIC(12,4)",
    "ALTER TABLE towary ADD COLUMN IF NOT EXISTS vat SMALLINT",
    "ALTER TABLE towary_ruchy ADD COLUMN IF NOT EXISTS cena_zakupu NUMERIC(12,4)",
    # Wyjazd pojedynczych sztuk (31.12.2026). Zapowiedź żyje tutaj; zamówienie i kurs powstają przy załadowaniu.
    # `wlasciciel` = pula odbiorcy (grupa albo klient), której towar tylko przechowujemy; NULL = nasz.
    "ALTER TABLE towary ADD COLUMN IF NOT EXISTS wlasciciel TEXT",
    "ALTER TABLE client_orders ADD COLUMN IF NOT EXISTS rodzaj TEXT NOT NULL DEFAULT 'zwykle'",
    """CREATE TABLE IF NOT EXISTS wyjazdy_sztuk (
        id            TEXT PRIMARY KEY,
        client_id     TEXT NOT NULL REFERENCES clients(id),
        data          DATE NOT NULL,
        plate         TEXT NOT NULL DEFAULT '',
        uwagi         TEXT NOT NULL DEFAULT '',
        faktura       TEXT NOT NULL DEFAULT 'pozniej' CHECK (faktura IN ('pozniej','od_razu')),
        status        TEXT NOT NULL DEFAULT 'szkic' CHECK (status IN ('szkic','wyslany','zaladowany','anulowany')),
        cudze         BOOLEAN NOT NULL DEFAULT false,
        utworzyl      TEXT NOT NULL DEFAULT '',
        created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
        wyslany_at    TIMESTAMPTZ,
        zaladowany_at TIMESTAMPTZ,
        zaladowal     TEXT NOT NULL DEFAULT '',
        order_id      TEXT REFERENCES client_orders(id) ON DELETE SET NULL,
        loading_id    TEXT
    )""",
    # Miejsce rozładunku na HDI wybrane dla tego wyjazdu; puste = z kartoteki firmy.
    "ALTER TABLE wyjazdy_sztuk ADD COLUMN IF NOT EXISTS rozladunek TEXT NOT NULL DEFAULT ''",
    "CREATE INDEX IF NOT EXISTS ix_wyjazdy_sztuk_status ON wyjazdy_sztuk (status, data)",
    """CREATE TABLE IF NOT EXISTS wyjazdy_sztuk_pozycje (
        id                TEXT PRIMARY KEY,
        wyjazd_id         TEXT NOT NULL REFERENCES wyjazdy_sztuk(id) ON DELETE CASCADE,
        position          INTEGER NOT NULL DEFAULT 0,
        product_type_id   TEXT NOT NULL,
        recipe_id         TEXT NOT NULL,
        kg_per_unit       NUMERIC(10,3) NOT NULL CHECK (kg_per_unit > 0),
        qty               INTEGER NOT NULL CHECK (qty >= 0),
        bez_partii        INTEGER NOT NULL DEFAULT 0 CHECK (bez_partii >= 0)
    )""",
    "CREATE INDEX IF NOT EXISTS ix_wyjazdy_sztuk_pozycje ON wyjazdy_sztuk_pozycje (wyjazd_id)",
    """CREATE TABLE IF NOT EXISTS wyjazdy_sztuk_partie (
        id         TEXT PRIMARY KEY,
        pozycja_id TEXT NOT NULL REFERENCES wyjazdy_sztuk_pozycje(id) ON DELETE CASCADE,
        goods_id   TEXT NOT NULL,
        pallet_id  TEXT,
        unit_id    TEXT,
        qty        INTEGER NOT NULL CHECK (qty > 0)
    )""",
    "CREATE INDEX IF NOT EXISTS ix_wyjazdy_sztuk_partie ON wyjazdy_sztuk_partie (pozycja_id)",
    """CREATE TABLE IF NOT EXISTS wyjazdy_sztuk_towary (
        id        TEXT PRIMARY KEY,
        wyjazd_id TEXT NOT NULL REFERENCES wyjazdy_sztuk(id) ON DELETE CASCADE,
        position  INTEGER NOT NULL DEFAULT 0,
        towar_id  TEXT NOT NULL REFERENCES towary(id),
        ilosc     NUMERIC(12,3) NOT NULL CHECK (ilosc >= 0),
        jest      BOOLEAN NOT NULL DEFAULT false
    )""",
    "CREATE INDEX IF NOT EXISTS ix_wyjazdy_sztuk_towary ON wyjazdy_sztuk_towary (wyjazd_id)",
    # Zmiana ilości po wysłaniu: magazyn widzi zmiany biura (i dzwoni od nowa), biuro — zmiany magazynu.
    """CREATE TABLE IF NOT EXISTS wyjazdy_sztuk_zmiany (
        id        BIGSERIAL PRIMARY KEY,
        wyjazd_id TEXT NOT NULL REFERENCES wyjazdy_sztuk(id) ON DELETE CASCADE,
        skad      TEXT NOT NULL CHECK (skad IN ('biuro','magazyn')),
        kto       TEXT NOT NULL DEFAULT '',
        opis      TEXT NOT NULL,
        kiedy     TIMESTAMPTZ NOT NULL DEFAULT now()
    )""",
    "CREATE INDEX IF NOT EXISTS ix_wyjazdy_sztuk_zmiany ON wyjazdy_sztuk_zmiany (wyjazd_id)",
    # Kartoteka towarów: nazwa kebabu na fakturze i symbol w Subiekcie wpisane przez biuro (2.01.2027). recipe_id '' = cały rodzaj.
    """CREATE TABLE IF NOT EXISTS nazwy_faktury_rodzajow (
        product_type_id TEXT NOT NULL REFERENCES product_types(id) ON DELETE CASCADE,
        recipe_id       TEXT NOT NULL DEFAULT '',
        nazwa           TEXT NOT NULL CHECK (nazwa <> ''),
        symbol          TEXT NOT NULL CHECK (symbol <> ''),
        zapisal         TEXT NOT NULL DEFAULT '',
        zapisano        TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY (product_type_id, recipe_id)
    )""",
    # „Powiadom magazyn”: auto podjechało. Zamówienia i kolejność są w `vehicle_loading_orders`.
    """CREATE TABLE IF NOT EXISTS wezwania_zaladunku (
        vehicle_id  TEXT PRIMARY KEY REFERENCES vehicles(id) ON DELETE CASCADE,
        id          TEXT NOT NULL,
        uwagi       TEXT NOT NULL DEFAULT '',
        wezwal      TEXT NOT NULL DEFAULT '',
        wezwano_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
        odebral     TEXT NOT NULL DEFAULT '',
        odebrano_at TIMESTAMPTZ
    )""",
    # Faktura z kilku dostaw (31.12.2026): które sztuki z którego wydania są na której fakturze.
    # `loading_id` faktury = 'zbiorcza:<faktura>', a dostawy są tutaj. `ilosc` to sztuki, przy innym towarze jego jednostka.
    """CREATE TABLE IF NOT EXISTS faktury_dostawy (
        faktura_id      TEXT NOT NULL REFERENCES faktury_subiekt(id) ON DELETE CASCADE,
        order_id        TEXT NOT NULL,
        loading_id      TEXT NOT NULL,
        product_type_id TEXT NOT NULL,
        recipe_id       TEXT NOT NULL,
        kg_per_unit     NUMERIC(10,3) NOT NULL DEFAULT 0,
        ilosc           NUMERIC(12,3) NOT NULL CHECK (ilosc > 0),
        PRIMARY KEY (faktura_id, order_id, loading_id, product_type_id, recipe_id, kg_per_unit)
    )""",
    "CREATE INDEX IF NOT EXISTS ix_faktury_dostawy ON faktury_dostawy (order_id, loading_id)",
    "ALTER TABLE faktury_subiekt ADD COLUMN IF NOT EXISTS uwagi TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE faktury_subiekt ADD COLUMN IF NOT EXISTS data_dostawy DATE",
    "ALTER TABLE subiekt_polaczenie ADD COLUMN IF NOT EXISTS uwagi BOOLEAN NOT NULL DEFAULT false",
    # Symbole, których Subiekt nie zna — z nich okno pyta „Założyć?”.
    "ALTER TABLE faktury_subiekt ADD COLUMN IF NOT EXISTS brak_towarow JSONB",
    # Starszy program przy Subiekcie zna tylko kilogramy.
    "ALTER TABLE subiekt_polaczenie ADD COLUMN IF NOT EXISTS towary BOOLEAN NOT NULL DEFAULT false",
    # Biuro nacisnęło „Pobierz z Subiekta”: program raz otworzy Subiekta, gdy jest zamknięty.
    "ALTER TABLE subiekt_polaczenie ADD COLUMN IF NOT EXISTS kwoty_prosba_at TIMESTAMPTZ",
    # Zmiana podziału po wystawieniu (28.12.2026): starą fakturę biuro koryguje do zera, nowa zajmuje jej miejsce.
    """DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='faktury_subiekt_status_check'
                        AND pg_get_constraintdef(oid) LIKE '%%korygowana%%') THEN
            ALTER TABLE faktury_subiekt DROP CONSTRAINT IF EXISTS faktury_subiekt_status_check;
            ALTER TABLE faktury_subiekt ADD CONSTRAINT faktury_subiekt_status_check
                CHECK (status IN ('czeka','w_toku','wystawiona','blad','do_sprawdzenia','anulowana','korygowana'));
        END IF; END $$""",
    # „Pobierz PDF ponownie” (29.12.2026): prośba biura i czy program przy Subiekcie już ją dostał.
    "ALTER TABLE faktury_subiekt ADD COLUMN IF NOT EXISTS pdf_prosba_at TIMESTAMPTZ",
    "ALTER TABLE faktury_subiekt ADD COLUMN IF NOT EXISTS pdf_wydano BOOLEAN NOT NULL DEFAULT false",
    "ALTER TABLE subiekt_polaczenie ADD COLUMN IF NOT EXISTS pdfy BOOLEAN NOT NULL DEFAULT false",
    # Ślad zmiany: numery papierów zostają te same, więc poprzednia treść musi być do odtworzenia.
    """CREATE TABLE IF NOT EXISTS zmiany_podzialu (
        id         TEXT PRIMARY KEY,
        loading_id TEXT NOT NULL,
        order_id   TEXT NOT NULL,
        przed      JSONB NOT NULL,
        kto        TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )""",
    # Druga linia obrony przed podwójną fakturą — pilnuje jej sama baza.
    # Jedna wysyłka na kilku fakturach (2.01.2027): numer części i cały plan [{"kg", "szt"}]; 0 = jedna faktura.
    "ALTER TABLE faktury_subiekt ADD COLUMN IF NOT EXISTS czesc SMALLINT NOT NULL DEFAULT 0",
    "ALTER TABLE faktury_subiekt ADD COLUMN IF NOT EXISTS podzial JSONB",
    "CREATE UNIQUE INDEX IF NOT EXISTS uq_faktury_subiekt_czesc ON faktury_subiekt (loading_id, order_id, czesc) "
    "WHERE status IN ('czeka','w_toku','wystawiona','do_sprawdzenia')",
    "DROP INDEX IF EXISTS uq_faktury_subiekt_wysylka",
    # Historia sprawdzeń = dowód dla urzędu przy WDT 0 %: numer potwierdzenia
    # VIES i do jakiej wysyłki (kurs / zamówienie / WZ) sprawdzenie należy.
    """CREATE TABLE IF NOT EXISTS vat_ue_checks (
        id           TEXT PRIMARY KEY,
        client_id    TEXT REFERENCES clients(id) ON DELETE SET NULL,
        vat_number   TEXT NOT NULL DEFAULT '',
        status       TEXT NOT NULL,
        request_id   TEXT NOT NULL DEFAULT '',
        vies_name    TEXT NOT NULL DEFAULT '',
        vies_address TEXT NOT NULL DEFAULT '',
        error        TEXT NOT NULL DEFAULT '',
        context      TEXT NOT NULL DEFAULT 'reczne',
        loading_id   TEXT,
        order_id     TEXT,
        wz_id        TEXT,
        operator     TEXT NOT NULL DEFAULT '',
        checked_at   TIMESTAMPTZ NOT NULL DEFAULT now()
    )""",
    "CREATE INDEX IF NOT EXISTS idx_vat_ue_checks_klient ON vat_ue_checks(client_id, checked_at DESC)",
    "CREATE INDEX IF NOT EXISTS idx_vat_ue_checks_kurs ON vat_ue_checks(loading_id)",
    # Palety zwrotne (spec 2026-12-19): rodzaj palety zapamiętany przy ważeniu —
    # zmiana ustawień później nie przepisuje historii salda.
    "ALTER TABLE cold_storage_weighings ADD COLUMN IF NOT EXISTS pallet_returnable BOOLEAN NOT NULL DEFAULT false",
    "ALTER TABLE cold_storage_weighings ADD COLUMN IF NOT EXISTS pallet_asset_type TEXT NOT NULL DEFAULT ''",
    # Wstecz: ważne ważenia na EURO liczą się od razu (palety już w mroźni).
    # JEDNORAZOWO (znacznik w app_settings): gdyby biuro później odznaczyło EURO, kolejny
    # start serwera nie może z powrotem przestawiać nowych ważeń na zwrotne.
    "UPDATE cold_storage_weighings SET pallet_returnable=true, pallet_asset_type='pallet_euro' "
    "WHERE pallet_type_id='euro' AND invalid_at IS NULL AND NOT pallet_returnable AND pallet_asset_type='' "
    "AND NOT EXISTS (SELECT 1 FROM app_settings WHERE key='migracja_palety_zwrotne_wstecz')",
    # Prod 19.12: biuro dodało już „PLASTIKOWA ZWROTNA” — właściciel: plastikowa zwrotna jest zwrotna.
    "UPDATE cold_storage_weighings SET pallet_returnable=true, pallet_asset_type='pallet_plastic' "
    "WHERE pallet_type_id='plastikowa-zwrotna' AND invalid_at IS NULL AND NOT pallet_returnable AND pallet_asset_type='' "
    "AND NOT EXISTS (SELECT 1 FROM app_settings WHERE key='migracja_palety_zwrotne_wstecz')",
    "INSERT INTO app_settings (key, value) VALUES ('migracja_palety_zwrotne_wstecz', '\"2026-12-19\"'::jsonb) "
    "ON CONFLICT (key) DO NOTHING",
    # Ustawienia zapisane przed zmianą: EURO zwrotna — tylko gdy pola jeszcze nie ma
    # (świadome odznaczenie przez biuro zostaje).
    """UPDATE app_settings SET value = jsonb_set(value, '{pallets}', (
         SELECT jsonb_agg(CASE WHEN p->>'id'='euro' AND NOT (p ? 'returnable')
                               THEN p || '{"returnable": true, "assetType": "pallet_euro"}'::jsonb
                               WHEN p->>'id'='plastikowa-zwrotna' AND NOT (p ? 'returnable')
                               THEN p || '{"returnable": true, "assetType": "pallet_plastic"}'::jsonb ELSE p END)
         FROM jsonb_array_elements(value->'pallets') p)), updated_at = now()
       WHERE key='magazyn_pallet_tares' AND jsonb_typeof(value->'pallets')='array'
         AND EXISTS (SELECT 1 FROM jsonb_array_elements(value->'pallets') p
                     WHERE p->>'id' IN ('euro', 'plastikowa-zwrotna') AND NOT (p ? 'returnable'))""",
    # Druk palet z kursu: jeden na klienta na kurs (source_key = kurs:partner).
    "ALTER TABLE container_docs ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE container_docs ADD COLUMN IF NOT EXISTS source_key TEXT",
    "CREATE UNIQUE INDEX IF NOT EXISTS uq_container_docs_palety_kursu ON container_docs(source_key) "
    "WHERE kind='palety_kursu' AND status<>'anulowany'",
    # Planowanie produkcji (19.12.2026): kalendarz działów, grupa kolejności,
    # PILNE i przeniesienie reszty. Szkic masowania = mixing_orders.status='draft'.
    # Przyprawione schodzi przy skanie sztuki (20.12.2026).
    "ALTER TABLE production_plan_lines ADD COLUMN IF NOT EXISTS seasoned_taken JSONB NOT NULL DEFAULT '{}'::jsonb",
    "ALTER TABLE finished_units ADD COLUMN IF NOT EXISTS seasoned_alloc JSONB",
    "ALTER TABLE finished_units ADD COLUMN IF NOT EXISTS seasoned_brak_kg NUMERIC(10,3) NOT NULL DEFAULT 0",
    # Zamknięcie dnia (20.12.2026): reszta przyprawionego per partia + zamknięte dni.
    "ALTER TABLE finished_units ADD COLUMN IF NOT EXISTS seasoned_brak_rozliczony_at TIMESTAMPTZ",
    """CREATE TABLE IF NOT EXISTS zamkniecie_dnia_wpisy (
        id TEXT PRIMARY KEY,
        dzien DATE NOT NULL,
        seasoned_id TEXT NOT NULL,
        batch_no TEXT NOT NULL DEFAULT '',
        recipe_name TEXT NOT NULL DEFAULT '',
        kg_przed NUMERIC(10,3) NOT NULL,
        kg_wpisane NUMERIC(10,3) NOT NULL,
        ubytek_kg NUMERIC(10,3) NOT NULL,
        zuzycie_kg NUMERIC(10,3) NOT NULL DEFAULT 0,
        skonczona BOOLEAN NOT NULL DEFAULT false,
        status_przed TEXT,
        kto TEXT NOT NULL DEFAULT '',
        kiedy TIMESTAMPTZ NOT NULL DEFAULT now(),
        anulowany_at TIMESTAMPTZ
    )""",
    "CREATE INDEX IF NOT EXISTS ix_zamkniecie_dnia_wpisy ON zamkniecie_dnia_wpisy(dzien, seasoned_id)",
    """CREATE TABLE IF NOT EXISTS zamkniecie_dnia (
        dzien DATE PRIMARY KEY,
        kto TEXT NOT NULL DEFAULT '',
        kiedy TIMESTAMPTZ NOT NULL DEFAULT now(),
        otwarte INT NOT NULL DEFAULT 0
    )""",
    # Inwentaryzacja (20.12.2026): spis z natury → stany otwarcia 2027.
    """CREATE TABLE IF NOT EXISTS inwentaryzacje (
        id TEXT PRIMARY KEY,
        numer TEXT NOT NULL UNIQUE,
        data_spisu DATE NOT NULL,
        liczacy TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'szkic' CHECK (status IN ('szkic','zatwierdzony')),
        utworzono TIMESTAMPTZ NOT NULL DEFAULT now(),
        zatwierdzono TIMESTAMPTZ,
        zatwierdzil TEXT)""",
    """CREATE TABLE IF NOT EXISTS inwentaryzacja_wiersze (
        id TEXT PRIMARY KEY,
        spis_id TEXT NOT NULL REFERENCES inwentaryzacje(id) ON DELETE CASCADE,
        sekcja TEXT NOT NULL,
        lp INTEGER NOT NULL,
        ref_typ TEXT NOT NULL,
        ref_id TEXT,
        nazwa TEXT NOT NULL DEFAULT '',
        partia TEXT NOT NULL DEFAULT '',
        data DATE,
        jednostka TEXT NOT NULL DEFAULT 'kg',
        stan_systemu NUMERIC(12,3) NOT NULL DEFAULT 0,
        policzono NUMERIC(12,3),
        dopisany BOOLEAN NOT NULL DEFAULT false,
        ref JSONB NOT NULL DEFAULT '{}'::jsonb,
        uwagi TEXT,
        UNIQUE (spis_id, sekcja, lp))""",
    "CREATE INDEX IF NOT EXISTS ix_inw_wiersze_spis ON inwentaryzacja_wiersze(spis_id, sekcja, lp)",
    """CREATE TABLE IF NOT EXISTS kalendarz_dzialow (
        dzien DATE NOT NULL,
        dzial TEXT NOT NULL CHECK (dzial IN ('masownia','produkcja','magazyn','wyjazdy','_limit')),
        pracuje BOOLEAN,
        produkcja_kg NUMERIC(10,1),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY (dzien, dzial))""",
    "ALTER TABLE recipes ADD COLUMN IF NOT EXISTS grupa_kolejnosci INTEGER",
    """UPDATE recipes SET grupa_kolejnosci = CASE
         WHEN upper(btrim(name)) LIKE 'BEYAZ%%' THEN 1
         WHEN upper(btrim(name)) LIKE 'KIRMIZI%%' OR upper(btrim(name)) LIKE 'RED%%' THEN 2
         ELSE 3 END
       WHERE grupa_kolejnosci IS NULL""",
    "ALTER TABLE production_plan_lines ADD COLUMN IF NOT EXISTS priorytet BOOLEAN NOT NULL DEFAULT false",
    "ALTER TABLE production_plan_lines ADD COLUMN IF NOT EXISTS przeniesiono_z DATE",
]


def run_migrations() -> None:
    """Execute all idempotent DDL statements, then seed data.

    Całość pod globalnym advisory lockiem: każdy worker gunicorna odpala
    migracje przy starcie RÓWNOLEGLE — pary zależne od kolejności (DROP+ADD
    constraintu) ścigały się między workerami i sypały fałszywym
    ``statement_failed`` przy każdym boocie, a backfille INSERT-ujące dane
    (np. _reconcile_deboning_ledger) mogłyby wstawić korektę dwa razy.
    Lock trzyma osobne połączenie z puli (min 2) — statementy w środku
    biorą własne, więc nic się nie klinuje; kolejny worker wchodzi po
    zwolnieniu i zastaje wszystko zrobione (idempotencja)."""
    logger.info("migrations.start", extra={"count": len(_DDL)})
    with transaction() as guard:
        cx_execute(guard, "SELECT pg_advisory_xact_lock(202607220000)")
        _run_migrations_locked()


def _run_migrations_locked() -> None:
    for sql in _DDL:
        try:
            execute(sql)
        except Exception as exc:
            logger.warning(
                "migrations.statement_failed",
                extra={"sql": sql[:120], "error": str(exc)},
            )

    # Label history is installed as a single transaction: never leave only half
    # of the capture/snapshot infrastructure active after a DDL failure.
    from app.label_history_schema import DDL as label_history_ddl
    with transaction() as conn:
        for statement in label_history_ddl:
            cx_execute(conn, statement)

    # Locations and release triggers must be installed together.
    with transaction() as conn:
        for statement in MROZNIA_DDL:
            cx_execute(conn, statement)

    # The new required colour and its insert trigger must become visible together.
    with transaction() as conn:
        for statement in VEHICLE_LOADING_COLORS_SQL:
            cx_execute(conn, statement)

    # Na żywo: pg_notify po zmianach rozbioru i załadunku (spec 2026-11-29).
    with transaction() as conn:
        for statement in LIVE_SQL:
            cx_execute(conn, statement)

    _seed_water()
    _seed_raw_material_types()
    _seed_mixed_seq()
    _seed_vehicles()
    _backfill_lineage()
    _backfill_ingredient_receipts()
    _migrate_plan_reservations_to_kg_reserved()
    _add_finished_units_goods_fk()
    _backfill_unit_goods_links()
    _backfill_byproduct_lots()
    _backfill_stock_carton_lines()
    _backfill_recipe_ingredients_seq()
    _backfill_byproduct_containers()
    _backfill_plan_line_position()
    _backfill_order_line_positions()
    _ustaw_prog_kontroli_haccp()
    _przeloz_pozycje_wg_tulei_raz()
    _przeloz_pozycje_wg_rodzaju_raz()
    _domknij_zalegle_zamowienia_raz()
    _backfill_mixing_session_lots()
    _backfill_receptions()
    _backfill_stock_codes()
    _backfill_product_catalog()
    _strip_year_from_reception_no()
    _reconcile_deboning_ledger()
    _zapewnij_unikat_wz_seria()
    _rozl_klucze_bez_kaskady()
    _rozl_poszerz_checki()
    _backfill_vehicle_loading_orders()
    _backfill_seasoned_pallets()
    _backfill_pallet_mixed_at()
    _mark_pallets_without_label()
    _nazwy_klientow_wielkimi()
    _sekwencja_krotkich_kodow()
    logger.info("migrations.done")


_ROZL_TABELE_Z_KLIENTEM = ("rozl_wplaty", "rozl_otwarcia", "rozl_dziennik")

# Docelowe CHECK-i `rozl_dokumenty`: nazwa → (słowo, którego brak oznacza starą
# definicję, nowa definicja).
_ROZL_CHECKI = {
    "rozl_dokumenty_zrodlo_check": (
        "'otwarcie'",
        "CHECK (zrodlo IN ('mes_wz','reczna','subiekt','kurs','otwarcie'))"),
    "rozl_dokumenty_stan_zrodla_check": (
        "'czeka_na_kwote'",
        "CHECK (stan_zrodla IN ('aktywny','czeka_na_ceny','anulowany','czeka_na_kwote'))"),
    "rozl_dokumenty_kwota_check": (
        "kwota IS NOT NULL",
        "CHECK (kwota IS NOT NULL OR (zrodlo = 'kurs' AND ksiega = 'fv'))"),
}


def _rozl_poszerz_checki() -> None:
    """CHECK-i `rozl_dokumenty` dla FV z kursu bez kwoty i zaległych dokumentów
    sprzed startu (12.11.2026).

    `CREATE TABLE IF NOT EXISTS` nie poprawi istniejącej definicji, więc
    czytamy `pg_constraint`: CHECK, którego definicja nie zna nowej wartości
    (albo którego nie ma), podmieniamy — DROP + ADD w jednej transakcji, żeby
    tabela nie została bez ograniczenia. Gdy wszystko aktualne — czysty no-op.
    """
    try:
        obecne = {r["conname"]: r["def"] for r in query_all(
            "SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint "
            "WHERE conrelid = to_regclass('rozl_dokumenty') AND contype = 'c'")}
        do_zmiany = [n for n, (znak, _) in _ROZL_CHECKI.items()
                     if znak not in (obecne.get(n) or "")]
        if not do_zmiany:
            return
        with transaction() as conn:
            for nazwa in do_zmiany:
                cx_execute(conn, f'ALTER TABLE rozl_dokumenty DROP CONSTRAINT IF EXISTS "{nazwa}"')
                cx_execute(conn, f'ALTER TABLE rozl_dokumenty ADD CONSTRAINT "{nazwa}" '
                                 f"{_ROZL_CHECKI[nazwa][1]}")
        logger.info("migrations.rozl_checki", extra={"zmienione": do_zmiany})
    except Exception as exc:
        logger.error("migrations.rozl_checki.failed", extra={"error": str(exc)})


def _rozl_klucze_bez_kaskady() -> None:
    """Klucze obce rozl_wplaty / rozl_otwarcia / rozl_dziennik → clients
    z ON DELETE RESTRICT zamiast CASCADE.

    Tabele powstały najpierw z kaskadą — `CREATE TABLE IF NOT EXISTS` nie
    poprawi istniejącej definicji, więc sprawdzamy `pg_constraint`: klucz
    z inną akcją niż RESTRICT ('r') podmieniamy (DROP + ADD w jednej
    transakcji, żeby tabela nie została bez klucza). Gdy wszystko jest już
    RESTRICT — czysty no-op (migracje idą przy każdym starcie workera).
    """
    for tabela in _ROZL_TABELE_Z_KLIENTEM:
        try:
            klucze = query_all(
                "SELECT conname, confdeltype FROM pg_constraint "
                "WHERE conrelid = to_regclass(%s) AND contype = 'f' "
                "  AND confrelid = 'clients'::regclass", (tabela,))
            do_zmiany = [k["conname"] for k in klucze if k["confdeltype"] != "r"]
            if not do_zmiany:
                continue
            with transaction() as conn:
                for nazwa in do_zmiany:
                    cx_execute(conn, f'ALTER TABLE {tabela} DROP CONSTRAINT "{nazwa}"')
                cx_execute(
                    conn,
                    f'ALTER TABLE {tabela} ADD CONSTRAINT "{do_zmiany[0]}" '
                    "FOREIGN KEY (client_id) REFERENCES clients(id) ON DELETE RESTRICT")
            logger.info("migrations.rozl_fk_restrict", extra={"tabela": tabela})
        except Exception as exc:
            logger.warning("migrations.rozl_fk_restrict.failed",
                           extra={"tabela": tabela, "error": str(exc)})


def _zapewnij_unikat_wz_seria() -> None:
    """Unikat `ux_wz_ym_seq` musi liczyć się PO SERII (WZ/WM), nie tylko po
    (year_month, seq) — inaczej WM/1 i WZ/1 w tym samym miesiącu kolidują.

    `CREATE UNIQUE INDEX IF NOT EXISTS` sprawdza istnienie TYLKO po nazwie —
    na bazie, która ma już starą definicję (bez `doc_series`), nie podmieni
    kolumn. Podmiana wymaga DROP+CREATE, a to nie może wykonywać się na
    każdym starcie: `run_migrations()` odpala się przy KAŻDYM boocie KAŻDEGO
    workera, nie raz przy wdrożeniu. Stąd dwa zabezpieczenia:

    1. Sprawdzenie definicji w `pg_indexes` PRZED dropem — gdy indeks już ma
       `doc_series`, funkcja jest czystym no-opem (nic nie dropuje, nic nie
       tworzy). Bez tego DROP+CREATE powtarzałoby się (i otwierało okno
       poniżej) w nieskończoność, przy każdym restarcie serwisu.
    2. DROP i CREATE w JEDNEJ transakcji — osobne `execute()` commitowałyby
       się niezależnie i między nimi tabela `wz_documents` (z prawdziwymi
       dokumentami) stałaby bez ŻADNEJ ochrony unikalności; crash procesu
       akurat w tym oknie (OOM, restart kontenera) zostawiłby ją tak trwale,
       do następnego udanego przebiegu migracji.
    """
    try:
        row = query_one(
            "SELECT indexdef FROM pg_indexes "
            "WHERE tablename='wz_documents' AND indexname='ux_wz_ym_seq'")
        if row and "doc_series" in (row.get("indexdef") or ""):
            return  # już poprawna definicja — nic do zrobienia
        with transaction() as conn:
            cx_execute(conn, "DROP INDEX IF EXISTS ux_wz_ym_seq")
            cx_execute(
                conn,
                "CREATE UNIQUE INDEX IF NOT EXISTS ux_wz_ym_seq "
                "ON wz_documents(year_month, seq, COALESCE(doc_series,'WZ'))")
        logger.info("migrations.ux_wz_ym_seq.rebuilt")
    except Exception as exc:
        logger.warning(
            "migrations.ux_wz_ym_seq.failed", extra={"error": str(exc)})


def _strip_year_from_reception_no() -> None:
    """Ucina rok z numerów przyjęcia sprzed 2026-08-12: ``12/08/2026`` → ``12/08``.

    Zakład zapisuje numer przyjęcia jako numer-w-miesiącu i miesiąc — widać to
    na karcie 1.1.1 („1/08" w kolumnie „Numer przyjęcia") i na 2.5.1
    („01/06 BERG"). MES dopisywał rok i rozjeżdżał się z papierem, więc
    dokument w systemie miał inny numer niż ten sam dokument w segregatorze.

    Sam numer porządkowy się NIE zmienia — 12/08/2026 i 12/08 to ta sama
    dwunasta dostawa sierpnia. Rok nie ginie: trzyma go `reception_period`.
    """
    try:
        ile = int(query_one(
            "SELECT count(*) AS n FROM receptions WHERE reception_no ~ '/[0-9]{4}$'")["n"])
        if ile:
            execute(
                "UPDATE receptions SET reception_no = regexp_replace(reception_no, '/[0-9]{4}$', '') "
                "WHERE reception_no ~ '/[0-9]{4}$'")
            logger.info("migrations.strip_year_from_reception_no.done", extra={"count": ile})
    except Exception as exc:
        logger.warning("migrations.strip_year_from_reception_no.failed", extra={"error": str(exc)})


def _backfill_pallet_mixed_at() -> None:
    """Czas masowania i teoria palet sprzed plan B. Idempotentne: tylko
    palety bez `mixed_at`. Paleta z masownicy — z wsadu; końcówka — po
    rodzicu; reszta (stan z wdrożenia) — chwila założenia wpisu."""
    from app.services.seasoned_pallets_service import kg_teoria
    try:
        with transaction() as conn:
            rows = cx_query_all(
                conn,
                "SELECT sp.id, mc.finished_at, mc.kg_meat, mc.water_l, mc.spices "
                "FROM seasoned_pallets sp JOIN mixing_charges mc ON mc.id = sp.charge_id "
                "WHERE sp.mixed_at IS NULL",
            )
            for r in rows:
                cx_execute(
                    conn,
                    "UPDATE seasoned_pallets SET mixed_at=COALESCE(%s, created_at), "
                    "kg_theory=COALESCE(kg_theory, %s) WHERE id=%s",
                    (r.get("finished_at"), kg_teoria(r), r["id"]),
                )
            for _ in range(10):
                n = cx_query_all(
                    conn,
                    "UPDATE seasoned_pallets c SET mixed_at = par.mixed_at FROM seasoned_pallets par "
                    "WHERE c.parent_id = par.id AND c.mixed_at IS NULL AND par.mixed_at IS NOT NULL "
                    "RETURNING c.id",
                )
                if not n:
                    break
            cx_execute(conn, "UPDATE seasoned_pallets SET mixed_at = created_at WHERE mixed_at IS NULL")
        if rows:
            logger.info("migrations.pallet_mixed_at_backfill", extra={"pallets": len(rows)})
    except Exception as exc:  # pragma: no cover - log only
        logger.warning("migrations.pallet_mixed_at_backfill_failed", extra={"error": str(exc)})


def _mark_pallets_without_label() -> None:
    """JEDNORAZOWO: palety z backfillu (stan chłodni w dniu wdrożenia) nie mają
    etykiety z QR — ich etykiety z masowni drukowano przed kodem QR. Backfill
    wstawił je w jednej transakcji, więc mają wspólny, najwcześniejszy
    `created_at`. Końcówki tych palet dziedziczą znacznik."""
    try:
        with transaction() as conn:
            done = cx_execute_returning(
                conn,
                "INSERT INTO sequences (key, value) VALUES ('seasoned_pallets_no_label', 1) "
                "ON CONFLICT (key) DO NOTHING RETURNING value",
            )
            if not done:
                return
            cx_execute(
                conn,
                "UPDATE seasoned_pallets SET no_label=true WHERE NOT is_remainder AND created_at = "
                "(SELECT min(created_at) FROM seasoned_pallets WHERE NOT is_remainder)",
            )
            for _ in range(10):
                if not cx_query_all(
                    conn,
                    "UPDATE seasoned_pallets c SET no_label=true FROM seasoned_pallets par "
                    "WHERE c.parent_id = par.id AND par.no_label AND NOT c.no_label RETURNING c.id",
                ):
                    break
    except Exception as exc:  # pragma: no cover - log only
        logger.warning("migrations.pallet_no_label_failed", extra={"error": str(exc)})


def _backfill_seasoned_pallets() -> None:
    """JEDNORAZOWO: stan chłodni w dniu wdrożenia palet (26.11.2026).

    Każda żywa partia przyprawiona bez palety dostaje jedną paletę z wagą
    `kg_available`; biuro drukuje jej etykietę z QR. Tylko raz (znacznik
    w `sequences`), bo później partia z kg na stanie, ale bez otwartej palety,
    to normalny stan między zwrotem końcówki 0 kg a bilansem biura — kolejny
    backfill zrobiłby z niej paletę-widmo.
    """
    try:
        with transaction() as conn:
            done = cx_execute_returning(
                conn,
                "INSERT INTO sequences (key, value) VALUES ('seasoned_pallets_backfill', 1) "
                "ON CONFLICT (key) DO NOTHING RETURNING value",
            )
            if not done:
                return
            rows = cx_query_all(
                conn,
                """
                SELECT sm.id, sm.batch_no, sm.recipe_id, sm.recipe_name, sm.kg_available
                FROM seasoned_meat sm
                WHERE COALESCE(sm.kg_available, 0) > 0 AND COALESCE(sm.status, '') <> 'closed'
                  AND NOT EXISTS (SELECT 1 FROM seasoned_pallets p
                                  WHERE p.seasoned_meat_id = sm.id AND p.status <> 'closed')
                ORDER BY sm.created_at
                """,
            )
            for r in rows:
                kg = round(float(r["kg_available"]), 3)
                # Partia nietknięta (stan = suma odbiorów z paleciaka): paleta
                # na KAŻDY odbiór, z jego numerem — tak, jak stoją w chłodni.
                # Partia napoczęta: jeden wpis na całą partię (których palet
                # fizycznych ubyło, system nie wie); ponowny skan do tego
                # samego planu przepuszcza kolejne palety fizyczne.
                odbiory = cx_query_all(
                    conn,
                    """
                    SELECT c.id, c.out_pallet_no, c.kg_output
                    FROM mixing_charges c JOIN mixing_orders o ON o.id = c.order_id
                    WHERE c.status='done' AND c.batch_no=%s AND COALESCE(o.recipe_id,'')=%s
                      AND c.out_pallet_no IS NOT NULL AND COALESCE(c.kg_output,0) > 0
                      AND NOT EXISTS (SELECT 1 FROM seasoned_pallets p WHERE p.charge_id = c.id)
                    ORDER BY c.out_pallet_no
                    """,
                    (r["batch_no"] or "", r["recipe_id"] or ""),
                )
                suma = round(sum(float(o["kg_output"] or 0) for o in odbiory), 3)
                if odbiory and abs(suma - kg) <= max(5.0, kg * 0.02):
                    for o in odbiory:
                        cx_execute(
                            conn,
                            """
                            INSERT INTO seasoned_pallets
                                (id, pallet_no, charge_id, seasoned_meat_id, batch_no, recipe_id,
                                 recipe_name, kg_weighed, status)
                            VALUES (%s,%s,%s,%s,%s,%s,%s,%s,'in_cold')
                            """,
                            (uuid.uuid4().hex[:20], int(o["out_pallet_no"]), o["id"], r["id"],
                             r["batch_no"] or "", r["recipe_id"] or "", r["recipe_name"] or "",
                             round(float(o["kg_output"]), 3)),
                        )
                    continue
                nr = cx_execute_returning(
                    conn,
                    "INSERT INTO sequences (key, value) VALUES ('seasoned_pallet_seq', 1) "
                    "ON CONFLICT (key) DO UPDATE SET value = sequences.value + 1 RETURNING value",
                )
                cx_execute(
                    conn,
                    """
                    INSERT INTO seasoned_pallets
                        (id, pallet_no, seasoned_meat_id, batch_no, recipe_id, recipe_name,
                         kg_weighed, status)
                    VALUES (%s,%s,%s,%s,%s,%s,%s,'in_cold')
                    """,
                    (uuid.uuid4().hex[:20], int(nr["value"]), r["id"], r["batch_no"] or "",
                     r["recipe_id"] or "", r["recipe_name"] or "", kg),
                )
            logger.info("migrations.seasoned_pallets_backfill", extra={"pallets": len(rows)})
    except Exception as exc:  # pragma: no cover
        logger.warning("migrations.seasoned_pallets_backfill_failed", extra={"error": str(exc)})


def _backfill_product_catalog() -> None:
    """Nadaje kody rodzajom i recepturom, po czym odświeża katalog wyrobów.

    Kody nadajemy TYLKO tam, gdzie ich nie ma — biuro może je poprawić
    i kolejny deploy nie ma prawa nadpisać poprawki.

    Katalog odświeżamy przy KAŻDYM deployu (INSERT … ON CONFLICT DO NOTHING),
    bo to rejestr tego, co realnie wyprodukowano i zamówiono. Nowa kombinacja
    dopisuje się sama; istniejąca zostaje z kodem, który biuro jej nadało.

    Kombinacje z PUSTYM rodzajem pomijamy: to dane sprzed wymagania rodzaju
    przy wpisie wyrobu (41 z 95 kombinacji w produkcji). Wpuszczone do
    katalogu byłyby pozycjami bez tożsamości, których nikt nie potrafi
    nazwać ani wycenić.
    """
    try:
        with transaction() as conn:
            nadaj_kody_slownikowi_cx(conn, "product_types")
            nadaj_kody_slownikowi_cx(conn, "recipes")
            dodane = odswiez_katalog_cx(conn)
        logger.info("migrations.backfill_product_catalog.done", extra={"added": dodane})
    except Exception as exc:
        logger.warning("migrations.backfill_product_catalog.error",
                       extra={"error": str(exc)})

    # Indeks unikalny na kodzie DOPIERO po nadaniu kodów — w `_DDL` powstawałby
    # przed nimi i wywracał się na wierszach z NULL-em… a raczej przepuszczał
    # je i pilnował dopiero następnym deployem. Ta sama pułapka co przy
    # kodach magazynów.
    for ddl in (
        "CREATE UNIQUE INDEX IF NOT EXISTS uq_product_types_code "
        "ON product_types (code) WHERE code IS NOT NULL AND code <> ''",
        "CREATE UNIQUE INDEX IF NOT EXISTS uq_recipes_code "
        "ON recipes (code) WHERE code IS NOT NULL AND code <> ''",
        "CREATE UNIQUE INDEX IF NOT EXISTS uq_product_catalog_code "
        "ON product_catalog (code) WHERE code IS NOT NULL AND code <> ''",
    ):
        try:
            execute(ddl)
        except Exception as exc:
            logger.warning("migrations.product_catalog_index.error",
                           extra={"error": str(exc), "ddl": ddl[:60]})


def _backfill_stock_codes() -> None:
    """Nadaje kody pozycjom magazynów słownikowych — JEDNORAZOWO.

    Zastane dane: 13 tulei i opakowań miało 9 różnych kodów, bo cztery
    pozycje z zasiewu wpisały PAK-001…004 nie ruszając licznika, a licznik
    wydał te same numery drugi raz (METAL 65CM i KARTON 65CM chodziły jako
    PAK-001). Kod, który się powtarza, jest gorszy niż jego brak: wygląda na
    identyfikator i da się po nim wyszukiwać. Wszystkie 28 przypraw miało
    kod pusty.

    Tuleje dostają kod CZYTELNY (`TUL-M65`), bo ich nazwa i tak koduje
    materiał i rozmiar. Reszta — prefiks rodzaju i licznik.

    Znacznik `stock_codes_v2` pilnuje, żeby przebiegło to RAZ: biuro może
    potem poprawić kod ręcznie i kolejny deploy nie ma prawa go nadpisać.
    """
    try:
        if query_one("SELECT value FROM sequences WHERE key = 'stock_codes_v2'"):
            return

        with transaction() as conn:
            # 'FOLIA' nie jest rodzajem z listy (tuleja|opakowanie|inne) —
            # ekran nie umiał go opisać i pokazywał surową wartość.
            cx_execute(
                conn,
                "UPDATE packaging SET type = 'opakowanie' "
                "WHERE LOWER(type) NOT IN ('tuleja','opakowanie','inne')",
            )

            zajete: set = set()
            liczniki: Dict[str, int] = {}
            for row in cx_query_all(
                conn, "SELECT id, name, type FROM packaging ORDER BY created_at, id"
            ):
                kod = kod_tulei(row["name"] or "")
                if not kod or kod in zajete:
                    prefiks = prefiks_opakowania(row["type"] or "")
                    while True:
                        liczniki[prefiks] = liczniki.get(prefiks, 0) + 1
                        kod = kod_z_licznika(prefiks, liczniki[prefiks])
                        if kod not in zajete:
                            break
                zajete.add(kod)
                cx_execute(conn, "UPDATE packaging SET code = %s WHERE id = %s",
                           (kod, row["id"]))

            # Przyprawy: nazwa nic regularnego nie koduje, więc sam licznik.
            for i, row in enumerate(
                cx_query_all(
                    conn,
                    "SELECT id FROM ingredients WHERE COALESCE(code,'') = '' "
                    "ORDER BY name, id",
                ),
                start=1,
            ):
                cx_execute(conn, "UPDATE ingredients SET code = %s WHERE id = %s",
                           (kod_z_licznika("SKL", i), row["id"]))

            # Liczniki ponad to, co już wydano — inaczej zderzą się ponownie.
            for prefiks, ile in liczniki.items():
                cx_execute(
                    conn,
                    "INSERT INTO sequences (key, value) VALUES (%s, %s) "
                    "ON CONFLICT (key) DO UPDATE SET value = GREATEST(sequences.value, %s)",
                    (f"packaging_code:{prefiks}", ile, ile),
                )
            ile_skl = cx_query_one(
                conn, "SELECT count(*) AS c FROM ingredients WHERE code LIKE 'SKL-%%'")
            cx_execute(
                conn,
                "INSERT INTO sequences (key, value) VALUES ('ingredient_code', %s) "
                "ON CONFLICT (key) DO UPDATE SET value = GREATEST(sequences.value, %s)",
                (int(ile_skl["c"]), int(ile_skl["c"])),
            )
            cx_execute(
                conn,
                "INSERT INTO sequences (key, value) VALUES ('stock_codes_v2', 1) "
                "ON CONFLICT (key) DO NOTHING",
            )
        logger.info("migrations.backfill_stock_codes.done")
    except Exception as exc:
        logger.warning("migrations.backfill_stock_codes.error", extra={"error": str(exc)})

    # Indeksy DOPIERO TERAZ, nie w `_DDL`. W `_DDL` powstawałyby PRZED
    # naprawą danych, więc na zastanych duplikatach `CREATE UNIQUE INDEX`
    # wywracał się, błąd był połykany i unikalności pilnowałby dopiero
    # NASTĘPNY deploy. Indeks CZĘŚCIOWY: pozycja bez kodu jest dozwolona,
    # dwie z tym samym kodem nie.
    for ddl in (
        "CREATE UNIQUE INDEX IF NOT EXISTS uq_packaging_code "
        "ON packaging (code) WHERE code IS NOT NULL AND code <> ''",
        "CREATE UNIQUE INDEX IF NOT EXISTS uq_ingredients_code "
        "ON ingredients (code) WHERE code IS NOT NULL AND code <> ''",
    ):
        try:
            execute(ddl)
        except Exception as exc:
            logger.warning("migrations.stock_codes_index.error",
                           extra={"error": str(exc), "ddl": ddl[:60]})


def _backfill_receptions() -> None:
    """Odtwarza dokument przyjęcia dla partii sprzed tej tabeli.

    Jedna dostawa = (data przyjęcia, dostawca). Tak właśnie wyglądają dane:
    11.08.2026 KOKO przywiozło 9000 kg, które biuro rozbiło na 470 i 471 —
    obie partie dostają teraz wspólny numer „x/08/2026".

    Numery przydzielamy chronologicznie i przez tę samą sekwencję
    (`reception_no:RRRR-MM`), co ścieżka produkcyjna, żeby kolejne przyjęcia
    ciągnęły dalej, a nie zaczynały od 1 i zderzały się z historią.

    Partie dostawcy odtwarzamy z `supplier_batch_no` — sklejonego stringa
    („112819, 112820"). Kilogramów per partia dostawcy tam NIE MA i nie
    wolno ich zmyślać: wiersze powstają z `kg = NULL`.

    Idempotentne: rusza wyłącznie partie z `reception_id IS NULL`.
    """
    from app.utils.batch_numbers import delivery_period, format_delivery_no
    from app.utils.ids import cuid, now_iso

    try:
        rows = query_all(
            """
            SELECT id, internal_batch_seq, supplier_id, supplier_name,
                   supplier_batch_no, invoice_no, slaughter_date, expiry_date,
                   COALESCE(received_date, created_at::date) AS rdate
            FROM raw_batches
            WHERE reception_id IS NULL
              AND COALESCE(received_date, created_at::date) IS NOT NULL
            ORDER BY COALESCE(received_date, created_at::date), internal_batch_seq
            """
        )
        if not rows:
            return

        groups: Dict[tuple, List[Dict]] = {}
        for r in rows:
            groups.setdefault((r["rdate"], r["supplier_id"] or ""), []).append(r)

        created = 0
        for (rdate, _supplier_id), batches in sorted(groups.items(), key=lambda kv: kv[0][0]):
            period = delivery_period(rdate)
            seq_row = query_one(
                """
                INSERT INTO sequences (key, value) VALUES (%s, 1)
                ON CONFLICT (key) DO UPDATE SET value = sequences.value + 1
                RETURNING value
                """,
                (f"reception_no:{period}",),
            )
            seq = int(seq_row["value"])
            head = batches[0]
            rec_id = cuid()
            execute(
                """
                INSERT INTO receptions
                    (id, reception_no, reception_seq, reception_period, received_date,
                     supplier_id, supplier_name, document_no, notes, created_at)
                VALUES (%s,%s,%s,%s,%s,%s,%s,%s,'',%s)
                """,
                (rec_id, format_delivery_no(seq, rdate), seq, period, rdate,
                 head.get("supplier_id"), head.get("supplier_name") or "",
                 head.get("invoice_no") or "", now_iso()),
            )
            for b in batches:
                execute("UPDATE raw_batches SET reception_id=%s WHERE id=%s", (rec_id, b["id"]))
                # „112819, 112820" albo „112677 112682" — biuro rozdzielało
                # numery raz przecinkiem, raz spacją.
                parts = [p for p in re.split(r"[,;\s]+", b.get("supplier_batch_no") or "") if p]
                for i, no in enumerate(parts):
                    execute(
                        """
                        INSERT INTO reception_supplier_batches
                            (id, reception_id, raw_batch_id, supplier_batch_no,
                             kg, slaughter_date, expiry_date, seq)
                        VALUES (%s,%s,%s,%s,NULL,%s,%s,%s)
                        """,
                        (cuid(), rec_id, b["id"], no,
                         b.get("slaughter_date"), b.get("expiry_date"), i),
                    )
            created += 1
        logger.info("migrations.backfill_receptions.done", extra={"count": created})
    except Exception as exc:
        logger.warning("migrations.backfill_receptions.error", extra={"error": str(exc)})


def _reconcile_deboning_ledger() -> None:
    """Naprawa danych po audycie 2026-07-22 (wszystko idempotentne — po
    pierwszym przebiegu różnice są zerowe):

    1. Wpisy złożone z >1 ważenia: pola wagi encji (brutto/tary) opisywały
       tylko OSTATNIĄ porcję przy kg_meat=SUMA → NULL (prawda porcji w
       deboning_take_weighings).
    2. Księga ruchów vs wpisy: korekty (biuro/PATCH) zmieniały stany bez
       ruchu — dopisz ruch 'deboning_correction' domykający różnicę
       (surowiec i mięso; tylko wpisy, które mają już ruchy — historyczne
       sprzed rejestru zostawiamy w spokoju).
    3. Anulowane przyjęcia: księga partii ANUL-* zostawała z samym IN —
       dopisz OUT 'cancellation' domykający do zera.
    4. Loty „other" per wpis vs zważone frakcje zbiorcze: skurcz do realnej
       reszty (dublowanie masy ABP ~2×).

    Każdy blok pod pg_advisory_xact_lock (dodatkowo do globalnego locka
    run_migrations): funkcja wstawia WIERSZE, więc dwa równoległe przebiegi
    policzyłyby ten sam dryf i wstawiły korektę dwa razy — lock trzyma też
    przy wywołaniu ręcznym, poza migracjami.
    """
    from app.utils.ids import cuid

    try:
        with transaction() as conn:
            cx_execute(conn, "SELECT pg_advisory_xact_lock(202607220001)")
            cx_execute(
                conn,
                """
                UPDATE deboning_entries de
                SET kg_gross=NULL, tare_cart_kg=NULL, tare_e2_kg=NULL, e2_count=NULL
                WHERE COALESCE(de.status,'complete')='complete'
                  AND de.kg_gross IS NOT NULL
                  AND (SELECT COUNT(*) FROM deboning_take_weighings tw
                       WHERE tw.entry_id=de.id) > 1
                """,
            )
            raw_drift = cx_query_all(
                conn,
                """
                SELECT de.id, de.raw_batch_id,
                       (-de.kg_quarter) - mv.s AS diff
                FROM deboning_entries de
                JOIN LATERAL (
                    SELECT COALESCE(SUM(qty),0) AS s FROM stock_movements sm
                    WHERE sm.product_type='raw' AND sm.source_id=de.id
                      AND sm.source_type IN ('deboning','deboning_correction')
                ) mv ON true
                WHERE COALESCE(de.status,'complete')='complete'
                  AND EXISTS (SELECT 1 FROM stock_movements s2
                              WHERE s2.product_type='raw' AND s2.source_id=de.id
                                AND s2.source_type='deboning')
                  AND abs((-de.kg_quarter) - mv.s) > 0.005
                """,
            )
            for r in raw_drift:
                cx_execute(
                    conn,
                    "INSERT INTO stock_movements (id, product_type, batch_id, qty,"
                    " movement_type, source_type, source_id, created_at)"
                    " VALUES (%s,'raw',%s,%s,%s,'deboning_correction',%s,now())",
                    (cuid(), r["raw_batch_id"], round(float(r["diff"]), 3),
                     "OUT" if float(r["diff"]) < 0 else "IN", r["id"]),
                )
            meat_drift = cx_query_all(
                conn,
                """
                SELECT de.id, mv.batch_id, de.kg_meat - mv.s AS diff
                FROM deboning_entries de
                JOIN LATERAL (
                    SELECT COALESCE(SUM(qty),0) AS s,
                           MAX(batch_id) AS batch_id
                    FROM stock_movements sm
                    WHERE sm.product_type='meat' AND sm.source_id=de.id
                      AND sm.source_type IN ('deboning','deboning_correction')
                ) mv ON true
                WHERE COALESCE(de.status,'complete')='complete'
                  AND mv.batch_id IS NOT NULL
                  AND abs(de.kg_meat - mv.s) > 0.005
                """,
            )
            for r in meat_drift:
                cx_execute(
                    conn,
                    "INSERT INTO stock_movements (id, product_type, batch_id, qty,"
                    " movement_type, source_type, source_id, created_at)"
                    " VALUES (%s,'meat',%s,%s,%s,'deboning_correction',%s,now())",
                    (cuid(), r["batch_id"], round(float(r["diff"]), 3),
                     "IN" if float(r["diff"]) > 0 else "OUT", r["id"]),
                )
            if raw_drift or meat_drift:
                logger.info("migrations.reconcile.movements",
                            extra={"raw": len(raw_drift), "meat": len(meat_drift)})
    except Exception as exc:
        logger.warning("migrations.reconcile.movements.failed",
                       extra={"error": str(exc)})

    try:
        with transaction() as conn:
            cx_execute(conn, "SELECT pg_advisory_xact_lock(202607220001)")
            ghosts = cx_query_all(
                conn,
                """
                SELECT rb.id, led.s
                FROM raw_batches rb
                JOIN LATERAL (
                    SELECT COALESCE(SUM(qty),0) AS s FROM stock_movements sm
                    WHERE sm.product_type='raw' AND sm.batch_id=rb.id
                ) led ON true
                WHERE rb.status='cancelled' AND abs(led.s) > 0.005
                """,
            )
            for g in ghosts:
                cx_execute(
                    conn,
                    "INSERT INTO stock_movements (id, product_type, batch_id, qty,"
                    " movement_type, source_type, source_id, created_at)"
                    " VALUES (%s,'raw',%s,%s,%s,'cancellation',%s,now())",
                    (cuid(), g["id"], round(-float(g["s"]), 3),
                     "OUT" if float(g["s"]) > 0 else "IN", g["id"]),
                )
            if ghosts:
                logger.info("migrations.reconcile.cancelled",
                            extra={"count": len(ghosts)})
    except Exception as exc:
        logger.warning("migrations.reconcile.cancelled.failed",
                       extra={"error": str(exc)})

    try:
        from app.services.batch_byproducts_service import _rescale_other_lots

        rows = query_all(
            "SELECT raw_batch_id FROM batch_byproducts "
            "WHERE backs_kg IS NOT NULL OR bones_kg IS NOT NULL"
        )
        with transaction() as conn:
            cx_execute(conn, "SELECT pg_advisory_xact_lock(202607220001)")
            for r in rows:
                _rescale_other_lots(conn, r["raw_batch_id"])
    except Exception as exc:
        logger.warning("migrations.reconcile.other_lots.failed",
                       extra={"error": str(exc)})


def _backfill_stock_carton_lines() -> None:
    """Każdy istniejący (jednorodny) karton bez pozycji → jedna pozycja z jego składu."""
    try:
        from app.utils.ids import cuid

        legacy = query_all(
            """SELECT sc.* FROM stock_cartons sc
               WHERE NOT EXISTS (
                   SELECT 1 FROM stock_carton_lines l WHERE l.carton_id = sc.id)"""
        )
        for c in legacy:
            execute(
                """INSERT INTO stock_carton_lines
                     (id, carton_id, recipe_id, recipe_name, product_type_id,
                      product_type_name, packaging_id, packaging_name,
                      kg_per_unit, target_qty, packed_qty)
                   VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
                (cuid(), c["id"], c.get("recipe_id") or "", c.get("recipe_name") or "",
                 c.get("product_type_id") or "", c.get("product_type_name") or "",
                 c.get("packaging_id") or "", c.get("packaging_name") or "",
                 float(c.get("kg_per_unit") or 0), int(c.get("target_qty") or 0),
                 int(c.get("packed_qty") or 0)),
            )
    except Exception as exc:
        logger.warning(
            "migrations.backfill_stock_carton_lines.failed", extra={"error": str(exc)}
        )


def _backfill_byproduct_lots() -> None:
    """Wygeneruj loty ABP dla historycznych rozbiorów (idempotentne)."""
    try:
        from app.services.byproducts_service import backfill_byproduct_lots

        backfill_byproduct_lots()
    except Exception as exc:
        logger.warning(
            "migrations.backfill_byproduct_lots.failed", extra={"error": str(exc)}
        )


def _add_finished_units_goods_fk() -> None:
    """Dodaj FK finished_units.source_finished_goods_id → finished_goods(id).

    Postgres nie ma ADD CONSTRAINT IF NOT EXISTS — sprawdzamy pg_constraint.
    ON DELETE SET NULL: usunięcie wyrobu nie kasuje sztuk, tylko zrywa link
    (wtedy wykryje to detektor sierot w lineage_health).
    """
    try:
        exists = query_one(
            "SELECT 1 FROM pg_constraint WHERE conname = 'finished_units_goods_fk'"
        )
        if exists:
            return
        execute(
            """
            ALTER TABLE finished_units
            ADD CONSTRAINT finished_units_goods_fk
            FOREIGN KEY (source_finished_goods_id)
            REFERENCES finished_goods(id) ON DELETE SET NULL
            """
        )
        logger.info("migrations.finished_units_goods_fk.added")
    except Exception as exc:
        logger.warning(
            "migrations.finished_units_goods_fk.failed", extra={"error": str(exc)}
        )


def _backfill_unit_goods_links() -> None:
    """Podłącz istniejące sztuki do wyrobów gotowych (idempotentne)."""
    try:
        from app.services.finished_units_service import backfill_unit_goods_links

        backfill_unit_goods_links()
    except Exception as exc:
        logger.warning(
            "migrations.backfill_unit_goods_links.failed", extra={"error": str(exc)}
        )


def _backfill_ingredient_receipts() -> None:
    """Backfill receipt metadata from invoice-linked stock movements."""
    try:
        row = query_one(
            """
            WITH updated AS (
                UPDATE ingredient_stock s
                SET
                    price_per_unit = CASE
                        WHEN COALESCE(s.price_per_unit, 0) = 0
                            THEN COALESCE(i.unit_price, 0)
                        ELSE s.price_per_unit
                    END,
                    invoice_no = COALESCE(s.invoice_no, i.invoice_no),
                    received_date = COALESCE(s.received_date, i.invoice_date),
                    supplier_id = COALESCE(s.supplier_id, i.supplier_id),
                    notes = CASE
                        WHEN COALESCE(s.notes, '') = ''
                            THEN COALESCE(i.notes, '')
                        ELSE s.notes
                    END
                FROM stock_movements sm
                JOIN invoices i ON i.id = sm.source_id
                WHERE sm.batch_id = s.id
                  AND sm.product_type = 'ingredient'
                  AND sm.source_type = 'invoice'
                  AND i.category = 'PRZYPRAWY_I_DODATKI'
                  AND (
                      COALESCE(s.price_per_unit, 0) = 0
                      OR s.invoice_no IS NULL
                      OR s.received_date IS NULL
                      OR s.supplier_id IS NULL
                      OR COALESCE(s.notes, '') = ''
                  )
                RETURNING s.id
            )
            SELECT COUNT(*)::int AS cnt FROM updated
            """
        )
        fixed = int(row["cnt"]) if row and row.get("cnt") is not None else 0
        if fixed:
            logger.info(
                "migrations.backfill_ingredient_receipts.done",
                extra={"fixed": fixed},
            )
    except Exception as exc:
        logger.warning(
            "migrations.backfill_ingredient_receipts.error",
            extra={"error": str(exc)},
        )


def _seed_vehicles() -> None:
    """Wstępna lista samochodów do załadunku."""
    try:
        existing = query_one("SELECT count(*) AS n FROM vehicles")
        if existing and int(existing.get("n", 0)) > 0:
            return
        seeds = [
            ("Samochód dostawczy", "KRA621AK", "own",      "dostawczy", 10),
            ("Samochód dostawczy", "KOL 47267", "own",     "dostawczy", 20),
            ("TIR spedycja",       "",          "external", "tir",     30),
            ("SOLO spedycja",      "",          "external", "solo",    40),
        ]
        for name, plate, kind, vtype, sort_order in seeds:
            execute(
                "INSERT INTO vehicles (id, name, plate, kind, vehicle_type, sort_order, active, created_at) "
                "VALUES (gen_random_uuid()::text, %s, %s, %s, %s, %s, true, now())",
                (name, plate, kind, vtype, sort_order),
            )
        logger.info("migrations.seed_vehicles.done", extra={"count": len(seeds)})
    except Exception as exc:
        logger.warning("migrations.seed_vehicles.error", extra={"error": str(exc)})


def _seed_water() -> None:
    """Ensure the unlimited ingredient (water) exists."""
    try:
        existing = query_one(
            "SELECT id FROM ingredients WHERE is_unlimited = true LIMIT 1"
        )
        if not existing:
            execute(
                "INSERT INTO ingredients (id, name, unit, is_unlimited, active, created_at) "
                "VALUES (gen_random_uuid()::text, 'Woda', 'L', true, true, NOW())"
            )
            logger.info("migrations.seed_water.created")
    except Exception as exc:
        logger.warning("migrations.seed_water.error", extra={"error": str(exc)})


def _seed_raw_material_types() -> None:
    """Słownik rodzajów surowca — ćwiartka (rozbiór) + surowce bez rozbioru.
    Idempotentny; nowe rodzaje (np. wołowina 80/20, łój — kategoria
    'czerwone') dodaje się wpisem w tej tabeli, bez zmian w kodzie."""
    # (id, nazwa, requires_deboning, kategoria, receivable)
    rows = [
        ("mat-cwiartka",      "Ćwiartka z kurczaka", True,  "drob", True),
        ("mat-filet-kurczak", "Filet z kurczaka",    False, "drob", True),
        ("mat-mieso-indyk",   "Mięso z indyka",      False, "drob", True),
        # Produkt rozbioru, ale też przyjmowalny z zewnątrz (dostawy z/s) —
        # przyjęcie idzie ścieżką "bez rozbioru" wprost do meat_stock.
        ("mat-mieso-zs",      "Mięso z/s",           False, "drob", True),
        # Produkt rozbioru, robiony rzadko (~30 kg/tydzień). Osobny rodzaj, bo
        # nie może mieszać się z z/s ani w magazynie, ani w planie masowania
        # (Auto-FEFO bierze wyłącznie z/s). Z zewnątrz nieprzyjmowany.
        ("mat-mieso-bs",      "Mięso b/s",           False, "drob", False),

        # ── Mięso czerwone (kategoria 'czerwone', 30.08.2026) ──
        # Instrukcja 1.1 oPRP wymienia je w zakresie razem z drobiem („Mięsa
        # drobne wołowe, cielęce", „Elementy wołowe, cielęce", „Tłuszcz
        # wołowy"), więc idzie tą samą kartą 1.1.1 i tą samą numeracją —
        # to NIE jest osobne przyjęcie. Różni się tylko progiem temperatury
        # (≤ +7 °C zamiast ≤ +4 °C) i magazynem, gdy przyjeżdża mrożone.
        #
        # Żaden z tych rodzajów nie idzie na rozbiór: bloki 80/20 wchodzą
        # wprost do masowania (instrukcja 2.5 pkt 5.1.1 — rozdrobnienie na
        # wilku zamiast rozmrażania), a zrazowa i mostek do kebaba yaprak
        # krojone są dopiero na produkcji.
        #
        # Świeże/mrożone NIE jest tu rodzajem — to stan DOSTAWY
        # (raw_batches.storage_state), inaczej słownik by się podwoił,
        # a receptura musiałaby wybierać między blokiem a świeżym.
        ("mat-wolowina-8020",    "Wołowina 80/20",           False, "czerwone", True),
        ("mat-wolowina-zrazowa", "Dolna zrazowa wołowa",     False, "czerwone", True),
        ("mat-wolowina-mostek",  "Filet z mostka wołowego",  False, "czerwone", True),
        # Łój wchodzi do masowania JAK MIĘSO — udział ustala skład rodzaju
        # (product_types.components), nie receptura przypraw. Dwa gatunki,
        # bo otokowy i zwykły nie są zamienne.
        ("mat-loj-otokowy",      "Łój wołowy otokowy",       False, "czerwone", True),
        ("mat-loj-zwykly",       "Łój wołowy zwykły",        False, "czerwone", True),
    ]
    try:
        for rid, name, deb, cat, recv in rows:
            execute(
                "INSERT INTO raw_material_types (id, name, requires_deboning, category, receivable) "
                "VALUES (%s,%s,%s,%s,%s) ON CONFLICT (id) DO NOTHING",
                (rid, name, deb, cat, recv),
            )
        # Wymuś poprawne flagi dla 'Mięso z/s' także na istniejących bazach
        # (starsze bazy mają receivable=false z czasów, gdy z/s nie było
        # przyjmowalne z zewnątrz — od 2026-07 jest).
        execute(
            "UPDATE raw_material_types SET requires_deboning=false, receivable=true "
            "WHERE id='mat-mieso-zs'"
        )
        # Istniejące partie bez rodzaju = ćwiartka (jedyny dotychczasowy surowiec)
        execute(
            "UPDATE raw_batches SET material_type_id='mat-cwiartka', "
            "material_name='Ćwiartka z kurczaka' "
            "WHERE COALESCE(material_type_id,'')=''"
        )
        execute(
            "UPDATE meat_stock SET material_type_id='mat-cwiartka', "
            "material_name='Ćwiartka z kurczaka' "
            "WHERE COALESCE(material_type_id,'')=''"
        )
        _migrate_cwiartka_to_mieso_zs()
    except Exception as exc:
        logger.warning("migrations.seed_raw_material_types.error", extra={"error": str(exc)})


def _migrate_cwiartka_to_mieso_zs() -> None:
    """Jednorazowa, idempotentna migracja: mięso z rozbioru przestaje dziedziczyć
    ćwiartkę i staje się odrębnym rodzajem 'Mięso z/s'.

    - meat_stock/seasoned_meat z `mat-cwiartka` = produkty rozbioru → `mat-mieso-zs`.
      (Surowiec ćwiartka nigdy nie trafia do meat_stock/seasoned — tam jest tylko
       wynik rozbioru albo filet, więc retag jest bezpieczny.)
    - raw_batches ZOSTAJĄ ćwiartką (to faktyczny surowiec wejściowy).
    - product_types.components: `mat-cwiartka` → `mat-mieso-zs`; komponenty nazwane
      'MIĘSO Z/S' bez materialTypeId dostają `mat-mieso-zs`.
    """
    execute(
        "UPDATE meat_stock SET material_type_id='mat-mieso-zs', material_name='Mięso z/s' "
        "WHERE material_type_id='mat-cwiartka'"
    )
    execute(
        "UPDATE seasoned_meat SET material_type_id='mat-mieso-zs', material_name='Mięso z/s' "
        "WHERE material_type_id='mat-cwiartka'"
    )
    # Składy rodzajów produktu — przepisanie JSONB po stronie Pythona.
    pts = query_all(
        "SELECT id, components FROM product_types "
        "WHERE jsonb_array_length(COALESCE(components,'[]')) > 0"
    )
    for pt in pts:
        comps = pt.get("components") or []
        if isinstance(comps, str):
            try:
                comps = json.loads(comps)
            except Exception:
                continue
        changed = False
        for c in comps:
            if not isinstance(c, dict):
                continue
            mat = c.get("materialTypeId") or c.get("material_type_id") or ""
            name = (c.get("name") or "").strip().upper().replace("Ę", "E")
            if mat == "mat-cwiartka":
                c["materialTypeId"] = "mat-mieso-zs"
                c["name"] = "Mięso z/s"
                changed = True
            elif not mat and name in ("MIESO Z/S", "MIESO Z S", "MIESOZS"):
                c["materialTypeId"] = "mat-mieso-zs"
                changed = True
        if changed:
            execute(
                "UPDATE product_types SET components=%s::jsonb WHERE id=%s",
                (json.dumps(comps), pt["id"]),
            )


def _seed_mixed_seq() -> None:
    """Ensure the mixed_seq sequence row exists."""
    try:
        execute(
            "INSERT INTO sequences (key, value) VALUES ('mixed_seq', 0) "
            "ON CONFLICT (key) DO NOTHING"
        )
    except Exception as exc:
        logger.warning("migrations.seed_mixed_seq.error", extra={"error": str(exc)})


def _migrate_plan_reservations_to_kg_reserved() -> None:
    """Jednorazowo przenosi rezerwacje aktywnych/szkicowych planów z
    kg_available/kg_used na nowe pole kg_reserved.

    Poprzednia wersja _apply_reservations w production_plans_service
    dekrementowała kg_available i inkrementowała kg_used już przy
    utworzeniu planu — traktując rezerwację jak konsumpcję. Po fixie
    rezerwacja siedzi w kg_reserved, a konsumpcja dzieje się dopiero w
    finish_day. Ta funkcja "odwija" stary stan dla planów które jeszcze
    nie zostały zamknięte (status != 'done').

    Idempotentna przez marker w app_settings — uruchamia się tylko raz.
    """
    try:
        marker = query_one(
            "SELECT key FROM app_settings WHERE key='migration_kg_reserved_v1'"
        )
        if marker:
            return
        with transaction() as conn:
            plans = cx_query_all(
                conn,
                "SELECT id, plan_no FROM production_plans "
                "WHERE status IN ('draft', 'active')",
            )
            touched_batches = 0
            total_kg_moved = 0.0
            for p in plans:
                lines = cx_query_all(
                    conn,
                    "SELECT batch_allocation FROM production_plan_lines WHERE plan_id=%s",
                    (p["id"],),
                )
                for line in lines:
                    ba = line.get("batch_allocation") or {}
                    if isinstance(ba, str):
                        try:
                            ba = json.loads(ba)
                        except Exception:
                            ba = {}
                    if not isinstance(ba, dict):
                        continue
                    for alloc in ba.values():
                        if not isinstance(alloc, dict):
                            continue
                        bid = alloc.get("batch_id")
                        kg = float(alloc.get("kg") or 0)
                        if not bid or kg <= 0:
                            continue
                        cx_execute(
                            conn,
                            """
                            UPDATE seasoned_meat
                            SET kg_available = kg_available + %s,
                                kg_used      = GREATEST(0, kg_used - %s),
                                kg_reserved  = COALESCE(kg_reserved, 0) + %s
                            WHERE id = %s
                            """,
                            (kg, kg, kg, bid),
                        )
                        touched_batches += 1
                        total_kg_moved += kg
            cx_execute(
                conn,
                """
                INSERT INTO app_settings (key, value, updated_at)
                VALUES ('migration_kg_reserved_v1', %s::jsonb, now())
                ON CONFLICT (key) DO NOTHING
                """,
                (json.dumps({
                    "plans": len(plans),
                    "rows_touched": touched_batches,
                    "kg_moved": round(total_kg_moved, 3),
                }),),
            )
        logger.info(
            "migrations.kg_reserved_v1.done",
            extra={
                "plans": len(plans),
                "rows_touched": touched_batches,
                "kg_moved": round(total_kg_moved, 3),
            },
        )
    except Exception as exc:
        logger.warning(
            "migrations.kg_reserved_v1.error",
            extra={"error": str(exc)},
        )


def _backfill_lineage() -> None:
    """Backfill source_deboning_ids for seasoned_meat rows that lack it."""
    try:
        old_batches = query_all(
            "SELECT id, mixing_order_no FROM seasoned_meat "
            "WHERE source_deboning_ids = '{}' OR source_deboning_ids IS NULL"
        )
        fixed = 0
        for sm in old_batches:
            mo_no = sm.get("mixing_order_no")
            if not mo_no:
                continue
            mo = query_one(
                "SELECT id FROM mixing_orders WHERE order_no=%s", (mo_no,)
            )
            if not mo:
                continue
            lots = query_all(
                "SELECT ms.deboning_session_id "
                "FROM mixing_order_lots mol "
                "LEFT JOIN meat_stock ms ON ms.id = mol.meat_stock_id "
                "WHERE mol.order_id = %s AND ms.deboning_session_id IS NOT NULL",
                (mo["id"],),
            )
            deb_ids = list(
                {lt["deboning_session_id"] for lt in lots if lt.get("deboning_session_id")}
            )
            if deb_ids:
                execute(
                    "UPDATE seasoned_meat SET source_deboning_ids = %s::text[] "
                    "WHERE id = %s AND (source_deboning_ids = '{}' OR source_deboning_ids IS NULL)",
                    (deb_ids, sm["id"]),
                )
                fixed += 1
        if fixed:
            logger.info(
                "migrations.backfill_lineage.done",
                extra={"fixed": fixed},
            )
    except Exception as exc:
        logger.warning(
            "migrations.backfill_lineage.error", extra={"error": str(exc)}
        )


def _backfill_recipe_ingredients_seq() -> None:
    """Nadaje seq recepturom sprzed kolumny — kolejność wg id (najlepsze
    przybliżenie, prawdziwej kolejności dodawania nie da się odzyskać).
    Celuje TYLKO w receptury, gdzie wszystkie wiersze mają jeszcze seq=0
    (czyli nikt ich nie ustawił po tej migracji) i jest ich więcej niż
    jedna — inaczej nadpisywałaby też świeżo utworzone, poprawne kolejności
    złożone z samej pozycji 0 (receptura z jednym składnikiem)."""
    try:
        execute(
            """
            WITH multi AS (
                SELECT recipe_id
                FROM recipe_ingredients
                GROUP BY recipe_id
                HAVING COUNT(*) > 1 AND MAX(seq) = 0
            ),
            ordered AS (
                SELECT ri.id, ROW_NUMBER() OVER (
                    PARTITION BY ri.recipe_id ORDER BY ri.id
                ) - 1 AS new_seq
                FROM recipe_ingredients ri
                JOIN multi m ON m.recipe_id = ri.recipe_id
            )
            UPDATE recipe_ingredients ri
            SET seq = ordered.new_seq
            FROM ordered
            WHERE ordered.id = ri.id
            """
        )
    except Exception as exc:
        logger.warning(
            "migrations.backfill_recipe_ingredients_seq.error", extra={"error": str(exc)}
        )


def _backfill_byproduct_containers() -> None:
    """Nadaje containers_available lotom ubocznych sprzed tej kolumny —
    z sumy palet ważenia zbiorczego (jedyne dostępne źródło; przed tą
    migracją 'containers' na WZ było tylko kosmetyczne, więc pełna suma
    z palet to najlepsze możliwe przybliżenie stanu bieżącego)."""
    try:
        rows = query_all(
            """
            SELECT l.id, l.kind, bb.backs_pallets, bb.bones_pallets
            FROM byproduct_lots l
            JOIN batch_byproducts bb ON bb.raw_batch_id = l.raw_batch_id
            WHERE l.status='open' AND l.kind IN ('backs','bones')
              AND l.deboning_entry_id IS NULL
              AND l.containers_available IS NULL
            """
        )
        for r in rows:
            pallets = r.get("backs_pallets") if r["kind"] == "backs" else r.get("bones_pallets")
            execute(
                "UPDATE byproduct_lots SET containers_available=%s WHERE id=%s",
                (pallet_containers(pallets), r["id"]),
            )
        if rows:
            logger.info("migrations.backfill_byproduct_containers.done", extra={"count": len(rows)})
    except Exception as exc:
        logger.warning(
            "migrations.backfill_byproduct_containers.error", extra={"error": str(exc)}
        )


def _przeloz_pozycje_wg_tulei_raz() -> None:
    """Jednorazowe PRZEŁOŻENIE pozycji zamówień wg reguły tulei.

    Dlaczego osobna migracja, a nie poprawka poprzedniej: `_backfill_order_line_positions`
    rusza WYŁĄCZNIE zamówienia z samymi zerami. Pierwsze wdrożenie (2026-09-02
    rano) wypełniło im position bez podziału na tuleje, więc gdy reguła tulei
    doszła po południu, strażnik wykluczył każde zamówienie i METAL 80CM został
    wymieszany z 65CM.

    Przełożenie jest BEZPIECZNE, bo kolejność pozycji nie jest w tej aplikacji
    niczyją ręczną decyzją — nie ma ekranu do przestawiania wierszy. Jedynym
    źródłem kolejności jest ta reguła, więc ponowne jej zastosowanie daje ten
    sam wynik, co zapis dokumentu z panelu.

    Odpala się RAZ — znacznik w `app_settings`. Bez niego każdy restart
    przekładałby dokumenty, w tym te zapisane później ręcznie z panelu.
    """
    try:
        zrobione = query_one(
            "SELECT 1 AS x FROM app_settings WHERE key = 'order_lines_resort_tuleje'")
        if zrobione:
            return
        execute(
            r"""
            WITH wpisane AS (
              SELECT l.id, l.order_id, l.recipe_id, l.kg_per_unit,
                     CASE WHEN COALESCE(
                            (substring(upper(l.packaging_name) from '([0-9]+)\s*CM'))::int,
                            0) BETWEEN 45 AND 65
                          THEN 0 ELSE 1 END AS niestandard,
                     ROW_NUMBER() OVER (PARTITION BY l.order_id ORDER BY l.position, l.ctid) AS wpis
                FROM client_order_lines l
            ),
            grupy AS (
              SELECT order_id, recipe_id, MIN(wpis) AS pierwsze
                FROM wpisane GROUP BY order_id, recipe_id
            ),
            ulozone AS (
              SELECT w.id,
                     ROW_NUMBER() OVER (
                       PARTITION BY w.order_id
                       ORDER BY g.pierwsze, w.niestandard, w.kg_per_unit DESC, w.wpis
                     ) - 1 AS poz
                FROM wpisane w
                JOIN grupy g
                  ON g.order_id = w.order_id
                 AND g.recipe_id IS NOT DISTINCT FROM w.recipe_id
            )
            UPDATE client_order_lines l
               SET position = ulozone.poz
              FROM ulozone
             WHERE ulozone.id = l.id
            """
        )
        execute(
            "INSERT INTO app_settings (key, value) "
            "VALUES ('order_lines_resort_tuleje', to_jsonb(now()::text)) "
            "ON CONFLICT (key) DO NOTHING"
        )
        logger.info("migrations.resort_tuleje.done")
    except Exception as exc:
        logger.warning("migrations.resort_tuleje.error", extra={"error": str(exc)})


def _przeloz_pozycje_wg_rodzaju_raz() -> None:
    """Jednorazowe PRZEŁOŻENIE pozycji zamówień wg pary (rodzaj, receptura).

    Właściciel (2026-09-09, zamówienie POLAT): „było super — rodzaj, rodzaj
    przyprawa od największego, potem kolejny rodzaj i przyprawa, a teraz jest
    wymieszane; indyk powinien być na końcu listy".

    Przyczyna: grupę wyznaczała SAMA receptura. Zakład sprzedaje ten sam smak
    w kilku rodzajach mięsa, więc pozycje uda i indyka o jednej przyprawie
    wpadały do jednej grupy i sortowały się samymi kilogramami — 25 kg indyka
    lądowało między 30 a 20 kg uda (POLAT/Z/2/09/26), a KEBAB MIX przeplatał
    się z KEBAB UDO co wiersz (TRUVA/Z/1/09/26).

    Osobna migracja, a nie poprawka poprzednich: `_backfill_order_line_positions`
    rusza wyłącznie zamówienia z samymi zerami, a znacznik poprzedniego
    przełożenia (`order_lines_resort_tuleje`) jest na produkcji spalony od
    2026-09-02, więc tamta migracja już nigdy nie wejdzie.

    Przełożenie jest BEZPIECZNE, bo kolejność pozycji nie jest w tej aplikacji
    niczyją ręczną decyzją — nie ma ekranu do przestawiania wierszy. Jedynym
    źródłem kolejności jest ta reguła, więc ponowne jej zastosowanie daje ten
    sam wynik, co zapis dokumentu z panelu.

    Kolejność GRUP zostaje: bierzemy pierwsze wystąpienie pary w dokumencie
    takim, jaki jest dziś. Dokument, w którym rodzaje się nie mieszały, wyjdzie
    z tej migracji bez zmiany.

    Odpala się RAZ — znacznik w `app_settings`.
    """
    try:
        zrobione = query_one(
            "SELECT 1 AS x FROM app_settings WHERE key = 'order_lines_resort_rodzaje'")
        if zrobione:
            return
        execute(
            r"""
            WITH wpisane AS (
              SELECT l.id, l.order_id, l.product_type_id, l.recipe_id, l.kg_per_unit,
                     CASE WHEN COALESCE(
                            (substring(upper(l.packaging_name) from '([0-9]+)\s*CM'))::int,
                            0) BETWEEN 45 AND 65
                          THEN 0 ELSE 1 END AS niestandard,
                     ROW_NUMBER() OVER (PARTITION BY l.order_id ORDER BY l.position, l.ctid) AS wpis
                FROM client_order_lines l
            ),
            grupy AS (
              SELECT order_id, product_type_id, recipe_id, MIN(wpis) AS pierwsze
                FROM wpisane GROUP BY order_id, product_type_id, recipe_id
            ),
            ulozone AS (
              SELECT w.id,
                     ROW_NUMBER() OVER (
                       PARTITION BY w.order_id
                       ORDER BY g.pierwsze, w.niestandard, w.kg_per_unit DESC, w.wpis
                     ) - 1 AS poz
                FROM wpisane w
                JOIN grupy g
                  ON g.order_id = w.order_id
                 AND g.product_type_id IS NOT DISTINCT FROM w.product_type_id
                 AND g.recipe_id IS NOT DISTINCT FROM w.recipe_id
            )
            UPDATE client_order_lines l
               SET position = ulozone.poz
              FROM ulozone
             WHERE ulozone.id = l.id
               AND l.position IS DISTINCT FROM ulozone.poz
            """
        )
        execute(
            "INSERT INTO app_settings (key, value) "
            "VALUES ('order_lines_resort_rodzaje', to_jsonb(now()::text)) "
            "ON CONFLICT (key) DO NOTHING"
        )
        logger.info("migrations.resort_rodzaje.done")
    except Exception as exc:
        logger.warning("migrations.resort_rodzaje.error", extra={"error": str(exc)})


def _domknij_zalegle_zamowienia_raz() -> None:
    """Jednorazowe domknięcie zamówień, z których WSZYSTKO już wyjechało.

    Biuro (2026-09-09, ZAGROS/Z/1/09/26): „zostało już zrealizowane, a nadal
    wisi w zamówieniach — przez to, że wykonałem WZ, a potem zmieniłem
    zamówienie i ono utknęło".

    Warunek zamknięcia sprawdzał się WYŁĄCZNIE w chwili wystawiania WZ. Edycja
    zamówienia zmienia ten warunek, ale nikt go nie oceniał ponownie, więc
    dokument pokryty dopiero po poprawce zostawał otwarty na zawsze. Od tej
    wersji sprawdza go także `update_order`; ta migracja zabiera zaległości.

    Reguła jest DOKŁADNIE ta sama co przy WZ (`zamknij_wyslane_zamowienia`):
    zamykamy tylko dokument, w którym każda pozycja jest w całości wydana.
    Towar leżący jeszcze u nas zamówienia nie zamyka.

    Odpala się RAZ — znacznik w `app_settings`. Bez niego każdy restart
    nadpisywałby ręczne otwarcie zamówienia przez biuro.
    """
    try:
        zrobione = query_one(
            "SELECT 1 AS x FROM app_settings WHERE key = 'orders_domkniete_zalegle'")
        if zrobione:
            return
        # Import lokalny: orders_service ciągnie modele i serwisy, a migracje
        # biegną przy starcie, zanim aplikacja jest w pełni złożona.
        from app.services.orders_service import zamknij_wyslane_zamowienia
        otwarte = [
            r["order_no"] for r in query_all(
                "SELECT order_no FROM client_orders "
                "WHERE status NOT IN ('done', 'cancelled')")
        ]
        zamkniete = zamknij_wyslane_zamowienia(otwarte) if otwarte else []
        execute(
            "INSERT INTO app_settings (key, value) "
            "VALUES ('orders_domkniete_zalegle', to_jsonb(now()::text)) "
            "ON CONFLICT (key) DO NOTHING"
        )
        logger.info("migrations.domknij_zalegle.done",
                    extra={"closed": len(zamkniete), "orders": zamkniete[:20]})
    except Exception as exc:
        logger.warning("migrations.domknij_zalegle.error", extra={"error": str(exc)})


def _ustaw_prog_kontroli_haccp() -> None:
    """Zapisuje PRÓG, od którego kontrola HACCP przyjęcia obowiązuje.

    Właściciel (2026-09-02): „chciałbym od kolejnego przyjęcia, wstecz już
    nie będę uzupełniał, bo mam wersję papierową". Dostawy sprzed wdrożenia
    mają kontrolę udokumentowaną na papierze — gdyby system się o nie
    upominał, kafel pulpitu świeciłby od pierwszego dnia listą kilkudziesięciu
    pozycji, których nikt nie ruszy, i przestałby cokolwiek znaczyć.

    Próg zapisujemy RAZ, przy pierwszym uruchomieniu po wdrożeniu (ON CONFLICT
    DO NOTHING) — migracje chodzą przy każdym starcie, a przesunięcie progu
    w przód wyciszyłoby dostawy, o które system MA się upominać.

    Świeża instalacja u nowego klienta progu nie potrzebuje, ale dostaje go
    tak samo: w pustej bazie nie ma czego wyciszać, a wpis nie szkodzi.
    """
    try:
        execute(
            "INSERT INTO app_settings (key, value) "
            "VALUES ('haccp_checks_from', to_jsonb(now()::text)) "
            "ON CONFLICT (key) DO NOTHING"
        )
        # Dostawy sprzed włączenia przyjęcia na magazynie nie mogą nagle mrugać na hali.
        execute(
            "INSERT INTO app_settings (key, value) "
            "VALUES ('przyjecie_hala_od', to_jsonb(now()::text)) "
            "ON CONFLICT (key) DO NOTHING"
        )
        logger.info("migrations.haccp_prog.done")
    except Exception as exc:
        logger.warning("migrations.haccp_prog.error", extra={"error": str(exc)})


def _backfill_order_line_positions() -> None:
    """Nadaje position pozycjom zamówień sprzed tej kolumny.

    Reguła jest ta sama co przy zapisie: pozycje jednej pary (RODZAJ,
    receptura) razem, w grupie wagi sztuki malejąco, grupy w kolejności
    pierwszego wpisania. Rodzaj wszedł do klucza 2026-09-09 — bez niego ta
    sama przyprawa na udzie i na indyku tworzyła JEDNĄ grupę i indyk wpadał
    między pozycje uda (POLAT/Z/2/09/26).

    Tuleja niestandardowa (70 cm i wyżej, np. METAL 80CM) idzie na koniec
    swojej receptury — tak samo jak przy zapisie.

    Kolejności wpisywania stare dokumenty nigdzie nie zapisały, więc bierzemy
    `ctid` — fizyczne miejsce wiersza, które w praktyce odpowiada kolejności
    wstawienia. To NIE jest gwarancja bazy, tylko najlepszy dostępny ślad:
    dzięki niemu grupa receptur zostaje tam, gdzie biuro widzi ją dziś,
    zamiast przeskoczyć na alfabetyczną.

    Rusza WYŁĄCZNIE zamówienia, w których wszystkie pozycje mają jeszcze 0 —
    dokument zapisany już nową ścieżką ma swoją kolejność i nie wolno jej
    nadpisać.
    """
    try:
        execute(
            r"""
            WITH kandydaci AS (
              SELECT order_id FROM client_order_lines
               GROUP BY order_id
              HAVING bool_and(COALESCE(position, 0) = 0)
            ),
            wpisane AS (
              SELECT l.id, l.order_id, l.product_type_id, l.recipe_id, l.kg_per_unit,
                     -- Tuleja 45-65 cm to standard; 70 i wyżej (METAL 80CM)
                     -- oraz brak rozmiaru spadają na koniec grupy.
                     CASE WHEN COALESCE(
                            (substring(upper(l.packaging_name) from '([0-9]+)\s*CM'))::int,
                            0) BETWEEN 45 AND 65
                          THEN 0 ELSE 1 END AS niestandard,
                     ROW_NUMBER() OVER (PARTITION BY l.order_id ORDER BY l.ctid) AS wpis
                FROM client_order_lines l
                JOIN kandydaci k ON k.order_id = l.order_id
            ),
            grupy AS (
              SELECT order_id, product_type_id, recipe_id, MIN(wpis) AS pierwsze
                FROM wpisane GROUP BY order_id, product_type_id, recipe_id
            ),
            ulozone AS (
              SELECT w.id,
                     ROW_NUMBER() OVER (
                       PARTITION BY w.order_id
                       ORDER BY g.pierwsze, w.niestandard, w.kg_per_unit DESC, w.wpis
                     ) - 1 AS poz
                FROM wpisane w
                JOIN grupy g
                  ON g.order_id = w.order_id
                 AND g.product_type_id IS NOT DISTINCT FROM w.product_type_id
                 AND g.recipe_id IS NOT DISTINCT FROM w.recipe_id
            )
            UPDATE client_order_lines l
               SET position = ulozone.poz
              FROM ulozone
             WHERE ulozone.id = l.id
            """
        )
        logger.info("migrations.backfill_order_line_positions.done")
    except Exception as exc:
        logger.warning(
            "migrations.backfill_order_line_positions.error", extra={"error": str(exc)}
        )


def _backfill_plan_line_position() -> None:
    """Nadaje position pozycjom planów sprzed tej kolumny.

    Kolejności wpisywania już nie odtworzymy — bierzemy stabilny zastępnik
    (id), żeby stare plany przynajmniej przestały skakać przy każdym
    odczycie. Nowe plany dostają position z kolejności formularza."""
    try:
        execute(
            """
            WITH ordered AS (
              SELECT id, ROW_NUMBER() OVER (PARTITION BY plan_id ORDER BY id) AS nr
              FROM production_plan_lines
              WHERE COALESCE(position, 0) = 0
            )
            UPDATE production_plan_lines l
            SET position = ordered.nr
            FROM ordered
            WHERE ordered.id = l.id
            """
        )
    except Exception as exc:
        logger.warning(
            "migrations.backfill_plan_line_position.error", extra={"error": str(exc)}
        )


def _backfill_mixing_session_lots() -> None:
    """Odtwarza rozbicie wsadów dla sesji masowania sprzed zapisu tabeli.

    Źródłem są RUCHY MAGAZYNOWE OUT mięsa — realne kilogramy zdjęte ze stanu
    w tej samej transakcji co sesja, nie ilości planowane. Ruchy układają się
    w czasie: ruchy powstają PO wpisie sesji (sesja jest zapisywana najpierw,
    potem zdejmowane jest mięso), więc ruch należy do OSTATNIEJ sesji
    zamkniętej nie później niż znacznik ruchu.

    STRAŻNIK: suma odtworzonych kg musi zgadzać się z `kg_meat` sesji (±0,05).
    Gdy się nie zgadza, sesji NIE dotykamy — karta pokaże wtedy uczciwą
    adnotację zamiast zmyślonego rozbicia.
    """
    from app.utils.ids import cuid
    try:
        orders = query_all(
            """
            SELECT DISTINCT s.order_id
            FROM mixing_sessions s
            WHERE NOT EXISTS (
                SELECT 1 FROM mixing_session_lots l WHERE l.session_id = s.id
            )
            """
        )
        odtworzone = pominiete = 0
        for o in orders:
            order_id = o["order_id"]
            sesje = query_all(
                "SELECT id, batch_no, kg_meat, completed_at FROM mixing_sessions "
                "WHERE order_id=%s ORDER BY completed_at, id",
                (order_id,),
            )
            ruchy = query_all(
                """
                SELECT sm.qty, sm.created_at, rb.internal_batch_no AS raw_no,
                       ms.id AS meat_stock_id
                FROM stock_movements sm
                JOIN meat_stock ms ON ms.id = sm.batch_id
                LEFT JOIN raw_batches rb ON rb.id = ms.raw_batch_id
                WHERE sm.source_type='mixing' AND sm.source_id=%s
                  AND sm.movement_type='OUT'
                ORDER BY sm.created_at, sm.id
                """,
                (order_id,),
            )
            if not sesje or not ruchy:
                continue
            # Przypisanie po czasie: ruch → pierwsza sesja zamknięta nie wcześniej
            przydzial = {s["id"]: [] for s in sesje}
            i = 0
            for r in ruchy:
                while (i + 1 < len(sesje)
                       and sesje[i + 1]["completed_at"] <= r["created_at"]):
                    i += 1
                przydzial[sesje[i]["id"]].append(r)
            for s in sesje:
                lots = przydzial.get(s["id"]) or []
                suma = sum(abs(float(l["qty"] or 0)) for l in lots)
                if not lots or abs(suma - float(s["kg_meat"] or 0)) > 0.05:
                    pominiete += 1
                    continue
                for l in lots:
                    execute(
                        "INSERT INTO mixing_session_lots "
                        "(id, session_id, meat_stock_id, raw_batch_no, kg) "
                        "VALUES (%s,%s,%s,%s,%s)",
                        (cuid(), s["id"], l["meat_stock_id"],
                         l.get("raw_no") or "", abs(float(l["qty"] or 0))),
                    )
                odtworzone += 1
        if odtworzone or pominiete:
            logger.info(
                "migrations.backfill_mixing_session_lots.done",
                extra={"sesji_odtworzonych": odtworzone, "sesji_pominietych": pominiete},
            )
    except Exception as exc:
        logger.warning(
            "migrations.backfill_mixing_session_lots.error", extra={"error": str(exc)}
        )


def _backfill_vehicle_loading_orders() -> None:
    """Przenosi TRWAJĄCE załadunki na wspólną listę pojazdu.

    Wdrożenie nie może zgubić auta, które stoi w rampie w połowie załadowane:
    do tej pory lista zamówień pojazdu żyła w `localStorage` telefonu, więc
    jedynym śladem po niej w bazie są palety już zeskanowane na to auto
    (`status='loaded'` + `loaded_vehicle_id`). Z nich ją odtwarzamy.

    Zamówienia wybranego, ale jeszcze NIEZESKANOWANEGO, nie da się odzyskać —
    nie istnieje nigdzie poza telefonem, który je wybrał. Magazynier dopisze
    je jednym dotknięciem, a od tej chwili zobaczą je wszyscy.

    ZAMKNIĘTE ZAMÓWIENIA POMIJAMY. Sprawdzone na produkcji 20.09.2026: cztery
    auta mają palety wiszące w `loaded` od 9–10 września, a wszystkie cztery
    zamówienia są już `done` — załadunku nigdy nie domknięto skanerem, bo
    dokumenty wystawiło biuro inną drogą. Bez tego filtra migracja wrzuciłaby
    magazynierom na ekran cztery zrealizowane zamówienia, czyli dokładnie ten
    śmieć, który ta zmiana ma usunąć.

    `ON CONFLICT DO NOTHING` — funkcja chodzi przy KAŻDYM starcie workera.
    """
    try:
        execute(
            """
            INSERT INTO vehicle_loading_orders (id, vehicle_id, order_id, position, created_by)
            SELECT md5(random()::text || clock_timestamp()::text),
                   p.loaded_vehicle_id,
                   p.order_id,
                   ROW_NUMBER() OVER (PARTITION BY p.loaded_vehicle_id
                                      ORDER BY MIN(p.loaded_at)) - 1,
                   'backfill'
              FROM order_pallets p
              JOIN vehicles v      ON v.id = p.loaded_vehicle_id
              JOIN client_orders o ON o.id = p.order_id
             WHERE p.status = 'loaded' AND p.loaded_vehicle_id IS NOT NULL
               AND o.status NOT IN ('done', 'cancelled')
             GROUP BY p.loaded_vehicle_id, p.order_id
            ON CONFLICT (vehicle_id, order_id) DO NOTHING
            """
        )
    except Exception as exc:  # pragma: no cover - log i idziemy dalej
        logger.warning("migrations.backfill_vehicle_loading_orders", extra={"error": str(exc)})


def _sekwencja_krotkich_kodow() -> None:
    """Numery krótkich kodów sztuk (26.12.2026, `utils/kod_krotki.py`)."""
    with transaction() as conn:
        cx_execute(conn, "CREATE SEQUENCE IF NOT EXISTS kod_sztuki_seq")


def _nazwy_klientow_wielkimi() -> None:
    """Nazwy klientów WIELKIMI literami w całej bazie (właściciel 22.12.2026).

    Rozrachunki, pokrycie zamówień i szablony etykiet dopasowują po nazwie,
    więc kartoteka i wszystkie kopie zmieniają się w JEDNEJ transakcji — sama
    kartoteka odcięłaby klientów od ich WZ i etykiet. Migawki wystawionych
    dokumentów (JSON w HDI, CMR, etykietach) zostają, jak je wystawiono.
    Chodzi przy każdym starcie; po pierwszym razie nie ma czego zmieniać.
    """
    kopie = [(t, "client_name") for t in (
        "client_orders", "finished_goods", "finished_units", "production_plan_lines", "stock_cartons",
        "cartons", "orphan_pallets", "dispatches", "cold_storage_weighings", "hdi_documents", "cmr_documents")]
    kopie += [("wz_documents", "buyer_name"), ("container_partners", "name"), ("recall_recipients", "name"),
              ("clients", "display_name"), ("clients", "dest_name"), ("clients", "name")]
    # `ß` zostaje bez względu na locale bazy — ta sama reguła co `nazwa_klienta`.
    def wielkie(k: str) -> str:
        return f"replace(upper({k}), 'ẞ', 'ß')"

    try:
        with transaction() as conn:
            cx_execute(conn, "SELECT pg_advisory_xact_lock(202612220001)")
            # Najpierw szablony: `client_id` bywa tam nazwą — rozpoznajemy ją po starej kartotece.
            cx_execute(conn, f"""
                UPDATE label_templates t SET client_id = {wielkie('t.client_id')}
                 WHERE t.client_id <> {wielkie('t.client_id')}
                   AND EXISTS (SELECT 1 FROM clients c WHERE t.client_id IN (c.name, c.display_name))
                   AND NOT EXISTS (SELECT 1 FROM label_templates x
                                    WHERE x.client_id = {wielkie('t.client_id')} AND x.recipe_id = t.recipe_id)""")
            for tabela, kolumna in kopie:
                cx_execute(conn, f"UPDATE {tabela} SET {kolumna} = {wielkie(kolumna)} "
                                 f"WHERE {kolumna} <> {wielkie(kolumna)}")
    except Exception as exc:  # pragma: no cover - log i idziemy dalej
        logger.warning("migrations.nazwy_klientow_wielkimi", extra={"error": str(exc)})
