import os
from pathlib import Path
from typing import Dict, Optional, Tuple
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


def _load_dotenv_file(env_path: Path) -> None:
    """Lightweight .env loader (does not overwrite existing OS environment variables)."""
    if not env_path.is_file():
        return
    try:
        for raw_line in env_path.read_text(encoding="utf-8").splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            key = k.strip()
            val = v.strip().strip('"').strip("'")
            if key and key not in os.environ:
                os.environ[key] = val
    except Exception:
        pass


_load_dotenv_file(BASE_DIR / ".env.local")
_load_dotenv_file(BASE_DIR / ".env")
_load_dotenv_file(PROJECT_ROOT / ".env.local")
_load_dotenv_file(PROJECT_ROOT / ".env")


SUPPORTED_GEMINI_MODELS = [
    {
        "id": "gemini-4-hydrogen",
        "label": "Gemini 4 Hydrogen (Recommended)",
        "description": "Fast, high-accuracy multimodal Vision OCR for print dimensions, placements & tech pack diagrams.",
    },
    {
        "id": "gemini-4-neon",
        "label": "Gemini 4 Neon (Frontier Intelligence)",
        "description": "Frontier-level intelligence for complex multi-style tech packs, dense stitch callouts & compliance clauses.",
    },
    {
        "id": "gemini-3.8-flash",
        "label": "Gemini 3.8 Flash (Most Intelligent Flash)",
        "description": "Most intelligent Flash model — high precision on technical measurements at fast Flash speed.",
    },
    {
        "id": "gemini-3.5-flash-lite",
        "label": "Gemini 3.5 Flash-Lite (Lowest Cost)",
        "description": "Ultra-fast, lowest-cost Vision OCR for high-volume daily tech pack uploads.",
    },
]

_DEPRECATED_MODEL_PREFIXES = ("gemini-2.5", "gemini-2.0", "gemini-1.5", "gemini-1.0", "gemini-pro")


def normalize_gemini_model(model_name: Optional[str]) -> str:
    m = (model_name or "").strip()
    if not m:
        return "gemini-4-hydrogen"
    low = m.lower()
    if low == "gemini-4-argon":
        return "gemini-4-neon"
    if any(low.startswith(p) for p in _DEPRECATED_MODEL_PREFIXES):
        return "gemini-4-hydrogen"
    return m


class Settings(BaseModel):
    app_name: str = os.getenv("APP_NAME", "Wiintrack Merchandiser Operations")
    company_name: str = os.getenv("COMPANY_NAME", "Wiintrack Exports")
    company_domain: str = os.getenv("COMPANY_DOMAIN", "wiintrackexports.com")
    database_url: str = os.getenv("DATABASE_URL", f"sqlite:///{(BASE_DIR / 'wintrack.db').as_posix()}")
    gemini_api_key: str = os.getenv("GEMINI_API_KEY", "").strip()
    gemini_model: str = normalize_gemini_model(os.getenv("GEMINI_MODEL", "gemini-4-hydrogen"))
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

# Runtime override populated from Owner Settings (AppSettings.integrations_json)
_runtime_gemini_override: Dict[str, str] = {
    "api_key": "",
    "model": "",
}


def set_runtime_gemini_override(api_key: Optional[str] = None, model: Optional[str] = None) -> None:
    if api_key is not None:
        _runtime_gemini_override["api_key"] = api_key.strip()
    if model is not None:
        _runtime_gemini_override["model"] = normalize_gemini_model(model) if model.strip() else ""


def get_effective_gemini_config() -> Tuple[str, str, str]:
    """
    Returns (api_key, model, source) where source is 'settings' | 'environment' | 'none'.
    Priority: Owner Settings DB key > OS env / .env GEMINI_API_KEY.
    """
    model = normalize_gemini_model(_runtime_gemini_override.get("model") or os.getenv("GEMINI_MODEL") or settings.gemini_model)
    settings_key = (_runtime_gemini_override.get("api_key") or "").strip()
    if settings_key:
        return settings_key, model, "settings"
    env_key = (os.getenv("GEMINI_API_KEY") or settings.gemini_api_key or "").strip()
    if env_key:
        return env_key, model, "environment"
    return "", model, "none"


def get_effective_gemini_api_key() -> str:
    return get_effective_gemini_config()[0]


def get_effective_gemini_model() -> str:
    return get_effective_gemini_config()[1]


def mask_secret(secret: str) -> str:
    s = (secret or "").strip()
    if not s:
        return ""
    if len(s) <= 8:
        return "•" * len(s)
    return f"{s[:4]}{'•' * 8}{s[-4:]}"
