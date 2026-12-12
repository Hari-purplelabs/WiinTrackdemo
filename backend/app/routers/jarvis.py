"""
Jarvis CEO-Only Executive Assistant Router (/api/jarvis/*).
Strictly restricted to `require_owner` (CEO / Owner only).
"""

from __future__ import annotations

import asyncio
import base64
import json
import time
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.responses import Response
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session, selectinload

from app.config import get_effective_gemini_api_key
from app.database import SessionLocal, get_db
from app.models import AppSettings, JarvisMemory, JarvisMessage, JarvisSession, ScheduledMeeting, User
from app.services.auth import decode_access_token, get_current_user, require_owner
from app.services.escalation_engine import record_notification
from app.services.jarvis_engine import (
    DEFAULT_JARVIS_VOICE,
    JARVIS_VOICES,
    build_live_jarvis_config,
    build_meeting_ics,
    chat_with_jarvis,
    chat_with_staff_assistant,
    compute_jarvis_radar,
    compute_staff_assistant_summary,
    execute_jarvis_action,
    execute_live_tool_call,
    serialize_jarvis_message,
    serialize_meeting,
    synthesize_jarvis_speech,
)

router = APIRouter(prefix="/api/jarvis", tags=["jarvis"])
staff_assistant_router = APIRouter(prefix="/api/assistant", tags=["assistant"])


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
    voice: Optional[str] = None


@router.get("/radar")
def jarvis_radar(
    db: Session = Depends(get_db),
    current_user: User = Depends(require_owner),
):
    """Zero-token proactive shipment threat, team bottleneck, and vendor delay radar (CEO only)."""
    return compute_jarvis_radar(db, current_user.id)


def _prune_expired_jarvis_sessions(db: Session, owner_id: int) -> int:
    """Prunes old Jarvis chat transcripts past jarvis_retention_days while keeping Executive Memory permanent."""
    cfg = db.query(AppSettings).first()
    retention_days = 30
    if cfg:
        try:
            integ = json.loads(cfg.integrations_json or "{}")
            retention_days = int(integ.get("jarvis_retention_days", 30))
        except Exception:
            retention_days = 30
    if retention_days <= 0:
        return 0
    cutoff = datetime.now(timezone.utc) - timedelta(days=retention_days)
    old = (
        db.query(JarvisSession)
        .filter(JarvisSession.owner_id == owner_id, JarvisSession.updated_at < cutoff)
        .all()
    )
    removed = 0
    for sess in old:
        db.delete(sess)
        removed += 1
    if removed:
        db.commit()
    return removed


def _derive_session_title(session: JarvisSession) -> str:
    """Generates a clean concise title from the first CEO message when closing/archiving a session."""
    if session.title and session.title not in ("Executive Brief", "New Session", "Live Voice Call"):
        return session.title
    first_user = next((m for m in session.messages if m.role == "user" and (m.content or "").strip()), None)
    if not first_user:
        return f"Session · {datetime.now(timezone.utc).strftime('%d %b')}"
    raw = " ".join(first_user.content.strip().split())
    for prefix in ("hey jarvis", "jarvis,", "jarvis ", "please ", "can you ", "tell me ", "give me "):
        if raw.lower().startswith(prefix):
            raw = raw[len(prefix):].strip()
    if len(raw) > 52:
        raw = raw[:49].rsplit(" ", 1)[0].rstrip(".,;:") + "…"
    return (raw[0].upper() + raw[1:]) if raw else "Executive Session"


@router.get("/sessions")
def list_jarvis_sessions(
    db: Session = Depends(get_db),
    current_user: User = Depends(require_owner),
):
    _prune_expired_jarvis_sessions(db, current_user.id)
    sessions = (
        db.query(JarvisSession)
        .options(selectinload(JarvisSession.messages))
        .filter(JarvisSession.owner_id == current_user.id)
        .order_by(JarvisSession.updated_at.desc())
        .limit(40)
        .all()
    )
    cfg = db.query(AppSettings).first()
    retention_days = 30
    if cfg:
        try:
            retention_days = int(json.loads(cfg.integrations_json or "{}").get("jarvis_retention_days", 30))
        except Exception:
            retention_days = 30
    return {
        "retention_days": retention_days,
        "sessions": [
            {
                "id": s.id,
                "title": s.title,
                "model_used": s.model_used,
                "message_count": len(s.messages),
                "preview": (s.messages[-1].content[:90] + "…" if len(s.messages[-1].content) > 90 else s.messages[-1].content)
                if s.messages
                else "",
                "created_at": s.created_at.isoformat() if s.created_at else None,
                "updated_at": s.updated_at.isoformat() if s.updated_at else None,
            }
            for s in sessions
        ],
    }


