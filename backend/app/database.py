from sqlalchemy import create_engine, text
from sqlalchemy.orm import declarative_base, sessionmaker

from app.config import settings

connect_args = {"check_same_thread": False} if settings.database_url.startswith("sqlite") else {}
engine = create_engine(settings.database_url, connect_args=connect_args, future=True)
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine, future=True)
Base = declarative_base()


def ensure_schema_columns() -> None:
    """Safe additive SQLite column migration for existing databases."""
    if not settings.database_url.startswith("sqlite"):
        return
    migrations = {
        "purchase_orders": [
            ("document_type", "VARCHAR(40) DEFAULT 'commercial_po'"),
            ("is_rfq", "BOOLEAN DEFAULT 0 NOT NULL"),
            ("order_phase", "VARCHAR(80) DEFAULT ''"),
        ],
        "styles": [
            ("document_type", "VARCHAR(40) DEFAULT 'commercial_po'"),
            ("is_rfq", "BOOLEAN DEFAULT 0 NOT NULL"),
            ("spec_status", "VARCHAR(40) DEFAULT 'complete'"),
            ("sample_size", "VARCHAR(80) DEFAULT ''"),
            ("photo_size", "VARCHAR(60) DEFAULT ''"),
            ("components_json", "TEXT DEFAULT '[]'"),
            ("trims_bom_json", "TEXT DEFAULT '[]'"),
            ("compliance_checklist_json", "TEXT DEFAULT '[]'"),
            ("artwork_specs_json", "TEXT DEFAULT '[]'"),
            ("revision_comments_json", "TEXT DEFAULT '[]'"),
        ],
    }
    with engine.begin() as conn:
        for table, cols in migrations.items():
            existing_rows = conn.execute(text(f"PRAGMA table_info({table})")).fetchall()
            if not existing_rows:
                continue
            existing = {r[1] for r in existing_rows}
            for col_name, col_ddl in cols:
                if col_name not in existing:
                    conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {col_name} {col_ddl}"))


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
