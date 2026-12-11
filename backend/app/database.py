from __future__ import annotations

from sqlalchemy import create_engine, text
from sqlalchemy.orm import declarative_base, sessionmaker

from app.config import settings


def _normalize_database_url(raw_url: str) -> str:
    url = (raw_url or "").strip()
    # Neon, Supabase, Heroku & Render sometimes emit legacy `postgres://` scheme; SQLAlchemy 2.x requires `postgresql://`
    if url.startswith("postgres://"):
        url = "postgresql://" + url[len("postgres://") :]
    # If SQLAlchemy dialect specifies `postgresql+psycopg://` (Neon's SQLAlchemy snippet), fall back cleanly to
    # psycopg2 if psycopg v3 isn't installed in the environment.
    if url.startswith("postgresql+psycopg://"):
        try:
            import psycopg  # noqa: F401
        except ImportError:
            url = "postgresql+psycopg2://" + url[len("postgresql+psycopg://") :]
    return url


EFFECTIVE_DATABASE_URL = _normalize_database_url(settings.database_url)
IS_SQLITE = EFFECTIVE_DATABASE_URL.startswith("sqlite")


def database_engine_kind() -> str:
    if IS_SQLITE:
        return "sqlite"
    if EFFECTIVE_DATABASE_URL.startswith("postgresql"):
        return "postgresql"
    return "other"


if IS_SQLITE:
    engine = create_engine(
        EFFECTIVE_DATABASE_URL,
        connect_args={"check_same_thread": False},
        future=True,
    )
else:
    # Serverless Postgres (Neon / Supabase) closes idle TLS sockets; pre_ping + recycle prevents stale EOF errors
    engine = create_engine(
        EFFECTIVE_DATABASE_URL,
        pool_pre_ping=True,
        pool_recycle=240,
        pool_size=5,
        max_overflow=10,
        future=True,
    )

SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine, future=True)
Base = declarative_base()


def ensure_schema_columns() -> None:
    """Safe additive column migrations for both SQLite and PostgreSQL databases."""
    migrations = {
        "purchase_orders": [
            ("document_type", "VARCHAR(40) DEFAULT 'commercial_po'"),
            ("is_rfq", "BOOLEAN DEFAULT FALSE NOT NULL" if not IS_SQLITE else "BOOLEAN DEFAULT 0 NOT NULL"),
            ("order_phase", "VARCHAR(80) DEFAULT ''"),
        ],
        "styles": [
            ("document_type", "VARCHAR(40) DEFAULT 'commercial_po'"),
            ("is_rfq", "BOOLEAN DEFAULT FALSE NOT NULL" if not IS_SQLITE else "BOOLEAN DEFAULT 0 NOT NULL"),
            ("spec_status", "VARCHAR(40) DEFAULT 'complete'"),
            ("sample_size", "VARCHAR(80) DEFAULT ''"),
            ("photo_size", "VARCHAR(60) DEFAULT ''"),
            ("components_json", "TEXT DEFAULT '[]'"),
            ("trims_bom_json", "TEXT DEFAULT '[]'"),
            ("compliance_checklist_json", "TEXT DEFAULT '[]'"),
            ("artwork_specs_json", "TEXT DEFAULT '[]'"),
            ("revision_comments_json", "TEXT DEFAULT '[]'"),
            ("size_spec_chart_json", "TEXT DEFAULT '[]'"),
            ("packaging_notes", "TEXT DEFAULT ''"),
            ("shared_fabric_ref", "VARCHAR(180) DEFAULT ''"),
            ("requested_shipment_window", "VARCHAR(100) DEFAULT ''"),
            ("requested_extension_days", "INTEGER"),
            ("factory_schedule_json", "TEXT DEFAULT '{}'"),
        ],
        "checkpoints": [
            ("round_log_json", "TEXT DEFAULT '[]'"),
        ],
    }
    with engine.begin() as conn:
        if IS_SQLITE:
            for table, cols in migrations.items():
                existing_rows = conn.execute(text(f"PRAGMA table_info({table})")).fetchall()
                if not existing_rows:
                    continue
                existing = {r[1] for r in existing_rows}
                for col_name, col_ddl in cols:
                    if col_name not in existing:
                        conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {col_name} {col_ddl}"))
        else:
            for table, cols in migrations.items():
                for col_name, col_ddl in cols:
                    conn.execute(text(f"ALTER TABLE {table} ADD COLUMN IF NOT EXISTS {col_name} {col_ddl}"))


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
