from __future__ import annotations

import json
from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.database import get_db
from app.models import AppSettings, User
from app.schemas import ImapTestRequest, SettingsUpdateRequest
from app.services.auth import get_current_user, require_owner
from app.services.email_watcher import poll_inbox_once, test_imap_connection
from app.services.scheduler import scheduler

router = APIRouter(prefix="/api/settings", tags=["settings"])


def _serialize_settings(cfg: AppSettings):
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
        "integrations": json.loads(cfg.integrations_json or "{}"),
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
        existing.update(data.pop("integrations"))
        cfg.integrations_json = json.dumps(existing)
    for k, v in data.items():
        setattr(cfg, k, v)
    db.commit()
    db.refresh(cfg)
    return _serialize_settings(cfg)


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