@router.post("/sessions/{session_id}/close")
def close_and_name_jarvis_session(
    session_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_owner),
):
    """Cleanly finalizes & auto-names the active session when the CEO taps New Session."""
    s = (
        db.query(JarvisSession)
        .options(selectinload(JarvisSession.messages))
        .filter(JarvisSession.id == session_id, JarvisSession.owner_id == current_user.id)
        .first()
    )
    if not s:
        raise HTTPException(status_code=404, detail="Jarvis session not found")
    s.title = _derive_session_title(s)
    s.updated_at = datetime.now(timezone.utc)
    db.commit()
    db.refresh(s)
    return {
        "id": s.id,
        "title": s.title,
        "message_count": len(s.messages),
        "updated_at": s.updated_at.isoformat() if s.updated_at else None,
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


@router.get("/voices")
def list_jarvis_voices(current_user: User = Depends(require_owner)):
    """Curated studio-grade human voices supported by both Gemini 3.8 Live & Gemini 3.8 Flash TTS."""
    return {"default": DEFAULT_JARVIS_VOICE, "voices": JARVIS_VOICES}


@router.post("/speak")
def jarvis_speak(
    payload: JarvisSpeakRequest,
    current_user: User = Depends(require_owner),
):
    """Synthesizes warm, human executive Jarvis voice reply (WAV) via flagship Gemini 3.8 Flash TTS."""
    try:
        wav_bytes, mime = synthesize_jarvis_speech(payload.text, voice=payload.voice)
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


# ---------------------------------------------------------------------------
# REAL-TIME BIDIRECTIONAL LIVE VOICE CALL WEBSOCKET (GEMINI 3.8 LIVE)
# ---------------------------------------------------------------------------

def _persist_live_turn(
    owner_id: int,
    session_id: int,
    user_text: str,
    asst_text: str,
    actions: List[Dict[str, Any]],
    refs: List[Dict[str, Any]],
    tools_used: List[str],
) -> Dict[str, Any]:
    """Saves a completed Live Voice turn (+ any proposed 1-tap Action Cards) into Jarvis Chat History."""
    db = SessionLocal()
    try:
        sess = db.query(JarvisSession).filter(JarvisSession.id == session_id, JarvisSession.owner_id == owner_id).first()
        if not sess:
            return {}
        out: Dict[str, Any] = {}
        u_clean = (user_text or "").strip()
        a_clean = (asst_text or "").strip()
        if u_clean:
            um = JarvisMessage(session_id=sess.id, role="user", content=u_clean)
            db.add(um)
            db.flush()
            out["user_message"] = serialize_jarvis_message(um)
        if a_clean or actions:
            am = JarvisMessage(
                session_id=sess.id,
                role="assistant",
                content=a_clean or "I've prepared the confirmation card on your screen.",
                proposed_actions_json=json.dumps(actions),
                references_json=json.dumps(refs),
                tools_used_json=json.dumps(list(dict.fromkeys(tools_used))),
            )
            db.add(am)
            db.flush()
            out["assistant_message"] = serialize_jarvis_message(am)
        sess.updated_at = datetime.now(timezone.utc)
        db.commit()
        return out
    finally:
        db.close()


@router.websocket("/live")
async def jarvis_live_voice_ws(websocket: WebSocket):
    """
    CEO-only real-time bidirectional voice call bridge to Gemini 3.8 Live (`gemini-3.8-live`).
    - Strictly validates JWT `?token=...` + `role == "owner"` (4403 for non-CEO / invalid auth).
    - Streams 16kHz PCM mic audio up & 24kHz PCM native human voice audio down with instant barge-in.
    - Executes all 17 live Wiintrack DB tools asynchronously mid-call and pushes 1-tap Action Cards live.
    """
    token = (websocket.query_params.get("token") or "").strip()
    voice = (websocket.query_params.get("voice") or DEFAULT_JARVIS_VOICE).strip()
    req_session_id = websocket.query_params.get("session_id")

    payload = decode_access_token(token) if token else None
    if not payload:
        await websocket.close(code=4401, reason="Authentication required")
        return

    db = SessionLocal()
    try:
        owner = db.query(User).filter(User.id == int(payload["sub"]), User.active == True).first()
        if not owner or owner.role != "owner":
            await websocket.close(code=4403, reason="Owner permission required")
            return

        owner_id = owner.id
        api_key = get_effective_gemini_api_key()
        if not api_key:
            await websocket.accept()
            await websocket.send_json(
                {
                    "type": "error",
                    "code": "no_api_key",
                    "message": "Save your Gemini API key in Settings → FX, Email & APIs first to start a Live Voice Call.",
                }
            )
            await websocket.close(code=4400, reason="Gemini API key not configured")
            return

        # Load or create a JarvisSession so the live voice transcript & action cards are saved in Chat History
        sess: Optional[JarvisSession] = None
        if req_session_id and str(req_session_id).isdigit():
            sess = (
                db.query(JarvisSession)
                .filter(JarvisSession.id == int(req_session_id), JarvisSession.owner_id == owner_id)
                .first()
            )
        if not sess:
            sess = JarvisSession(
                owner_id=owner_id,
                title=f"Live Voice Call · {datetime.now(timezone.utc).strftime('%d %b')}",
                model_used="gemini-3.8-live",
            )
            db.add(sess)
            db.commit()
            db.refresh(sess)
        session_id = sess.id
        live_config = build_live_jarvis_config(db, owner, voice=voice)
    finally:
        db.close()

    await websocket.accept()

    from google import genai  # type: ignore
    from google.genai import types  # type: ignore

    client = genai.Client(api_key=api_key, http_options={"api_version": "v1beta"})
    stop_event = asyncio.Event()
    last_activity = [time.monotonic()]
    server_idle_limit_s = 75.0  # Hard server safety net beyond client 60s auto-end

    turn_user_chunks: List[str] = []
    turn_asst_chunks: List[str] = []
    turn_actions: List[Dict[str, Any]] = []
    turn_refs: List[Dict[str, Any]] = []
    turn_tools: List[str] = []

    try:
        async with client.aio.live.connect(model="gemini-3.8-live", config=live_config) as live_session:
            await websocket.send_json(
                {
                    "type": "ready",
                    "model": "gemini-3.8-live",
                    "voice": voice,
                    "session_id": session_id,
                    "idle_timeout_seconds": 60,
                }
            )

            async def idle_watchdog() -> None:
                try:
                    while not stop_event.is_set():
                        await asyncio.sleep(3.0)
                        if time.monotonic() - last_activity[0] >= server_idle_limit_s:
                            try:
                                await websocket.send_json(
                                    {
                                        "type": "idle_timeout",
                                        "message": "Live Call ended automatically after inactivity to save tokens.",
                                    }
                                )
                            except Exception:
                                pass
                            stop_event.set()
                            break
                except asyncio.CancelledError:
                    pass

            async def browser_to_gemini() -> None:
                try:
                    while not stop_event.is_set():
                        raw = await websocket.receive_text()
                        msg = json.loads(raw)
                        mtype = msg.get("type")
                        if mtype == "audio":
                            b64 = msg.get("data") or ""
                            if b64:
                                last_activity[0] = time.monotonic()
                                pcm_bytes = base64.b64decode(b64)
                                await live_session.send_realtime_input(
                                    audio=types.Blob(data=pcm_bytes, mime_type="audio/pcm;rate=16000")
                                )
                        elif mtype == "audio_end":
                            await live_session.send_realtime_input(audio_stream_end=True)
                        elif mtype == "text":
                            txt = str(msg.get("text") or "").strip()
                            if txt:
                                last_activity[0] = time.monotonic()
                                turn_user_chunks.append(txt)
                                await live_session.send_realtime_input(text=txt)
                        elif mtype == "keepalive":
                            last_activity[0] = time.monotonic()
                            await websocket.send_json({"type": "pong"})
                        elif mtype == "ping":
                            await websocket.send_json({"type": "pong"})
                        elif mtype == "end":
                            stop_event.set()
                            break
                except WebSocketDisconnect:
                    stop_event.set()
                except Exception:
                    stop_event.set()

            async def gemini_to_browser() -> None:
                try:
                    while not stop_event.is_set():
                        got_any = False
                        async for response in live_session.receive():
                            got_any = True
                            if stop_event.is_set():
                                break

                            # 1. Server content: native audio chunks + live transcripts + barge-in interruption
                            sc = getattr(response, "server_content", None)
                            if sc:
                                if getattr(sc, "interrupted", False):
                                    last_activity[0] = time.monotonic()
                                    await websocket.send_json({"type": "interrupted"})

                                mt = getattr(sc, "model_turn", None)
                                if mt and getattr(mt, "parts", None):
                                    for part in mt.parts:
                                        inline = getattr(part, "inline_data", None)
                                        if inline and getattr(inline, "data", None):
                                            last_activity[0] = time.monotonic()
                                            raw_audio = inline.data
                                            b64_audio = (
                                                base64.b64encode(raw_audio).decode("ascii")
                                                if isinstance(raw_audio, (bytes, bytearray))
                                                else str(raw_audio)
                                            )
                                            await websocket.send_json({"type": "audio", "data": b64_audio})

                                in_tr = getattr(sc, "input_transcription", None)
                                if in_tr and getattr(in_tr, "text", None):
                                    last_activity[0] = time.monotonic()
                                    turn_user_chunks.append(in_tr.text)
                                    await websocket.send_json({"type": "input_transcript", "text": in_tr.text})

                                out_tr = getattr(sc, "output_transcription", None)
                                if out_tr and getattr(out_tr, "text", None):
                                    last_activity[0] = time.monotonic()
                                    turn_asst_chunks.append(out_tr.text)
                                    await websocket.send_json({"type": "output_transcript", "text": out_tr.text})

                                if getattr(sc, "turn_complete", False):
                                    u_full = "".join(turn_user_chunks).strip()
                                    a_full = "".join(turn_asst_chunks).strip()
                                    # Prevent duplicate tool bubble: if an async tool just ran and Jarvis hasn't spoken yet,
                                    # keep turn_actions & turn_refs buffered so they merge cleanly onto Jarvis's spoken reply!
                                    if not a_full and (turn_actions or turn_tools):
                                        if u_full:
                                            saved_u = await asyncio.to_thread(
                                                _persist_live_turn, owner_id, session_id, u_full, "", [], [], []
                                            )
                                            turn_user_chunks.clear()
                                            if saved_u:
                                                await websocket.send_json({"type": "turn_complete", **saved_u})
                                    elif u_full or a_full or turn_actions:
                                        saved = await asyncio.to_thread(
                                            _persist_live_turn,
                                            owner_id,
                                            session_id,
                                            u_full,
                                            a_full,
                                            list(turn_actions),
                                            list(turn_refs),
                                            list(turn_tools),
                                        )
                                        turn_user_chunks.clear()
                                        turn_asst_chunks.clear()
                                        turn_actions.clear()
                                        turn_refs.clear()
                                        turn_tools.clear()
                                        await websocket.send_json({"type": "turn_complete", **saved})

                            # 2. Live non-blocking function calling -> real Wiintrack DB & 1-tap Action Cards!
                            tc = getattr(response, "tool_call", None)
                            if tc and getattr(tc, "function_calls", None):
                                last_activity[0] = time.monotonic()
                                fn_responses = []
                                for call in tc.function_calls:
                                    fn_name = getattr(call, "name", "") or ""
                                    fn_id = getattr(call, "id", "") or ""
                                    fn_args = getattr(call, "args", None) or {}
                                    if isinstance(fn_args, str):
                                        try:
                                            fn_args = json.loads(fn_args)
                                        except Exception:
                                            fn_args = {}
                                    turn_tools.append(fn_name)
                                    await websocket.send_json({"type": "tool_activity", "tool": fn_name, "status": "running"})
                                    res_obj, new_acts, new_refs = await asyncio.to_thread(
                                        execute_live_tool_call, owner_id, fn_name, fn_args
                                    )
                                    if new_acts:
                                        turn_actions.extend(new_acts)
                                    if new_refs:
                                        for r in new_refs:
                                            if not any((x["kind"], str(x["id"])) == (r["kind"], str(r["id"])) for x in turn_refs):
                                                turn_refs.append(r)
                                    if new_acts or new_refs:
                                        await websocket.send_json(
                                            {
                                                "type": "action_cards",
                                                "actions": new_acts,
                                                "references": new_refs,
                                            }
                                        )
                                    await websocket.send_json({"type": "tool_activity", "tool": fn_name, "status": "done"})
                                    fn_responses.append(
                                        types.FunctionResponse(
                                            id=fn_id,
                                            name=fn_name,
                                            response={"result": res_obj},
                                        )
                                    )
                                if fn_responses:
                                    await live_session.send_tool_response(function_responses=fn_responses)
                        if not got_any:
                            stop_event.set()
                            break
                except asyncio.CancelledError:
                    pass
                except Exception as exc:
                    if not stop_event.is_set():
                        try:
                            await websocket.send_json({"type": "error", "message": f"Live voice connection interrupted: {exc}"})
                        except Exception:
                            pass
                    stop_event.set()

            t1 = asyncio.create_task(browser_to_gemini())
            t2 = asyncio.create_task(gemini_to_browser())
            t3 = asyncio.create_task(idle_watchdog())
            _, pending = await asyncio.wait({t1, t2, t3}, return_when=asyncio.FIRST_COMPLETED)
            stop_event.set()
            for task in pending:
                task.cancel()
                try:
                    await task
                except Exception:
                    pass
            # Flush any buffered action cards on disconnect so nothing is lost
            if turn_actions or turn_asst_chunks:
                await asyncio.to_thread(
                    _persist_live_turn,
                    owner_id,
                    session_id,
                    "".join(turn_user_chunks).strip(),
                    "".join(turn_asst_chunks).strip(),
                    list(turn_actions),
                    list(turn_refs),
                    list(turn_tools),
                )
    except Exception as exc:
        try:
            await websocket.send_json({"type": "error", "message": f"Could not connect Gemini 3.8 Live: {exc}"})
            await websocket.close(code=1011)
        except Exception:
            pass


# =============================================================================
# STAFF & MERCHANDISER TEXT-ONLY WIINTRACK ASSISTANT (/api/assistant/*)
# Strictly scoped to the signed-in user's assigned styles & deadlines.
# ZERO Voice / TTS / Live Call endpoints. ZERO CEO revenue or executive actions.
# =============================================================================


@staff_assistant_router.get("/summary")
def staff_assistant_summary(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Lightweight scoped stats for the Staff / Merchandiser Text-Only Assistant."""
    return compute_staff_assistant_summary(db, current_user)


@staff_assistant_router.get("/sessions")
def list_staff_assistant_sessions(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    _prune_expired_jarvis_sessions(db, current_user.id)
    sessions = (
        db.query(JarvisSession)
        .options(selectinload(JarvisSession.messages))
        .filter(JarvisSession.owner_id == current_user.id)
        .order_by(JarvisSession.updated_at.desc())
        .limit(40)
        .all()
    )
    cfg = db.query(AppSettings).first()
    retention_days = 30
    if cfg:
        try:
            retention_days = int(json.loads(cfg.integrations_json or "{}").get("jarvis_retention_days", 30))
        except Exception:
            retention_days = 30
    return {
        "retention_days": retention_days,
        "sessions": [
            {
                "id": s.id,
                "title": s.title,
                "model_used": s.model_used,
                "message_count": len(s.messages),
                "preview": (s.messages[-1].content[:90] + "…" if len(s.messages[-1].content) > 90 else s.messages[-1].content)
                if s.messages
                else "",
                "created_at": s.created_at.isoformat() if s.created_at else None,
                "updated_at": s.updated_at.isoformat() if s.updated_at else None,
            }
            for s in sessions
        ],
    }


@staff_assistant_router.post("/sessions/{session_id}/close")
def close_and_name_staff_assistant_session(
    session_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    s = (
        db.query(JarvisSession)
        .options(selectinload(JarvisSession.messages))
        .filter(JarvisSession.id == session_id, JarvisSession.owner_id == current_user.id)
        .first()
    )
    if not s:
        raise HTTPException(status_code=404, detail="Assistant session not found")
    s.title = _derive_session_title(s)
    s.updated_at = datetime.now(timezone.utc)
    db.commit()
    db.refresh(s)
    return {
        "id": s.id,
        "title": s.title,
        "message_count": len(s.messages),
        "updated_at": s.updated_at.isoformat() if s.updated_at else None,
    }


@staff_assistant_router.get("/sessions/{session_id}")
def get_staff_assistant_session(
    session_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    s = (
        db.query(JarvisSession)
        .options(selectinload(JarvisSession.messages))
        .filter(JarvisSession.id == session_id, JarvisSession.owner_id == current_user.id)
        .first()
    )
    if not s:
        raise HTTPException(status_code=404, detail="Assistant session not found")
    return {
        "id": s.id,
        "title": s.title,
        "model_used": s.model_used,
        "messages": [serialize_jarvis_message(m) for m in s.messages],
    }


@staff_assistant_router.delete("/sessions/{session_id}")
def delete_staff_assistant_session(
    session_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    s = (
        db.query(JarvisSession)
        .filter(JarvisSession.id == session_id, JarvisSession.owner_id == current_user.id)
        .first()
    )
    if not s:
        raise HTTPException(status_code=404, detail="Assistant session not found")
    db.delete(s)
    db.commit()
    return {"deleted": True, "id": session_id}


@staff_assistant_router.post("/chat")
def staff_assistant_chat(
    payload: JarvisChatRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Text-only AI assistant strictly grounded in the signed-in staff member's assigned styles."""
    return chat_with_staff_assistant(db, current_user, payload.message, session_id=payload.session_id)
