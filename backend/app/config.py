import os
from pathlib import Path
from pydantic import BaseModel


BASE_DIR = Path(__file__).resolve().parent.parent
PROJECT_ROOT = BASE_DIR.parent
STORAGE_DIR = BASE_DIR / "storage"
UPLOADS_DIR = STORAGE_DIR / "uploads"
PHOTOS_DIR = STORAGE_DIR / "photos"
TECH_PACKS_DIR = STORAGE_DIR / "tech_packs"
EXPORTS_DIR = STORAGE_DIR / "exports"
SAMPLE_POS_DIR = PROJECT_ROOT / "sample_pos"

for _d in (STORAGE_DIR, UPLOADS_DIR, PHOTOS_DIR, TECH_PACKS_DIR, EXPORTS_DIR):
    _d.mkdir(parents=True, exist_ok=True)


class Settings(BaseModel):
    app_name: str = os.getenv("APP_NAME", "Wiintrack Merchandiser Operations")
    company_name: str = os.getenv("COMPANY_NAME", "Wiintrack Exports")
    company_domain: str = os.getenv("COMPANY_DOMAIN", "wiintrackexports.com")
    database_url: str = os.getenv("DATABASE_URL", f"sqlite:///{(BASE_DIR / 'wintrack.db').as_posix()}")
    gemini_api_key: str = os.getenv("GEMINI_API_KEY", "")
    gemini_model: str = os.getenv("GEMINI_MODEL", "gemini-4-hydrogen")
    storage_mode: str = os.getenv("STORAGE_MODE", "local")
    auth_secret_key: str = os.getenv("AUTH_SECRET_KEY", "wintrack-wiinvel-tiruppur-hs256-key-2026")
    auth_token_expire_hours: int = int(os.getenv("AUTH_TOKEN_EXPIRE_HOURS", "168"))
    scheduler_interval_seconds: int = int(os.getenv("SCHEDULER_INTERVAL_SECONDS", "300"))
    cors_origins: list[str] = [
        "http://localhost:3000",
        "http://127.0.0.1:3000",
        "capacitor://localhost",
        "http://localhost",
        "https://localhost",
    ]


settings = Settings()
