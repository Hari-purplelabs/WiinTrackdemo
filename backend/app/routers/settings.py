from __future__ import annotations

import json
from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from sqlalchemy.orm import Session

from app.config import (
    SUPPORTED_GEMINI_MODELS,
    get_effective_gemini_config,
    mask_secret,
    normalize_gemini_model,
    set_runtime_gemini_override,
)
from app.database import get_db
from app.models import AppSettings, User
from app.schemas import GeminiTestRequest, ImapTestRequest, SettingsUpdateRequest
from app.services.ai_provider import provider_catalog
from app.services.auth import get_current_user, require_owner
from app.services.email_watcher import poll_inbox_once, test_imap_connection
from app.services.scheduler import scheduler
from app.services.storage import save_checkpoint_photo

router = APIRouter(prefix="/api/settings", tags=["settings"])


def sync_gemini_override_from_cfg(cfg: AppSettings) -> None:
    """Hydrates in-memory runtime Gemini settings from AppSettings.integrations_json."""
    try:
        integ = json.loads(cfg.integrations_json or "{}")
    except Exception:
        integ = {}
    set_runtime_gemini_override(
        api_key=str(integ.get("gemini_api_key") or ""),
        model=str(integ.get("gemini_model") or ""),
    )


def _serialize_settings(cfg: AppSettings):
    sync_gemini_override_from_cfg(cfg)
    raw_integ = json.loads(cfg.integrations_json or "{}")
    safe_integ = {k: v for k, v in raw_integ.items() if k != "gemini_api_key"}
    eff_key, eff_model, eff_source = get_effective_gemini_config()
    safe_integ["gemini_model"] = eff_model
    safe_integ["gemini_configured"] = bool(eff_key)
    safe_integ["gemini_key_masked"] = mask_secret(eff_key)
    safe_integ["gemini_source"] = eff_source
    if "style_risk_row_tints" not in safe_integ:
        safe_integ["style_risk_row_tints"] = False
    if "monthly_capacity_pcs" not in safe_integ:
        safe_integ["monthly_capacity_pcs"] = 500000
    if "jarvis_retention_days" not in safe_integ:
        safe_integ["jarvis_retention_days"] = 30
    if "ai_provider" not in safe_integ:
        safe_integ["ai_provider"] = "gemini"

    return {
        "company_name": cfg.company_name,
        "company_domain": cfg.company_domain,
        "app_push_hours": cfg.app_push_hours,
        "whatsapp_reminder_hours": cfg.whatsapp_reminder_hours,
        "overdue_wa_email_hours": cfg.overdue_wa_email_hours,
        "voice_call_hours": cfg.voice_call_hours,
        "silent_risk_warning_hours": cfg.silent_risk_warning_hours,
        "external_followup_hours": cfg.external_followup_hours,
        "owner_instant_critical": cfg.owner_instant_critical,
        "owner_notify_on_completion": cfg.owner_notify_on_completion,
        "owner_digest_times": cfg.owner_digest_times,
        "morning_brief_time": cfg.morning_brief_time,
        "mandatory_photo_checkpoints": cfg.mandatory_photo_checkpoints,
        "live_camera_only": cfg.live_camera_only,
        "scheduler_enabled": cfg.scheduler_enabled,
        "fx_usd_inr": cfg.fx_usd_inr,
        "fx_eur_inr": cfg.fx_eur_inr,
        "fx_gbp_inr": cfg.fx_gbp_inr,
        "custom_checkpoints": json.loads(cfg.custom_checkpoints_json or "[]"),
        "vendor_categories": json.loads(
            cfg.vendor_categories_json
            or '["Knitting","Dyeing","Printing","Embroidery","Compacting/Finishing","Washing","Trims & Labels","Testing Labs","Courier"]'
        ),
        "integrations": safe_integ,
        "gemini_models": SUPPORTED_GEMINI_MODELS,
        "ai_providers": provider_catalog(),
        "scheduler": scheduler.status(),
    }


