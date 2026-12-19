"""Wycofanie z rynku i test wycofania (oPRP 2.7) — DDL addytywne.

Spraw i odbiorców nie usuwamy (zapisy min. 5 lat); chronologia w `recall_events`.
"""

DDL = [
    """CREATE TABLE IF NOT EXISTS recall_cases (
        id                 TEXT PRIMARY KEY,
        number             TEXT NOT NULL UNIQUE,
        kind               TEXT NOT NULL CHECK (kind IN ('wycofanie','test')),
        status             TEXT NOT NULL DEFAULT 'otwarta' CHECK (status IN ('otwarta','zakonczona')),
        start_typ          TEXT NOT NULL,
        start_klucz        TEXT NOT NULL,
        snapshot           JSONB NOT NULL,
        product_name       TEXT,
        packaging          TEXT,
        tps                TEXT,
        reason_kind        TEXT,
        reason_text        TEXT NOT NULL DEFAULT '',
        initiator          TEXT,
        scope              TEXT,
        responsible        TEXT,
        phone_24h          TEXT,
        plw_notified_at    TIMESTAMPTZ,
        plw_notes          TEXT NOT NULL DEFAULT '',
        plant_blocked_szt  INTEGER NOT NULL DEFAULT 0 CHECK (plant_blocked_szt >= 0),
        plant_utilized_szt INTEGER NOT NULL DEFAULT 0 CHECK (plant_utilized_szt >= 0),
        cause_analysis     TEXT NOT NULL DEFAULT '',
        preventive_actions TEXT NOT NULL DEFAULT '',
        assessment         TEXT NOT NULL DEFAULT '',
        close_note         TEXT,
        started_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
        closed_at          TIMESTAMPTZ,
        created_by         TEXT
    )""",
    """CREATE TABLE IF NOT EXISTS recall_recipients (
        id                TEXT PRIMARY KEY,
        case_id           TEXT NOT NULL REFERENCES recall_cases(id),
        client_id         TEXT,
        name              TEXT NOT NULL,
        address           TEXT,
        phone             TEXT,
        email             TEXT,
        contact           TEXT,
        shipped_szt       INTEGER NOT NULL DEFAULT 0,
        shipped_kg        NUMERIC(12,1) NOT NULL DEFAULT 0,
        documents         JSONB NOT NULL DEFAULT '[]'::jsonb,
        bez_hdi           BOOLEAN NOT NULL DEFAULT false,
        notified_at       TIMESTAMPTZ,
        notified_how      TEXT,
        confirmed_at      TIMESTAMPTZ,
        confirmed_by      TEXT,
        reported_szt      INTEGER CHECK (reported_szt >= 0),
        returned_szt      INTEGER NOT NULL DEFAULT 0 CHECK (returned_szt >= 0),
        utilized_szt      INTEGER NOT NULL DEFAULT 0 CHECK (utilized_szt >= 0),
        unrecoverable_szt INTEGER NOT NULL DEFAULT 0 CHECK (unrecoverable_szt >= 0),
        notes             TEXT NOT NULL DEFAULT '',
        seq               INTEGER NOT NULL DEFAULT 0
    )""",
    "CREATE INDEX IF NOT EXISTS idx_recall_recipients_case ON recall_recipients(case_id)",
    """CREATE TABLE IF NOT EXISTS recall_events (
        id         BIGSERIAL PRIMARY KEY,
        case_id    TEXT NOT NULL REFERENCES recall_cases(id),
        at         TIMESTAMPTZ NOT NULL DEFAULT now(),
        by_subject TEXT,
        text       TEXT NOT NULL
    )""",
    "CREATE INDEX IF NOT EXISTS idx_recall_events_case ON recall_events(case_id, at)",
]
