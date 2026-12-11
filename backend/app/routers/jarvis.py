"""
Jarvis CEO-Only Executive Assistant Router (/api/jarvis/*).
Strictly restricted to `require_owner` (CEO / Owner only).
"""

from __future__ import annotations

import json
from typing import Any, Dict, Optional

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session, selectinload

from app.database import get_db
from app.models import JarvisMemory, JarvisMessage, JarvisSession, ScheduledMeeting, User
from app.services.auth import require_owner
from app.services.escalation_engine import record_notification
from app.services.jarvis_engine import (
    build_meeting_ics,
    chat_with_jarvis,
    compute_jarvis_radar,
    execute_jarvis_action,
    serialize_jarvis_message,
    serialize_meeting,
    synthesize_jarvis_speech,
)

router = APIRouter(prefix="/api/jarvis", tags=["jarvis"])


class JarvisChatRequest(BaseModel):
    message: str = Field(..., min_length=1, max_length=4000)
    session_id: Optional[int] = None


class JarvisActionExecuteRequest(BaseModel):
    message_id: Optional[int] = None
    action_id: Optional[str] = None
    action_type: str
    payload: Dict[str, Any] = Field(default_factory=dict)


class JarvisMemoryCreateRequest(BaseModel):
    content: str = Field(..., min_length=2, max_length=500)
    category: str = "standing_rule"


class JarvisSpeakRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=2500)


@router.get("/radar")
def jarvis_radar(
    db: Session = Depends(get_db),
    current_user: User = Depends(require_owner),
):
    """Zero-token proactive shipment threat, team bottleneck, and vendor delay radar (CEO only)."""
    return compute_jarvis_radar(db, current_user.id)


@router.get("/sessions")
def list_jarvis_sessions(
    db: Session = Depends(get_db),
    current_user: User = Depends(require_owner),
):
    sessions = (
        db.query(JarvisSession)
        .filter(JarvisSession.owner_id == current_user.id)
        .order_by(JarvisSession.updated_at.desc())
        .limit(20)
        .all()
    )
    return {
        "sessions": [
            {
                "id": s.id,
                "title": s.title,
                "model_used": s.model_used,
                "updated_at": s.updated_at.isoformat() if s.updated_at else None,
            }
            for s in sessions
        ]
    }


@router.get("/sessions/{session_id}")
def get_jarvis_session(
    session_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_owner),
):
    s = (
        db.query(JarvisSession)
        .options(selectinload(JarvisSession.messages))
        .filter(JarvisSession.id == session_id, JarvisSession.owner_id == current_user.id)
        .first()
    )
    if not s:
        raise HTTPException(status_code=404, detail="Jarvis session not found")
    return {
        "id": s.id,
        "title": s.title,
        "model_used": s.model_used,
        "messages": [serialize_jarvis_message(m) for m in s.messages],
    }


@router.delete("/sessions/{session_id}")
def delete_jarvis_session(
    session_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_owner),
):
    s = db.query(JarvisSession).filter(JarvisSession.id == session_id, JarvisSession.owner_id == current_user.id).first()
    if not s:
        raise HTTPException(status_code=404, detail="Jarvis session not found")
    db.delete(s)
    db.commit()
    return {"deleted": True, "id": session_id}


@router.post("/chat")
def jarvis_chat(
    payload: JarvisChatRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_owner),
):
    try:
        return chat_with_jarvis(db, current_user, payload.message, session_id=payload.session_id)
    except ValueError as ve:
        raise HTTPException(status_code=422, detail=str(ve))
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Jarvis error: {exc}")


@router.post("/actions/execute")
def jarvis_execute_action(
    payload: JarvisActionExecuteRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_owner),
):
    """Executes a CEO-confirmed 1-tap Jarvis action card and updates the persisted chat message status."""
    result = execute_jarvis_action(db, current_user, payload.action_type, payload.payload)
    if payload.message_id and payload.action_id:
        msg = db.query(JarvisMessage).filter(JarvisMessage.id == payload.message_id).first()
        if msg:
            actions = json.loads(msg.proposed_actions_json or "[]")
            for act in actions:
                if act.get("id") == payload.action_id:
                    act["status"] = "executed" if result.get("ok") else "failed"
                    act["result"] = result
            msg.proposed_actions_json = json.dumps(actions)
            db.commit()
    return result


