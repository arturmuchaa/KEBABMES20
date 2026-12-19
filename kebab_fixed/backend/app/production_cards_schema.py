"""Karta realizacji produkcji PK (oPRP 2.5.1) — ewidencja zużycia dostaw DF.

Tylko DDL addytywne (`IF NOT EXISTS`), bo migracje chodzą przy każdym
starcie workera. Ewidencja zapisuje, KTÓRA dostawa przypraw/opakowań poszła
do której produkcji. Nie jest drugim magazynem: stanów (`ingredient_stock`,
`packaging`) nie dotyka — zdejmują je inne miejsca.

Treść historii karty (migawka przy każdym zatwierdzeniu, powód poprawki)
trzymamy w `production_card_revisions`, bo `audit_log` zapisuje tylko ścieżkę
żądania, a kontrola pyta „co było przed poprawką".
"""

DDL = [
    "ALTER TABLE production_cards ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'szkic'",
    "ALTER TABLE production_cards ADD COLUMN IF NOT EXISTS confirmed_at TIMESTAMPTZ",
    "ALTER TABLE production_cards ADD COLUMN IF NOT EXISTS confirmed_by TEXT",
    "ALTER TABLE production_cards ADD COLUMN IF NOT EXISTS freeze_temp_c NUMERIC(5,1)",
    "ALTER TABLE production_cards ADD COLUMN IF NOT EXISTS freeze_hours NUMERIC(5,1)",
    "ALTER TABLE production_cards ADD COLUMN IF NOT EXISTS organoleptic TEXT",
    "ALTER TABLE production_cards ADD COLUMN IF NOT EXISTS organoleptic_note TEXT",
    "ALTER TABLE production_cards ADD COLUMN IF NOT EXISTS loss_kg NUMERIC(10,1)",
    "ALTER TABLE production_cards ADD COLUMN IF NOT EXISTS notes TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE production_cards ADD COLUMN IF NOT EXISTS done_by TEXT",
    "ALTER TABLE production_cards ADD COLUMN IF NOT EXISTS revision INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE production_cards ADD COLUMN IF NOT EXISTS meat_split JSONB NOT NULL DEFAULT '{}'::jsonb",
    "ALTER TABLE production_cards ADD COLUMN IF NOT EXISTS snapshot JSONB",
    "ALTER TABLE production_cards ADD COLUMN IF NOT EXISTS confirm_note TEXT",
    """CREATE TABLE IF NOT EXISTS production_card_items (
        id         TEXT PRIMARY KEY,
        card_id    TEXT NOT NULL REFERENCES production_cards(id) ON DELETE CASCADE,
        kind       TEXT NOT NULL CHECK (kind IN ('przyprawa','opakowanie')),
        item_ref   TEXT NOT NULL,
        name       TEXT NOT NULL,
        unit       TEXT NOT NULL,
        qty_needed NUMERIC(12,3) NOT NULL,
        source     TEXT NOT NULL CHECK (source IN ('receptura','sztuki','reczne')),
        seq        INTEGER NOT NULL DEFAULT 0
    )""",
    "CREATE INDEX IF NOT EXISTS idx_pci_card ON production_card_items(card_id)",
    """CREATE TABLE IF NOT EXISTS production_card_allocations (
        id                TEXT PRIMARY KEY,
        item_id           TEXT NOT NULL REFERENCES production_card_items(id) ON DELETE CASCADE,
        lot_kind          TEXT NOT NULL CHECK (lot_kind IN ('ingredient_stock','reception_packaging','reczna')),
        lot_ref           TEXT,
        df_no             TEXT NOT NULL,
        supplier_batch_no TEXT,
        expiry_date       DATE,
        qty               NUMERIC(12,3) NOT NULL CHECK (qty > 0),
        status            TEXT NOT NULL CHECK (status IN ('podpowiedz','zatwierdzona')),
        chosen_by         TEXT NOT NULL DEFAULT 'fifo',
        created_at        TIMESTAMPTZ DEFAULT now()
    )""",
    "CREATE INDEX IF NOT EXISTS idx_pca_item ON production_card_allocations(item_id)",
    "CREATE INDEX IF NOT EXISTS idx_pca_lot ON production_card_allocations(lot_kind, lot_ref) "
    "WHERE status = 'zatwierdzona'",
    """CREATE TABLE IF NOT EXISTS production_card_revisions (
        id         BIGSERIAL PRIMARY KEY,
        card_id    TEXT NOT NULL,
        revision   INTEGER NOT NULL,
        action     TEXT NOT NULL CHECK (action IN ('zatwierdzenie','poprawka')),
        reason     TEXT,
        by_subject TEXT,
        at         TIMESTAMPTZ NOT NULL DEFAULT now(),
        snapshot   JSONB NOT NULL,
        UNIQUE (card_id, revision, action)
    )""",
    """CREATE TABLE IF NOT EXISTS production_card_opening (
        lot_kind  TEXT NOT NULL,
        lot_ref   TEXT NOT NULL,
        remaining NUMERIC(12,3) NOT NULL,
        set_by    TEXT,
        set_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY (lot_kind, lot_ref)
    )""",
]
