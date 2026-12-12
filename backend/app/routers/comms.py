"""
Native In-App Team Messaging & Real-Time WebRTC Audio Calling Router (/api/comms/* & /ws/comms).

Eliminates WhatsApp/phone app-switching friction:
- Direct messages (CEO <-> Manager <-> Merchandiser), Team Group channels & Style-linked threads
- Inline 1-click Checkpoint status updates directly from inside chat messages
- Browser-to-browser real-time WebRTC audio calling with ringing, accept/decline, live timer,
  in-call style context, and automatic call-event logging into Neon PostgreSQL.
"""

from __future__ import annotations

import asyncio
import json
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Set

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile, WebSocket, WebSocketDisconnect
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session, selectinload

from app.database import SessionLocal, get_db
from app.models import CallSession, ChatChannel, ChatMessage, Checkpoint, Style, User
from app.services.auth import decode_access_token, get_current_user
from app.services.storage import save_checkpoint_photo

router = APIRouter(tags=["comms"])


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


class CommsConnectionManager:
    """In-memory multi-tab WebSocket hub for live chat delivery, presence & WebRTC signaling."""

    def __init__(self) -> None:
        self._sockets: Dict[int, Set[WebSocket]] = {}

    async def connect(self, user_id: int, ws: WebSocket) -> None:
        await ws.accept()
        self._sockets.setdefault(user_id, set()).add(ws)
        await self.broadcast_presence()

    async def disconnect(self, user_id: int, ws: WebSocket) -> None:
        conns = self._sockets.get(user_id)
        if conns:
            conns.discard(ws)
            if not conns:
                self._sockets.pop(user_id, None)
        await self.broadcast_presence()

    def online_user_ids(self) -> List[int]:
        return sorted(self._sockets.keys())

    def is_online(self, user_id: int) -> bool:
        return bool(self._sockets.get(user_id))

    async def send_to_user(self, user_id: int, payload: Dict[str, Any]) -> int:
        conns = list(self._sockets.get(user_id) or [])
        if not conns:
            return 0
        raw = json.dumps(payload)
        sent = 0
        dead: List[WebSocket] = []
        for ws in conns:
            try:
                await ws.send_text(raw)
                sent += 1
            except Exception:
                dead.append(ws)
        for d in dead:
            if user_id in self._sockets:
                self._sockets[user_id].discard(d)
        return sent

    async def send_to_users(self, user_ids: List[int], payload: Dict[str, Any]) -> None:
        for uid in set(user_ids):
            await self.send_to_user(uid, payload)

    async def broadcast_presence(self) -> None:
        payload = {"type": "presence", "online_user_ids": self.online_user_ids()}
        for uid in list(self._sockets.keys()):
            await self.send_to_user(uid, payload)


comms_hub = CommsConnectionManager()


def _parse_int_list(raw: Optional[str]) -> List[int]:
    try:
        arr = json.loads(raw or "[]")
        return [int(x) for x in arr if str(x).isdigit()]
    except Exception:
        return []


def _dm_key(a: int, b: int) -> str:
    lo, hi = sorted((int(a), int(b)))
    return f"{lo}:{hi}"


def _ensure_default_team_channel(db: Session) -> ChatChannel:
    ch = db.query(ChatChannel).filter(ChatChannel.kind == "group", ChatChannel.name == "Factory Floor").first()
    active_ids = [u.id for u in db.query(User).filter(User.active == True).all()]  # noqa: E712
    if not ch:
        ch = ChatChannel(
            kind="group",
            name="Factory Floor",
            member_ids_json=json.dumps(active_ids),
            last_message_at=_utcnow(),
        )
        db.add(ch)
        db.commit()
        db.refresh(ch)
    else:
        existing = set(_parse_int_list(ch.member_ids_json))
        merged = sorted(existing.union(active_ids))
        if len(merged) != len(existing):
            ch.member_ids_json = json.dumps(merged)
            db.commit()
    return ch


def _get_or_create_dm(db: Session, user_a: int, user_b: int, linked_style_id: Optional[int] = None) -> ChatChannel:
    key = _dm_key(user_a, user_b)
    ch = db.query(ChatChannel).filter(ChatChannel.kind == "dm", ChatChannel.dm_key == key).first()
    if ch:
        if linked_style_id and not ch.linked_style_id:
            ch.linked_style_id = linked_style_id
            db.commit()
        return ch
    ch = ChatChannel(
        kind="dm",
        name="",
        dm_key=key,
        member_ids_json=json.dumps(sorted(list({user_a, user_b}))),
        linked_style_id=linked_style_id,
        created_by_id=user_a,
        last_message_at=_utcnow(),
    )
    db.add(ch)
    db.commit()
    db.refresh(ch)
    return ch