@router.get("")
def get_settings(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    cfg = db.query(AppSettings).first()
    if not cfg:
        cfg = AppSettings(id=1)
        db.add(cfg)
        db.commit()
        db.refresh(cfg)
    return _serialize_settings(cfg)


@router.patch("")
def update_settings(
    payload: SettingsUpdateRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_owner),
):
    cfg = db.query(AppSettings).first()
    if not cfg:
        cfg = AppSettings(id=1)
        db.add(cfg)
        db.flush()

    data = payload.model_dump(exclude_unset=True)
    if "custom_checkpoints" in data:
        cfg.custom_checkpoints_json = json.dumps(data.pop("custom_checkpoints"))
    if "vendor_categories" in data:
        cfg.vendor_categories_json = json.dumps(data.pop("vendor_categories"))
    if "integrations" in data:
        existing = json.loads(cfg.integrations_json or "{}")
        incoming = dict(data.pop("integrations") or {})
        # Strip read-only computed fields sent back by frontend
        for readonly_k in ("gemini_configured", "gemini_key_masked", "gemini_source"):
            incoming.pop(readonly_k, None)
        clear_key = bool(incoming.pop("clear_gemini_api_key", False))
        new_key = incoming.pop("gemini_api_key", None)
        if clear_key:
            existing.pop("gemini_api_key", None)
        elif isinstance(new_key, str) and new_key.strip() and "•" not in new_key:
            existing["gemini_api_key"] = new_key.strip()
        if "gemini_model" in incoming:
            incoming["gemini_model"] = normalize_gemini_model(str(incoming["gemini_model"] or ""))
        existing.update(incoming)
        cfg.integrations_json = json.dumps(existing)
    for k, v in data.items():
        setattr(cfg, k, v)
    db.commit()
    db.refresh(cfg)
    return _serialize_settings(cfg)


@router.post("/wallpaper")
async def upload_theme_wallpaper(
    file: UploadFile = File(...),
    current_user: User = Depends(require_owner),
):
    """Uploads a custom CEO workspace wallpaper image to Cloudflare R2 / persistent media."""
    data = await file.read()
    if not data:
        raise HTTPException(status_code=400, detail="Empty file")
    if len(data) > 10 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="Wallpaper image must be 10 MB or smaller")
    ctype = (file.content_type or "image/jpeg").lower()
    if not ctype.startswith("image/"):
        raise HTTPException(status_code=422, detail="Please upload an image file (JPG, PNG, or WebP)")
    _, public_url = save_checkpoint_photo(data, f"wallpaper_{file.filename or 'backdrop.jpg'}", ctype)
    return {"url": public_url, "filename": file.filename or "wallpaper"}


@router.post("/test-gemini")
def api_test_gemini(
    payload: GeminiTestRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_owner),
):
    """Verifies a Gemini API key live using the current google-genai Interactions API."""
    cfg = db.query(AppSettings).first()
    if cfg:
        sync_gemini_override_from_cfg(cfg)
    eff_key, eff_model, _ = get_effective_gemini_config()
    test_key = (payload.api_key or "").strip()
    if not test_key or "•" in test_key:
        test_key = eff_key
    test_model = normalize_gemini_model(payload.model or eff_model)

    if not test_key:
        return {
            "ok": False,
            "model": test_model,
            "message": "No Gemini API key entered yet. Paste your key from Google AI Studio (aistudio.google.com/apikey) and click Test.",
        }

    try:
        from google import genai  # type: ignore

        client = genai.Client(api_key=test_key)
        interaction = client.interactions.create(
            model=test_model,
            input="Reply with the single word OK.",
            store=False,
        )
        reply_text = (interaction.output_text or "").strip()
        return {
            "ok": True,
            "model": test_model,
            "reply": reply_text[:60],
            "message": f"Connected to {test_model} — Gemini Vision OCR is live and ready to extract print dimensions & placements!",
        }
    except Exception as exc:
        err = str(exc)
        low = err.lower()
        if "api_key_invalid" in low or "api key not valid" in low or "401" in low or "403" in low:
            msg = "Invalid Gemini API key. Double-check the key copied from Google AI Studio."
        elif "429" in low or "quota" in low or "resource_exhausted" in low:
            msg = f"Gemini API key is valid, but quota/rate limit was hit on {test_model}: {err[:160]}"
        elif "404" in low or "not found" in low:
            msg = f"Model '{test_model}' is not available on this API key yet — try switching model to Gemini 3.5 Flash-Lite or Gemini 4 Hydrogen."
        else:
            msg = f"Could not reach Gemini API ({type(exc).__name__}): {err[:180]}"
        return {"ok": False, "model": test_model, "message": msg}


@router.post("/test-imap")
def api_test_imap(
    payload: ImapTestRequest,
    current_user: User = Depends(require_owner),
):
    return test_imap_connection(payload.imap_host, payload.imap_port, payload.email_username, payload.email_password)


@router.post("/poll-inbox")
def api_poll_inbox(
    db: Session = Depends(get_db),
    current_user: User = Depends(require_owner),
):
    return poll_inbox_once(db)
