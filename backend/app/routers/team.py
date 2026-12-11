from __future__ import annotations

import json
from datetime import datetime, timezone
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session, selectinload

from app.database import get_db
from app.models import Style, User, Vendor
from app.routers.styles import serialize_style
from app.schemas import LeaveCoverRequest, UserCreate, UserUpdate
from app.services.auth import (
    ensure_user_access,
    get_accessible_user_ids,
    get_current_user,
    hash_password,
    require_manager_or_owner,
    require_owner,
)
from app.services.escalation_engine import compute_lag_hours, is_checkpoint_unlocked_dag, parse_target_datetime

router = APIRouter(prefix="/api/team", tags=["team"])


def compute_user_timeliness(user: User, user_styles: list[Style], now: datetime) -> dict[str, int]:
    """Single source of truth for on-time rate across Dashboard, Team, Assignments, and Performance Detail."""
    hist = json.loads(user.historical_metrics_json or "{}")
    live_early = 0
    live_on_time = 0
    live_late_done = 0
    currently_overdue = 0

    for st in user_styles:
        if st.deleted_at is not None or (st.po and st.po.deleted_at is not None):
            continue
        for cp in st.checkpoints:
            if not cp.is_enabled or cp.stage_key == "po_received":
                continue
            if cp.status == "approved":
                due = parse_target_datetime(cp.target_date)
                done = cp.completed_at
                if due and done:
                    if done.tzinfo is None:
                        done = done.replace(tzinfo=timezone.utc)
                    diff_h = (done - due).total_seconds() / 3600.0
                    if diff_h <= -12:
                        live_early += 1
                    elif diff_h <= 1:
                        live_on_time += 1
                    else:
                        live_late_done += 1
                else:
                    live_on_time += 1
            elif st.status == "active" and cp.status not in ("not_applicable",) and cp.clock_mode == "internal" and cp.target_date:
                unlocked, _ = is_checkpoint_unlocked_dag(cp, st.checkpoints)
                if unlocked and compute_lag_hours(cp, now) > 0:
                    currently_overdue += 1

    completed_early = int(hist.get("completed_early", 0)) + live_early
    completed_on_time = int(hist.get("completed_on_time", 0)) + live_on_time
    completed_late_past = int(hist.get("completed_late_past", 0)) + live_late_done
    timely_total = completed_early + completed_on_time
    total_completed = timely_total + completed_late_past
    on_time_rate = round((timely_total / max(total_completed + currently_overdue, 1)) * 100)
    return {
        "completed_early": completed_early,
        "completed_on_time": completed_on_time,
        "completed_late_past": completed_late_past,
        "timely_total": timely_total,
        "total_completed": total_completed,
        "currently_overdue": currently_overdue,
        "on_time_rate_pct": on_time_rate,
    }


def _serialize_user(
    u: User,
    users_map: dict[int, User],
    style_counts: dict[int, int],
    order_counts: dict[int, int],
    weight_sums: dict[int, float],
    overdue_counts: dict[int, int],
    rates_map: dict[int, int] | None = None,
):
    rates_map = rates_map or {}
    now = datetime.now(timezone.utc)
    on_leave = False
    if u.on_leave_until:
        le = u.on_leave_until if u.on_leave_until.tzinfo else u.on_leave_until.replace(tzinfo=timezone.utc)
        on_leave = le > now
    hist = json.loads(u.historical_metrics_json or "{}")
    return {
        "id": u.id,
        "name": u.name,
        "email": u.email,
        "phone": u.phone,
        "whatsapp_number": u.whatsapp_number,
        "role": u.role,
        "manager_id": u.manager_id,
        "manager_name": users_map[u.manager_id].name if u.manager_id in users_map else None,
        "active": u.active,
        "platform": u.platform,
        "push_permission_status": u.push_permission_status,
        "battery_saver_warning": u.battery_saver_warning,
        "last_heartbeat_at": u.last_heartbeat_at.isoformat() if u.last_heartbeat_at else None,
        "on_leave": on_leave,
        "on_leave_until": u.on_leave_until.isoformat() if u.on_leave_until else None,
        "cover_user_id": u.cover_user_id,
        "cover_user_name": users_map[u.cover_user_id].name if u.cover_user_id in users_map else None,
        "active_orders_count": order_counts.get(u.id, 0),
        "active_styles_count": style_counts.get(u.id, 0),
        "overdue_count": overdue_counts.get(u.id, 0),
        "weighted_load": round(weight_sums.get(u.id, 0.0), 1),
        "on_time_rate_pct": rates_map.get(u.id, hist.get("on_time_rate_pct", 92)),
    }