def _serialize_message(db: Session, m: ChatMessage, users_map: Dict[int, User]) -> Dict[str, Any]:
    sender = users_map.get(m.sender_id)
    style_snap = None
    if m.linked_style_id:
        st = db.query(Style).filter(Style.id == m.linked_style_id).first()
        if st:
            style_snap = {
                "id": st.id,
                "style_name": st.style_name,
                "style_code": st.style_code,
                "buyer_name": st.po.buyer_name if st.po else "",
                "po_number": st.po.po_number if st.po else "",
            }
    cp_snap = None
    if m.linked_checkpoint_id:
        cp = db.query(Checkpoint).filter(Checkpoint.id == m.linked_checkpoint_id).first()
        if cp:
            cp_snap = {
                "id": cp.id,
                "stage_key": cp.stage_key,
                "stage_label": cp.stage_label,
                "status": cp.status,
                "target_date": cp.target_date.isoformat() if cp.target_date else None,
            }
    try:
        meta = json.loads(m.meta_json or "{}")
    except Exception:
        meta = {}

    return {
        "id": m.id,
        "channel_id": m.channel_id,
        "sender_id": m.sender_id,
        "sender_name": sender.name if sender else "Team Member",
        "sender_role": sender.role if sender else "merchandiser",
        "body": m.body or "",
        "message_type": m.message_type or "text",
        "attachment_url": m.attachment_url or "",
        "attachment_name": m.attachment_name or "",
        "linked_style": style_snap,
        "linked_checkpoint": cp_snap,
        "meta": meta,
        "read_by": _parse_int_list(m.read_by_json),
        "created_at": m.created_at.isoformat() if m.created_at else None,
    }


def _serialize_channel(db: Session, ch: ChatChannel, me_id: int, users_map: Dict[int, User]) -> Dict[str, Any]:
    member_ids = _parse_int_list(ch.member_ids_json)
    other_user = None
    display_name = ch.name or "Team Chat"
    if ch.kind == "dm":
        other_id = next((uid for uid in member_ids if uid != me_id), me_id)
        other_user = users_map.get(other_id)
        if other_user:
            display_name = other_user.name

    msgs = (
        db.query(ChatMessage)
        .filter(ChatMessage.channel_id == ch.id)
        .order_by(ChatMessage.created_at.desc())
        .limit(40)
        .all()
    )
    last_msg = msgs[0] if msgs else None
    unread = 0
    for m in msgs:
        if m.sender_id == me_id:
            continue
        if me_id not in _parse_int_list(m.read_by_json):
            unread += 1

    return {
        "id": ch.id,
        "kind": ch.kind,
        "name": display_name,
        "member_ids": member_ids,
        "peer_user": (
            {
                "id": other_user.id,
                "name": other_user.name,
                "role": other_user.role,
                "phone": other_user.phone or "",
                "online": comms_hub.is_online(other_user.id),
            }
            if other_user
            else None
        ),
        "linked_style_id": ch.linked_style_id,
        "unread_count": unread,
        "last_message": (
            {
                "body": last_msg.body or last_msg.attachment_name or "Attachment",
                "sender_name": users_map.get(last_msg.sender_id).name if users_map.get(last_msg.sender_id) else "",
                "message_type": last_msg.message_type,
                "created_at": last_msg.created_at.isoformat() if last_msg.created_at else None,
            }
            if last_msg
            else None
        ),
        "last_message_at": ch.last_message_at.isoformat() if ch.last_message_at else None,
    }


def _serialize_call(c: CallSession, users_map: Dict[int, User]) -> Dict[str, Any]:
    caller = users_map.get(c.caller_id)
    callee = users_map.get(c.callee_id)
    return {
        "id": c.id,
        "channel_id": c.channel_id,
        "caller_id": c.caller_id,
        "caller_name": caller.name if caller else "Unknown",
        "callee_id": c.callee_id,
        "callee_name": callee.name if callee else "Unknown",
        "linked_style_id": c.linked_style_id,
        "status": c.status,
        "duration_sec": c.duration_sec or 0,
        "notes": c.notes or "",
        "started_at": c.started_at.isoformat() if c.started_at else None,
        "ended_at": c.ended_at.isoformat() if c.ended_at else None,
    }