@router.post("/speak")
def jarvis_speak(
    payload: JarvisSpeakRequest,
    current_user: User = Depends(require_owner),
):
    """Synthesizes natural executive Jarvis voice reply (WAV) via Gemini 3.8 Flash-Lite TTS."""
    try:
        wav_bytes, mime = synthesize_jarvis_speech(payload.text)
        return Response(content=wav_bytes, media_type=mime)
    except ValueError as ve:
        raise HTTPException(status_code=400, detail=str(ve))
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"TTS synthesis unavailable: {exc}")


@router.get("/memories")
def list_jarvis_memories(
    db: Session = Depends(get_db),
    current_user: User = Depends(require_owner),
):
    mems = (
        db.query(JarvisMemory)
        .filter(JarvisMemory.owner_id == current_user.id, JarvisMemory.active == True)
        .order_by(JarvisMemory.created_at.desc())
        .all()
    )
    return {
        "memories": [
            {
                "id": m.id,
                "category": m.category,
                "content": m.content,
                "created_at": m.created_at.isoformat() if m.created_at else None,
            }
            for m in mems
        ]
    }


@router.post("/memories")
def create_jarvis_memory(
    payload: JarvisMemoryCreateRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_owner),
):
    cat = payload.category if payload.category in ("preference", "standing_rule", "watchlist", "decision") else "standing_rule"
    m = JarvisMemory(owner_id=current_user.id, category=cat, content=payload.content.strip(), active=True)
    db.add(m)
    db.commit()
    db.refresh(m)
    return {"id": m.id, "category": m.category, "content": m.content, "created_at": m.created_at.isoformat() if m.created_at else None}


@router.delete("/memories/{memory_id}")
def delete_jarvis_memory(
    memory_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_owner),
):
    m = db.query(JarvisMemory).filter(JarvisMemory.id == memory_id, JarvisMemory.owner_id == current_user.id).first()
    if not m:
        raise HTTPException(status_code=404, detail="Memory not found")
    m.active = False
    db.commit()
    return {"deleted": True, "id": memory_id}


@router.get("/meetings")
def list_jarvis_meetings(
    db: Session = Depends(get_db),
    current_user: User = Depends(require_owner),
):
    users_map = {u.id: u for u in db.query(User).all()}
    meetings = db.query(ScheduledMeeting).order_by(ScheduledMeeting.scheduled_for.desc()).limit(30).all()
    return {"meetings": [serialize_meeting(m, users_map) for m in meetings]}


@router.post("/meetings/{meeting_id}/cancel")
def cancel_jarvis_meeting(
    meeting_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_owner),
):
    m = db.query(ScheduledMeeting).filter(ScheduledMeeting.id == meeting_id).first()
    if not m:
        raise HTTPException(status_code=404, detail="Meeting not found")
    m.status = "cancelled"
    users_map = {u.id: u for u in db.query(User).all()}
    for uid in json.loads(m.attendee_ids_json or "[]"):
        u = users_map.get(uid)
        if u:
            record_notification(
                db,
                recipient=u,
                channel="app_push",
                escalation_level=0,
                event_type="meeting_cancelled",
                title=f"Meeting Cancelled · {m.title}",
                message_body=f"CEO cancelled the meeting '{m.title}' previously scheduled at {m.location}.",
                triggered_by_id=current_user.id,
            )
    db.commit()
    return {"cancelled": True, "id": meeting_id}


@router.get("/meetings/{meeting_id}/ics")
def download_meeting_ics(
    meeting_id: int,
    db: Session = Depends(get_db),
):
    """Downloads a standard .ics calendar invite file for Apple Calendar / Google Calendar / Outlook."""
    m = db.query(ScheduledMeeting).filter(ScheduledMeeting.id == meeting_id).first()
    if not m:
        raise HTTPException(status_code=404, detail="Meeting not found")
    users_map = {u.id: u for u in db.query(User).all()}
    att_emails = [users_map[uid].email for uid in json.loads(m.attendee_ids_json or "[]") if uid in users_map]
    ics_text = build_meeting_ics(m, att_emails)
    return Response(
        content=ics_text,
        media_type="text/calendar; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="wiintrack-meeting-{m.id}.ics"'},
    )