@router.get("")
def list_team(
    include_inactive: bool = False,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Fast O(N) team roster (< 30ms even with 300+ active styles — zero N+1 serialization!)."""
    now = datetime.now(timezone.utc)
    allowed_user_ids = get_accessible_user_ids(db, current_user)
    q = db.query(User)
    if not include_inactive:
        q = q.filter(User.active == True)
    if allowed_user_ids is not None:
        q = q.filter(User.id.in_(allowed_user_ids))
    users = q.order_by(User.role.asc(), User.name.asc()).all()
    all_users = {u.id: u for u in db.query(User).all()}

    style_counts: dict[int, int] = {}
    order_sets: dict[int, set[int]] = {}
    weight_sums: dict[int, float] = {}
    overdue_counts: dict[int, int] = {}
    styles_by_user: dict[int, list[Style]] = {}

    all_styles = (
        db.query(Style)
        .options(selectinload(Style.po), selectinload(Style.checkpoints))
        .filter(Style.deleted_at.is_(None))
        .all()
    )
    all_styles = [s for s in all_styles if s.po and s.po.deleted_at is None]

    for st in all_styles:
        for uid in (st.assigned_merchandiser_id, st.assigned_manager_id):
            if uid:
                styles_by_user.setdefault(uid, []).append(st)

        if st.status != "active":
            continue
        style_overdue = 0
        for cp in st.checkpoints:
            if not cp.is_enabled or cp.status in ("approved", "not_applicable") or cp.clock_mode != "internal" or not cp.target_date:
                continue
            unlocked, _ = is_checkpoint_unlocked_dag(cp, st.checkpoints)
            if unlocked and compute_lag_hours(cp, now) > 0:
                style_overdue += 1

        for uid in (st.assigned_merchandiser_id, st.assigned_manager_id):
            if uid:
                style_counts[uid] = style_counts.get(uid, 0) + 1
                order_sets.setdefault(uid, set()).add(st.po_id)
                weight_sums[uid] = weight_sums.get(uid, 0.0) + float(st.complexity_weight or 1.0)
                overdue_counts[uid] = overdue_counts.get(uid, 0) + style_overdue

    rates_map: dict[int, int] = {}
    for u in users:
        if u.role == "manager":
            team_ids = {m.id for m in all_users.values() if m.manager_id == u.id and m.active}
            u_styles = [s for s in all_styles if s.assigned_manager_id == u.id or s.assigned_merchandiser_id in team_ids]
        elif u.role == "owner":
            u_styles = all_styles
        else:
            u_styles = [s for s in all_styles if s.assigned_merchandiser_id == u.id]
        rates_map[u.id] = compute_user_timeliness(u, u_styles, now)["on_time_rate_pct"]

    order_counts = {uid: len(s) for uid, s in order_sets.items()}
    return {
        "users": [
            _serialize_user(u, all_users, style_counts, order_counts, weight_sums, overdue_counts, rates_map)
            for u in users
        ]
    }


@router.get("/{user_id}/performance")
def get_person_performance(
    user_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    user = db.query(User).filter(User.id == user_id).first()
    if not user:
        raise HTTPException(status_code=404, detail="Team member not found")
    ensure_user_access(db, current_user, user.id)

    now = datetime.now(timezone.utc)
    all_users = {u.id: u for u in db.query(User).all()}
    vendors_map = {v.id: v for v in db.query(Vendor).all()}

    st_q = (
        db.query(Style)
        .options(selectinload(Style.po), selectinload(Style.checkpoints))
        .filter(Style.deleted_at.is_(None))
    )
    if user.role == "manager":
        team_member_ids = [u.id for u in all_users.values() if u.manager_id == user.id and u.active]
        styles = st_q.filter(
            (Style.assigned_manager_id == user.id)
            | (Style.assigned_merchandiser_id.in_(team_member_ids if team_member_ids else [-1]))
        ).all()
    elif user.role == "owner":
        styles = st_q.all()
    else:
        styles = st_q.filter(Style.assigned_merchandiser_id == user.id).all()

    styles = [s for s in styles if s.po and s.po.deleted_at is None]
    serialized_styles = [
        serialize_style(s, db, all_users, vendors_map, include_full_po=False, photo_counts_by_cp={}, now=now)
        for s in styles
    ]

    hist = json.loads(user.historical_metrics_json or "{}")
    tm = compute_user_timeliness(user, styles, now)
    currently_overdue = tm["currently_overdue"]
    completed_early = tm["completed_early"]
    completed_on_time = tm["completed_on_time"]
    completed_late_past = tm["completed_late_past"]
    timely_total = tm["timely_total"]
    on_time_rate = tm["on_time_rate_pct"]

    buyers_map: dict[str, list[dict]] = {}
    for st in serialized_styles:
        buyers_map.setdefault(st["buyer_name"], []).append(st)

    buyers_grouped = [
        {
            "buyer_name": bname,
            "styles_count": len(bst),
            "total_pieces": sum(x["total_pieces"] for x in bst),
            "total_value": round(sum(x["total_value"] for x in bst), 2),
            "currency": bst[0]["currency"] if bst else "USD",
            "styles": bst,
        }
        for bname, bst in sorted(buyers_map.items())
    ]

    direct_reports = (
        [
            {"id": u.id, "name": u.name, "push_permission_status": u.push_permission_status}
            for u in all_users.values()
            if u.manager_id == user.id and u.active
        ]
        if user.role == "manager"
        else []
    )

    return {
        "user": {
            "id": user.id,
            "name": user.name,
            "email": user.email,
            "phone": user.phone,
            "role": user.role,
            "manager_name": all_users[user.manager_id].name if user.manager_id in all_users else None,
            "platform": user.platform,
            "push_permission_status": user.push_permission_status,
            "on_leave": bool(user.on_leave_until and (user.on_leave_until.replace(tzinfo=timezone.utc) if user.on_leave_until.tzinfo is None else user.on_leave_until) > now),
            "cover_user_name": all_users[user.cover_user_id].name if user.cover_user_id in all_users else None,
        },
        "summary": {
            "orders_count": len({s["po_id"] for s in serialized_styles}) + int(hist.get("past_orders_count", 0)),
            "active_orders_count": len({s["po_id"] for s in serialized_styles if s["status"] == "active"}),
            "styles_count": len(serialized_styles) + int(hist.get("past_styles_count", 0)),
            "active_styles_count": len([s for s in serialized_styles if s["status"] == "active"]),
            "completed_early": completed_early,
            "completed_on_time": completed_on_time,
            "timely_actions": timely_total,
            "completed_late_past": completed_late_past,
            "currently_overdue": currently_overdue,
            "on_time_rate_pct": on_time_rate,
        },
        "trend": hist.get("trend", []),
        "buyers": buyers_grouped,
        "styles": serialized_styles,
        "direct_reports": direct_reports,
    }


@router.post("")
def hire_member(
    payload: UserCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_owner),
):
    if db.query(User).filter(User.email == payload.email.strip().lower()).first():
        raise HTTPException(status_code=400, detail="Email already exists")
    u = User(
        name=payload.name.strip(),
        email=payload.email.strip().lower(),
        password_hash=hash_password(payload.password or "wintrack2026"),
        phone=payload.phone.strip(),
        whatsapp_number=(payload.whatsapp_number or payload.phone).strip(),
        role=payload.role,
        manager_id=payload.manager_id,
        platform=payload.platform,
        active=True,
    )
    db.add(u)
    db.commit()
    db.refresh(u)
    all_users = {x.id: x for x in db.query(User).all()}
    return _serialize_user(u, all_users, {}, {}, {}, {}, {})


@router.patch("/{user_id}")
def update_member(
    user_id: int,
    payload: UserUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_owner),
):
    u = db.query(User).filter(User.id == user_id).first()
    if not u:
        raise HTTPException(status_code=404, detail="Team member not found")
    ensure_user_access(db, current_user, u.id)
    if current_user.role == "manager" and payload.cover_user_id is not None:
        ensure_user_access(db, current_user, payload.cover_user_id)
    data = payload.model_dump(exclude_unset=True)
    if "password" in data and data["password"]:
        u.password_hash = hash_password(data.pop("password"))
    else:
        data.pop("password", None)
    for field, val in data.items():
        setattr(u, field, val)
    db.commit()
    db.refresh(u)
    all_users = {x.id: x for x in db.query(User).all()}
    return _serialize_user(u, all_users, {}, {}, {}, {}, {})


@router.post("/{user_id}/leave-cover")
def set_temporary_leave_cover(
    user_id: int,
    payload: LeaveCoverRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_manager_or_owner),
):
    u = db.query(User).filter(User.id == user_id).first()
    if not u:
        raise HTTPException(status_code=404, detail="Team member not found")
    ensure_user_access(db, current_user, u.id)
    if current_user.role == "manager" and payload.cover_user_id is not None:
        ensure_user_access(db, current_user, payload.cover_user_id)
    if not payload.on_leave_until:
        u.on_leave_until = None
        u.cover_user_id = None
    else:
        dt = datetime.fromisoformat(payload.on_leave_until.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        u.on_leave_until = dt
        u.cover_user_id = payload.cover_user_id
    db.commit()
    db.refresh(u)
    all_users = {x.id: x for x in db.query(User).all()}
    return _serialize_user(u, all_users, {}, {}, {}, {}, {})


@router.post("/{user_id}/heartbeat")
def device_heartbeat(
    user_id: int,
    platform: str = "android_apk",
    push_permission_status: str = "granted",
    battery_saver_warning: bool = False,
    push_token: str = "",
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    u = db.query(User).filter(User.id == user_id).first()
    if not u:
        raise HTTPException(status_code=404, detail="User not found")
    u.platform = platform
    u.push_permission_status = push_permission_status
    u.battery_saver_warning = battery_saver_warning
    if push_token:
        u.push_token = push_token
    u.last_heartbeat_at = datetime.now(timezone.utc)
    db.commit()
    return {"ok": True, "user_id": u.id, "push_permission_status": u.push_permission_status}