class OpenDmRequest(BaseModel):
    target_user_id: int
    linked_style_id: Optional[int] = None


class CreateChannelRequest(BaseModel):
    name: str = Field(..., min_length=2, max_length=120)
    member_ids: List[int] = Field(default_factory=list)
    linked_style_id: Optional[int] = None


class SendMessageRequest(BaseModel):
    body: str = Field(..., min_length=1, max_length=4000)
    linked_style_id: Optional[int] = None
    linked_checkpoint_id: Optional[int] = None


class QuickCheckpointActionRequest(BaseModel):
    checkpoint_id: int
    action: str  # start | mark_sent | approve | log_reason
    note: str = ""


class CallNoteRequest(BaseModel):
    notes: str = Field(..., min_length=1, max_length=2000)
    post_to_chat: bool = True


@router.get("/api/comms/bootstrap")
def comms_bootstrap(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    _ensure_default_team_channel(db)
    all_users = db.query(User).filter(User.active == True).order_by(User.name.asc()).all()  # noqa: E712
    users_map = {u.id: u for u in all_users}

    all_channels = db.query(ChatChannel).order_by(ChatChannel.last_message_at.desc()).all()
    my_channels = [
        _serialize_channel(db, ch, current_user.id, users_map)
        for ch in all_channels
        if current_user.id in _parse_int_list(ch.member_ids_json)
    ]
    total_unread = sum(c["unread_count"] for c in my_channels)

    recent_calls = (
        db.query(CallSession)
        .filter((CallSession.caller_id == current_user.id) | (CallSession.callee_id == current_user.id))
        .order_by(CallSession.started_at.desc())
        .limit(20)
        .all()
    )

    return {
        "me_id": current_user.id,
        "online_user_ids": comms_hub.online_user_ids(),
        "total_unread": total_unread,
        "directory": [
            {
                "id": u.id,
                "name": u.name,
                "role": u.role,
                "phone": u.phone or "",
                "email": u.email,
                "online": comms_hub.is_online(u.id),
            }
            for u in all_users
            if u.id != current_user.id
        ],
        "channels": my_channels,
        "recent_calls": [_serialize_call(c, users_map) for c in recent_calls],
    }


@router.post("/api/comms/dm")
def open_dm_channel(
    payload: OpenDmRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    target = db.query(User).filter(User.id == payload.target_user_id, User.active == True).first()  # noqa: E712
    if not target:
        raise HTTPException(status_code=404, detail="Team member not found")
    ch = _get_or_create_dm(db, current_user.id, target.id, linked_style_id=payload.linked_style_id)
    users_map = {u.id: u for u in db.query(User).all()}
    return _serialize_channel(db, ch, current_user.id, users_map)


@router.post("/api/comms/channels")
def create_team_channel(
    payload: CreateChannelRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    members = sorted(list(set(payload.member_ids + [current_user.id])))
    ch = ChatChannel(
        kind="group",
        name=payload.name.strip(),
        member_ids_json=json.dumps(members),
        linked_style_id=payload.linked_style_id,
        created_by_id=current_user.id,
        last_message_at=_utcnow(),
    )
    db.add(ch)
    db.commit()
    db.refresh(ch)
    users_map = {u.id: u for u in db.query(User).all()}
    return _serialize_channel(db, ch, current_user.id, users_map)


@router.get("/api/comms/channels/{channel_id}/messages")
def list_channel_messages(
    channel_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    ch = db.query(ChatChannel).filter(ChatChannel.id == channel_id).first()
    if not ch or current_user.id not in _parse_int_list(ch.member_ids_json):
        raise HTTPException(status_code=404, detail="Channel not found")

    msgs = (
        db.query(ChatMessage)
        .filter(ChatMessage.channel_id == channel_id)
        .order_by(ChatMessage.created_at.asc())
        .limit(120)
        .all()
    )
    dirty = False
    for m in msgs:
        readers = _parse_int_list(m.read_by_json)
        if current_user.id not in readers:
            readers.append(current_user.id)
            m.read_by_json = json.dumps(readers)
            dirty = True
    if dirty:
        db.commit()

    users_map = {u.id: u for u in db.query(User).all()}
    return {
        "channel": _serialize_channel(db, ch, current_user.id, users_map),
        "messages": [_serialize_message(db, m, users_map) for m in msgs],
    }


@router.post("/api/comms/channels/{channel_id}/messages")
async def send_channel_message(
    channel_id: int,
    payload: SendMessageRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    ch = db.query(ChatChannel).filter(ChatChannel.id == channel_id).first()
    member_ids = _parse_int_list(ch.member_ids_json) if ch else []
    if not ch or current_user.id not in member_ids:
        raise HTTPException(status_code=404, detail="Channel not found")

    msg = ChatMessage(
        channel_id=channel_id,
        sender_id=current_user.id,
        body=payload.body.strip(),
        message_type="text",
        linked_style_id=payload.linked_style_id,
        linked_checkpoint_id=payload.linked_checkpoint_id,
        read_by_json=json.dumps([current_user.id]),
    )
    ch.last_message_at = _utcnow()
    db.add(msg)
    db.commit()
    db.refresh(msg)

    users_map = {u.id: u for u in db.query(User).all()}
    serialized = _serialize_message(db, msg, users_map)
    await comms_hub.send_to_users(
        member_ids,
        {"type": "chat.message", "channel_id": channel_id, "message": serialized},
    )
    return serialized


@router.post("/api/comms/channels/{channel_id}/upload")
async def upload_channel_attachment(
    channel_id: int,
    file: UploadFile = File(...),
    caption: str = Form(""),
    linked_style_id: Optional[int] = Form(None),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    ch = db.query(ChatChannel).filter(ChatChannel.id == channel_id).first()
    member_ids = _parse_int_list(ch.member_ids_json) if ch else []
    if not ch or current_user.id not in member_ids:
        raise HTTPException(status_code=404, detail="Channel not found")

    data = await file.read()
    if not data or len(data) > 12 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="Attachment must be non-empty and under 12 MB")
    _, public_url = save_checkpoint_photo(
        data, f"chat_{file.filename or 'attachment'}", file.content_type or "application/octet-stream"
    )
    msg = ChatMessage(
        channel_id=channel_id,
        sender_id=current_user.id,
        body=caption.strip() or f"Shared {file.filename or 'file'}",
        message_type="attachment",
        attachment_url=public_url,
        attachment_name=file.filename or "attachment",
        linked_style_id=linked_style_id,
        read_by_json=json.dumps([current_user.id]),
    )
    ch.last_message_at = _utcnow()
    db.add(msg)
    db.commit()
    db.refresh(msg)

    users_map = {u.id: u for u in db.query(User).all()}
    serialized = _serialize_message(db, msg, users_map)
    await comms_hub.send_to_users(
        member_ids,
        {"type": "chat.message", "channel_id": channel_id, "message": serialized},
    )
    return serialized


@router.post("/api/comms/channels/{channel_id}/quick-checkpoint")
async def quick_update_checkpoint_in_chat(
    channel_id: int,
    payload: QuickCheckpointActionRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Updates a style checkpoint directly from inside chat so staff never switch apps!"""
    ch = db.query(ChatChannel).filter(ChatChannel.id == channel_id).first()
    member_ids = _parse_int_list(ch.member_ids_json) if ch else []
    if not ch or current_user.id not in member_ids:
        raise HTTPException(status_code=404, detail="Channel not found")

    cp = db.query(Checkpoint).filter(Checkpoint.id == payload.checkpoint_id).first()
    if not cp:
        raise HTTPException(status_code=404, detail="Checkpoint not found")

    now = _utcnow()
    action_label = ""
    if payload.action == "start":
        cp.status = "in_progress"
        action_label = f"Started {cp.stage_label}"
    elif payload.action == "mark_sent":
        cp.status = "waiting_external"
        cp.clock_mode = "external"
        cp.sent_at = now
        action_label = f"Marked {cp.stage_label} as Sent to Buyer / Lab"
    elif payload.action == "approve":
        cp.status = "approved"
        cp.completed_at = now
        action_label = f"Completed & Approved {cp.stage_label}"
    elif payload.action == "log_reason":
        cp.delay_reason = payload.note.strip() or cp.delay_reason
        action_label = f"Logged update on {cp.stage_label}"
    else:
        raise HTTPException(status_code=422, detail="Unsupported quick action")

    if payload.note.strip():
        cp.remarks = payload.note.strip()

    msg = ChatMessage(
        channel_id=channel_id,
        sender_id=current_user.id,
        body=f"{action_label}" + (f" — {payload.note.strip()}" if payload.note.strip() else ""),
        message_type="status_action",
        linked_style_id=cp.style_id,
        linked_checkpoint_id=cp.id,
        meta_json=json.dumps({"action": payload.action, "new_status": cp.status}),
        read_by_json=json.dumps([current_user.id]),
    )
    ch.last_message_at = now
    db.add(msg)
    db.commit()
    db.refresh(msg)

    users_map = {u.id: u for u in db.query(User).all()}
    serialized = _serialize_message(db, msg, users_map)
    await comms_hub.send_to_users(
        member_ids,
        {"type": "chat.message", "channel_id": channel_id, "message": serialized},
    )
    return {"updated_status": cp.status, "message": serialized}


@router.post("/api/comms/calls/{call_id}/note")
async def save_call_note(
    call_id: int,
    payload: CallNoteRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    c = db.query(CallSession).filter(CallSession.id == call_id).first()
    if not c or current_user.id not in (c.caller_id, c.callee_id):
        raise HTTPException(status_code=404, detail="Call not found")
    c.notes = payload.notes.strip()
    db.commit()

    posted_msg = None
    if payload.post_to_chat and c.channel_id:
        ch = db.query(ChatChannel).filter(ChatChannel.id == c.channel_id).first()
        if ch:
            m = ChatMessage(
                channel_id=ch.id,
                sender_id=current_user.id,
                body=f"Call Note: {c.notes}",
                message_type="call_event",
                linked_style_id=c.linked_style_id,
                meta_json=json.dumps({"call_id": c.id, "kind": "note"}),
                read_by_json=json.dumps([current_user.id]),
            )
            ch.last_message_at = _utcnow()
            db.add(m)
            db.commit()
            db.refresh(m)
            users_map = {u.id: u for u in db.query(User).all()}
            posted_msg = _serialize_message(db, m, users_map)
            await comms_hub.send_to_users(
                _parse_int_list(ch.member_ids_json),
                {"type": "chat.message", "channel_id": ch.id, "message": posted_msg},
            )
    return {"saved": True, "call_id": c.id, "notes": c.notes, "message": posted_msg}


@router.websocket("/ws/comms")
async def comms_websocket(websocket: WebSocket):
    """
    Authenticated real-time WebSocket for Team Chat + WebRTC Audio Call Signaling.
    Connect with: ws(s)://.../ws/comms?token=<JWT>
    """
    token = (websocket.query_params.get("token") or "").strip()
    payload = decode_access_token(token) if token else None
    if not payload or not payload.get("sub"):
        await websocket.close(code=4401)
        return

    user_id = int(payload["sub"])
    db = SessionLocal()
    try:
        user = db.query(User).filter(User.id == user_id, User.active == True).first()  # noqa: E712
        if not user:
            await websocket.close(code=4401)
            return
        user_name = user.name
        user_role = user.role
    finally:
        db.close()

    await comms_hub.connect(user_id, websocket)
    try:
        while True:
            raw = await websocket.receive_text()
            try:
                msg = json.loads(raw)
            except Exception:
                continue

            mtype = str(msg.get("type") or "")
            if mtype == "ping":
                await websocket.send_text(json.dumps({"type": "pong"}))
                continue

            if mtype == "chat.typing":
                target_ids = [int(x) for x in (msg.get("member_ids") or []) if int(x) != user_id]
                await comms_hub.send_to_users(
                    target_ids,
                    {
                        "type": "chat.typing",
                        "channel_id": msg.get("channel_id"),
                        "user_id": user_id,
                        "user_name": user_name,
                    },
                )
                continue

            # ===============================================================
            # WEBRTC AUDIO CALL SIGNALING (In-App Voice Calling)
            # ===============================================================
            if mtype == "call.invite":
                callee_id = int(msg.get("callee_id") or 0)
                linked_style_id = msg.get("linked_style_id")
                if not callee_id or callee_id == user_id:
                    continue

                sdb = SessionLocal()
                try:
                    callee = sdb.query(User).filter(User.id == callee_id).first()
                    if not callee:
                        continue
                    ch = _get_or_create_dm(sdb, user_id, callee_id, linked_style_id=linked_style_id)
                    call = CallSession(
                        channel_id=ch.id,
                        caller_id=user_id,
                        callee_id=callee_id,
                        linked_style_id=linked_style_id,
                        status="ringing",
                    )
                    sdb.add(call)
                    sdb.commit()
                    sdb.refresh(call)
                    call_id = call.id
                    channel_id = ch.id
                    callee_name = callee.name
                    callee_phone = callee.phone or ""
                finally:
                    sdb.close()

                callee_online = comms_hub.is_online(callee_id)
                await comms_hub.send_to_user(
                    user_id,
                    {
                        "type": "call.created",
                        "call_id": call_id,
                        "channel_id": channel_id,
                        "callee_id": callee_id,
                        "callee_name": callee_name,
                        "callee_phone": callee_phone,
                        "callee_online": callee_online,
                        "linked_style_id": linked_style_id,
                    },
                )
                if callee_online:
                    await comms_hub.send_to_user(
                        callee_id,
                        {
                            "type": "call.ring",
                            "call_id": call_id,
                            "channel_id": channel_id,
                            "caller_id": user_id,
                            "caller_name": user_name,
                            "caller_role": user_role,
                            "linked_style_id": linked_style_id,
                        },
                    )
                continue

            if mtype == "call.accept":
                call_id = int(msg.get("call_id") or 0)
                caller_id = int(msg.get("caller_id") or 0)
                sdb = SessionLocal()
                try:
                    call = sdb.query(CallSession).filter(CallSession.id == call_id).first()
                    if call:
                        call.status = "active"
                        call.answered_at = _utcnow()
                        caller_id = call.caller_id
                        sdb.commit()
                finally:
                    sdb.close()
                if caller_id:
                    await comms_hub.send_to_user(
                        caller_id,
                        {
                            "type": "call.accepted",
                            "call_id": call_id,
                            "callee_id": user_id,
                            "callee_name": user_name,
                        },
                    )
                continue

            if mtype in ("call.offer", "call.answer", "call.ice"):
                target_id = int(msg.get("target_user_id") or 0)
                if target_id:
                    await comms_hub.send_to_user(
                        target_id,
                        {
                            "type": mtype,
                            "call_id": msg.get("call_id"),
                            "from_user_id": user_id,
                            "sdp": msg.get("sdp"),
                            "candidate": msg.get("candidate"),
                        },
                    )
                continue

            if mtype in ("call.decline", "call.end"):
                call_id = int(msg.get("call_id") or 0)
                target_id = int(msg.get("target_user_id") or 0)
                reason = str(msg.get("reason") or ("declined" if mtype == "call.decline" else "ended"))
                sdb = SessionLocal()
                try:
                    call = sdb.query(CallSession).filter(CallSession.id == call_id).first()
                    posted_msg = None
                    ch_id = None
                    if call:
                        now = _utcnow()
                        if not target_id:
                            target_id = call.callee_id if call.caller_id == user_id else call.caller_id
                        if call.answered_at:
                            # Handle naive vs aware timestamps cleanly
                            ans = call.answered_at
                            if ans.tzinfo is None:
                                ans = ans.replace(tzinfo=timezone.utc)
                            call.duration_sec = max(1, int((now - ans).total_seconds()))
                            call.status = "ended"
                            summary = f"In-app voice call · {call.duration_sec // 60}m {call.duration_sec % 60}s"
                        else:
                            call.status = "declined" if mtype == "call.decline" else "missed"
                            summary = "Call declined" if call.status == "declined" else "Missed in-app voice call"
                        call.ended_at = now
                        ch_id = call.channel_id
                        if ch_id:
                            ch = sdb.query(ChatChannel).filter(ChatChannel.id == ch_id).first()
                            if ch:
                                cm = ChatMessage(
                                    channel_id=ch.id,
                                    sender_id=call.caller_id,
                                    body=summary,
                                    message_type="call_event",
                                    linked_style_id=call.linked_style_id,
                                    meta_json=json.dumps(
                                        {"call_id": call.id, "status": call.status, "duration_sec": call.duration_sec}
                                    ),
                                    read_by_json=json.dumps([call.caller_id]),
                                )
                                ch.last_message_at = now
                                sdb.add(cm)
                                sdb.commit()
                                sdb.refresh(cm)
                                users_map = {u.id: u for u in sdb.query(User).all()}
                                posted_msg = _serialize_message(sdb, cm, users_map)
                        else:
                            sdb.commit()
                finally:
                    sdb.close()

                if target_id:
                    await comms_hub.send_to_user(
                        target_id,
                        {"type": "call.ended", "call_id": call_id, "reason": reason, "by_user_id": user_id},
                    )
                if posted_msg and ch_id:
                    await comms_hub.send_to_users(
                        [user_id, target_id] if target_id else [user_id],
                        {"type": "chat.message", "channel_id": ch_id, "message": posted_msg},
                    )

    except WebSocketDisconnect:
        pass
    finally:
        await comms_hub.disconnect(user_id, websocket)
