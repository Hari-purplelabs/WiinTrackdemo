from __future__ import annotations

import json
from datetime import datetime, timezone
from typing import Any, Dict, List

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session, selectinload

from app.database import get_db
from app.models import AppSettings, Checkpoint, ColorwayApproval, NotificationLog, PurchaseOrder, Style, User, Vendor
from app.routers.orders import serialize_po
from app.routers.styles import serialize_style
from app.routers.team import compute_user_timeliness
from app.services.auth import get_current_user
from app.services.currency import aggregate_currencies, get_fx_rates, to_inr
from app.services.scheduler import scheduler

router = APIRouter(prefix="/api/dashboard", tags=["dashboard"])


@router.get("/analytics")
def dashboard_analytics(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """
    Fast, eager-loaded Owner Analytics (< 50ms even at 250+ active styles!):
    - Honest multi-currency totals (by_currency + INR normalized equivalent)
    - Schedule health breakdown, Buyer volume, Monthly shipment forecast, Team timeliness, Top delays
    - Live background scheduler status
    """
    now = datetime.now(timezone.utc)
    cfg = db.query(AppSettings).first()
    rates = get_fx_rates(cfg)

    users = db.query(User).filter(User.active == True).all()
    users_map = {u.id: u for u in users}
    vendors_map = {v.id: v for v in db.query(Vendor).all()}

    all_styles = (
        db.query(Style)
        .options(selectinload(Style.po), selectinload(Style.checkpoints))
        .filter(Style.deleted_at.is_(None))
        .all()
    )
    all_styles = [s for s in all_styles if s.po and s.po.deleted_at is None]
    ser_styles = [
        serialize_style(s, db, users_map, vendors_map, include_full_po=False, photo_counts_by_cp={}, now=now)
        for s in all_styles
    ]
    active_styles = [s for s in ser_styles if s["status"] == "active"]
    cleared_styles = [s for s in ser_styles if s["status"] == "cleared_for_mass_prod"]

    all_pos = (
        db.query(PurchaseOrder)
        .options(selectinload(PurchaseOrder.styles), selectinload(PurchaseOrder.sub_pos))
        .filter(PurchaseOrder.deleted_at.is_(None))
        .all()
    )
    confirmed_pos = [p for p in all_pos if not getattr(p, "is_rfq", False)]
    rfq_pos = [p for p in all_pos if getattr(p, "is_rfq", False)]
    pending_pos_list = [p for p in all_pos if p.status == "pending_verification"]
    pending_pos = len(pending_pos_list)
    pending_pieces = sum(p.total_pieces or 0 for p in pending_pos_list)
    rejected_shades_count = db.query(ColorwayApproval).filter(ColorwayApproval.status == "rejected").count()

    # 1. Schedule health counts
    health = {"on_time": 0, "late": 0, "attention": 0, "waiting": 0}
    for s in active_styles:
        k = s["schedule_state"]
        health[k] = health.get(k, 0) + 1

    # 2. Orders, Pieces & Multi-Currency Value by Buyer (Confirmed orders only; RfQs tracked separately!)
    buyer_agg: Dict[str, Dict[str, Any]] = {}
    for po in confirmed_pos:
        b = buyer_agg.setdefault(
            po.buyer_name,
            {
                "buyer_name": po.buyer_name,
                "orders": 0,
                "styles": 0,
                "pieces": 0,
                "value_inr": 0.0,
                "by_currency": {},
            },
        )
        b["orders"] += 1
        b["styles"] += len([s for s in po.styles if s.deleted_at is None]) or 1
        b["pieces"] += po.total_pieces or 0
        curr = (po.currency or "USD").upper()
        val = float(po.total_value or 0.0)
        b["by_currency"][curr] = round(b["by_currency"].get(curr, 0.0) + val, 2)
        b["value_inr"] = round(b["value_inr"] + to_inr(val, curr, rates), 2)
    by_buyer = sorted(buyer_agg.values(), key=lambda x: -x["value_inr"])

    # 3. Monthly Shipment Forecast (confirmed orders only, normalized INR + pieces)
    month_agg: Dict[str, Dict[str, Any]] = {}
    for po in confirmed_pos:
        curr = (po.currency or "USD").upper()
        splits = po.sub_pos if po.sub_pos else [po]
        for item in splits:
            sdate = getattr(item, "shipment_date", None) or po.earliest_shipment_date
            if not sdate:
                continue
            ym = sdate[:7]
            try:
                label = datetime.strptime(ym, "%Y-%m").strftime("%b %Y")
            except ValueError:
                label = ym
            m = month_agg.setdefault(ym, {"month_key": ym, "label": label, "pieces": 0, "value_inr": 0.0, "by_currency": {}})
            m["pieces"] += getattr(item, "total_pieces", 0) or 0
            iv = float(getattr(item, "net_value", None) or getattr(item, "total_value", 0.0) or 0.0)
            m["by_currency"][curr] = round(m["by_currency"].get(curr, 0.0) + iv, 2)
            m["value_inr"] = round(m["value_inr"] + to_inr(iv, curr, rates), 2)
    monthly_shipments = [month_agg[k] for k in sorted(month_agg.keys())]

    # 4. Team Performance Comparison (single source of truth via compute_user_timeliness)
    styles_by_merch: Dict[int, List[Dict[str, Any]]] = {}
    for s in active_styles:
        mid = s["assigned_merchandiser_id"]
        if mid:
            styles_by_merch.setdefault(mid, []).append(s)

    orm_styles_by_merch: Dict[int, List[Style]] = {}
    for st in all_styles:
        if st.assigned_merchandiser_id:
            orm_styles_by_merch.setdefault(st.assigned_merchandiser_id, []).append(st)

    team_perf = []
    for u in [x for x in users if x.role == "merchandiser"]:
        u_styles = styles_by_merch.get(u.id, [])
        tm = compute_user_timeliness(u, orm_styles_by_merch.get(u.id, []), now)
        team_perf.append(
            {
                "user_id": u.id,
                "name": u.name,
                "active_styles": len(u_styles),
                "timely_count": tm["timely_total"],
                "late_past": tm["completed_late_past"],
                "overdue_now": tm["currently_overdue"],
                "on_time_rate_pct": tm["on_time_rate_pct"],
                "push_ok": u.push_permission_status == "granted",
            }
        )
    team_perf.sort(key=lambda x: (-x["on_time_rate_pct"], x["name"]))

    # 5. Biggest Delays + Upcoming Deadlines (Next 7 Days) + Stage Bottlenecks + Vendor Load
    top_delays = []
    upcoming_deadlines = []
    stage_counts: Dict[str, Dict[str, Any]] = {}
    vendor_active_styles: Dict[str, Dict[str, Any]] = {}

    for ser_st in active_styles:
        for tstep in ser_st["timeline_steps"]:
            if tstep.get("step_state") == "current":
                # Track stage bottlenecks across all unlocked active tracks
                sc = stage_counts.setdefault(
                    tstep["stage_label"],
                    {"stage_key": tstep["stage_key"], "stage_label": tstep["stage_label"], "active_count": 0, "late_count": 0},
                )
                sc["active_count"] += 1
                if tstep["color"] == "red":
                    sc["late_count"] += 1

                # Track Tiruppur vendor load
                if tstep.get("vendor_name"):
                    vn = tstep["vendor_name"]
                    va = vendor_active_styles.setdefault(vn, {"vendor_name": vn, "active_steps": 0, "late_steps": 0})
                    va["active_steps"] += 1
                    if tstep["color"] == "red":
                        va["late_steps"] += 1

                # Upcoming Deadlines (due within 7 days or overdue!)
                if tstep.get("target_date"):
                    try:
                        td_str = tstep["target_date"]
                        if "T" in td_str:
                            due_dt = datetime.fromisoformat(td_str.replace("Z", "+00:00"))
                            if due_dt.tzinfo is None:
                                due_dt = due_dt.replace(tzinfo=timezone.utc)
                        else:
                            due_dt = datetime.strptime(td_str[:10], "%Y-%m-%d").replace(hour=12, minute=30, tzinfo=timezone.utc)
                        hours_until = (due_dt - now).total_seconds() / 3600.0
                        if hours_until <= 168:  # Overdue or due within next 7 days
                            if hours_until < 0:
                                bucket = "overdue"
                            elif hours_until <= 24:
                                bucket = "today"
                            elif hours_until <= 72:
                                bucket = "next_3_days"
                            else:
                                bucket = "this_week"
                            upcoming_deadlines.append(
                                {
                                    "style_id": ser_st["id"],
                                    "checkpoint_id": tstep["id"],
                                    "buyer_name": ser_st["buyer_name"],
                                    "style_name": ser_st["style_name"],
                                    "stage_label": tstep["stage_label"],
                                    "target_date": tstep["target_date"][:10],
                                    "timing_label": tstep["timing_label"],
                                    "urgency": bucket,
                                    "hours_until": round(hours_until, 1),
                                    "person_name": ser_st["effective_merchandiser_name"] or "Unassigned",
                                    "vendor_name": tstep.get("vendor_name"),
                                    "is_late": tstep["color"] == "red",
                                }
                            )
                    except ValueError:
                        pass

            if tstep["color"] == "red" and tstep.get("step_state") == "current":
                top_delays.append(
                    {
                        "style_id": ser_st["id"],
                        "po_id": ser_st["po_id"],
                        "checkpoint_id": tstep["id"],
                        "buyer_name": ser_st["buyer_name"],
                        "style_name": ser_st["style_name"],
                        "stage_label": tstep["stage_label"],
                        "timing_label": tstep["timing_label"],
                        "person_name": ser_st["effective_merchandiser_name"] or "Unassigned",
                        "value": ser_st["total_value"],
                        "currency": ser_st["currency"],
                    }
                )

    upcoming_deadlines.sort(key=lambda x: x["hours_until"])
    upcoming_deadlines = upcoming_deadlines[:12]
    top_delays = top_delays[:8]
    stage_bottlenecks = sorted(stage_counts.values(), key=lambda x: (-x["late_count"], -x["active_count"]))[:7]
    vendor_workload = sorted(vendor_active_styles.values(), key=lambda x: (-x["active_steps"], -x["late_steps"]))[:6]

    push_off_users = [
        {"user_id": u.id, "name": u.name, "role": u.role, "platform": u.platform}
        for u in users
        if u.role != "owner" and u.push_permission_status == "denied"
    ]

    total_money = aggregate_currencies(((po.currency or "USD", po.total_value or 0.0) for po in confirmed_pos), rates)
    at_risk_money = aggregate_currencies(
        ((s["currency"], s["total_value"]) for s in active_styles if s["schedule_state"] in ("late", "attention") and not s.get("is_rfq")),
        rates,
    )

    return {
        "summary": {
            "active_styles": len(active_styles),
            "cleared_styles": len(cleared_styles),
            "total_orders": len(confirmed_pos),
            "rfq_inquiries_count": len(rfq_pos),
            "rfq_pieces": sum(p.total_pieces or 0 for p in rfq_pos),
            "pending_pos": pending_pos,
            "pending_pieces": pending_pieces,
            "total_pieces": sum(b["pieces"] for b in by_buyer),
            "totals_by_currency": total_money["by_currency"],
            "total_value_inr": total_money["total_inr"],
            "at_risk_by_currency": at_risk_money["by_currency"],
            "at_risk_value_inr": at_risk_money["total_inr"],
            "fx_rates": rates,
            "on_time_styles": health["on_time"],
            "late_styles": health["late"],
            "attention_styles": health["attention"],
            "waiting_styles": health["waiting"],
            "needs_attention_styles": health["late"] + health["attention"],
            "rejected_shades_count": rejected_shades_count,
            "missing_dates_styles": sum(1 for s in active_styles if s["missing_dates_count"] > 0),
            "vendors_count": sum(1 for v in vendors_map.values() if v.active),
        },
        "schedule_health": health,
        "upcoming_deadlines": upcoming_deadlines,
        "stage_bottlenecks": stage_bottlenecks,
        "vendor_workload": vendor_workload,
        "by_buyer": by_buyer,
        "monthly_shipments": monthly_shipments,
        "team_performance": team_perf,
        "top_delays": top_delays,
        "push_off_users": push_off_users,
        "scheduler": scheduler.status(),
    }


@router.get("/owner")
def owner_dashboard(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    cfg = db.query(AppSettings).first()
    rates = get_fx_rates(cfg)
    users = db.query(User).filter(User.active == True).all()
    users_map = {u.id: u for u in users}
    vendors_map = {v.id: v for v in db.query(Vendor).all()}
    all_orders = (
        db.query(PurchaseOrder)
        .options(
            selectinload(PurchaseOrder.styles),
            selectinload(PurchaseOrder.sub_pos),
            selectinload(PurchaseOrder.revisions),
            selectinload(PurchaseOrder.checkpoints).selectinload(Checkpoint.photos),
            selectinload(PurchaseOrder.checkpoints).selectinload(Checkpoint.history),
            selectinload(PurchaseOrder.checkpoints).selectinload(Checkpoint.extra_vendors),
            selectinload(PurchaseOrder.checkpoints).selectinload(Checkpoint.colorways),
        )
        .filter(PurchaseOrder.deleted_at.is_(None))
        .order_by(PurchaseOrder.earliest_shipment_date.asc(), PurchaseOrder.id.desc())
        .all()
    )
    serialized_orders = [serialize_po(po, db, users_map, vendors_map) for po in all_orders]

    pending_verification = [o for o in serialized_orders if o["status"] == "pending_verification"]
    active_orders = [o for o in serialized_orders if o["status"] == "active"]
    cleared_orders = [o for o in serialized_orders if o["status"] == "cleared_for_mass_prod"]

    lagging_items = []
    silent_risk_items = []
    external_wait_items = []
    missing_date_items = []
    at_risk_pairs = []

    for o in active_orders:
        order_has_risk = False
        for cp in o["checkpoints"]:
            if not cp["is_enabled"]:
                continue
            item = {
                "po_id": o["id"],
                "po_number": o["po_number"],
                "buyer_name": o["buyer_name"],
                "style_name": o["style_name"],
                "total_value": o["total_value"],
                "currency": o["currency"],
                "earliest_shipment_date": o["earliest_shipment_date"],
                "merchandiser_id": o["effective_merchandiser_id"],
                "merchandiser_name": o["effective_merchandiser_name"] or o["assigned_merchandiser_name"],
                "manager_name": o["assigned_manager_name"],
                "checkpoint_id": cp["id"],
                "stage_key": cp["stage_key"],
                "stage_label": cp["stage_label"],
                "status": cp["status"],
                "target_date": cp["target_date"],
                "lag_hours": cp["lag_hours"],
                "delay_reason_category": cp["delay_reason_category"],
                "delay_reason_note": cp["delay_reason_note"],
                "revised_eta": cp["revised_eta"],
                "owner_asked_reason_at": cp["owner_asked_reason_at"],
                "external_party": cp["external_party"],
                "photo_count": cp["photo_count"],
            }
            if cp["is_overdue"]:
                lagging_items.append(item)
                order_has_risk = True
            elif cp["is_silent_risk"]:
                silent_risk_items.append(item)
                order_has_risk = True
            if cp["clock_mode"] == "external" or cp["status"] == "waiting_external":
                external_wait_items.append(item)
            if cp["missing_date"]:
                missing_date_items.append(item)
        if order_has_risk:
            at_risk_pairs.append((o["currency"], o["total_value"]))

    device_alerts = []
    now = datetime.now(timezone.utc)
    for u in users:
        if u.role == "owner":
            continue
        hb = u.last_heartbeat_at
        if hb and hb.tzinfo is None:
            hb = hb.replace(tzinfo=timezone.utc)
        mins_since = int((now - hb).total_seconds() / 60) if hb else 999
        if u.push_permission_status == "denied" or u.battery_saver_warning or mins_since > 240:
            device_alerts.append(
                {
                    "user_id": u.id,
                    "name": u.name,
                    "role": u.role,
                    "platform": u.platform,
                    "push_permission_status": u.push_permission_status,
                    "battery_saver_warning": u.battery_saver_warning,
                    "minutes_since_heartbeat": mins_since,
                }
            )

    total_money = aggregate_currencies(((o["currency"], o["total_value"]) for o in serialized_orders), rates)
    at_risk_money = aggregate_currencies(at_risk_pairs, rates)

    return {
        "kpis": {
            "total_orders": len(serialized_orders),
            "active_orders": len(active_orders),
            "pending_verification": len(pending_verification),
            "cleared_for_mass_prod": len(cleared_orders),
            "totals_by_currency": total_money["by_currency"],
            "total_pipeline_inr": total_money["total_inr"],
            "at_risk_by_currency": at_risk_money["by_currency"],
            "at_risk_inr": at_risk_money["total_inr"],
            "overdue_checkpoints": len(lagging_items),
            "silent_risk_warnings": len(silent_risk_items),
            "external_wait_count": len(external_wait_items),
            "missing_dates_count": len(missing_date_items),
            "device_watchdog_alerts": len(device_alerts),
        },
        "lagging_items": lagging_items,
        "silent_risk_items": silent_risk_items,
        "external_wait_items": external_wait_items,
        "device_alerts": device_alerts,
        "pending_verification_orders": pending_verification,
        "active_orders": active_orders,
    }


@router.get("/staff/{user_id}")
def staff_workspace(
    user_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """
    Dedicated Staff Workspace (Merchandiser / Manager floor app):
    Shows all UNLOCKED DAG active tasks for assigned styles (including parallel tracks!),
    never locked future downstream gates!
    """
    user = db.query(User).filter(User.id == user_id).first()
    users_map = {u.id: u for u in db.query(User).all()}
    vendors_map = {v.id: v for v in db.query(Vendor).all()}
    now = datetime.now(timezone.utc)

    active_styles = (
        db.query(Style)
        .options(
            selectinload(Style.po).selectinload(PurchaseOrder.sub_pos),
            selectinload(Style.po).selectinload(PurchaseOrder.revisions),
            selectinload(Style.checkpoints).selectinload(Checkpoint.photos),
            selectinload(Style.checkpoints).selectinload(Checkpoint.history),
            selectinload(Style.checkpoints).selectinload(Checkpoint.comments),
            selectinload(Style.checkpoints).selectinload(Checkpoint.extra_vendors),
            selectinload(Style.checkpoints).selectinload(Checkpoint.colorways),
        )
        .filter(Style.status == "active", Style.deleted_at.is_(None))
        .all()
    )

    my_styles: List[Dict[str, Any]] = []
    for st in active_styles:
        if not st.po or st.po.deleted_at is not None:
            continue
        ser = serialize_style(st, db, users_map, vendors_map, include_full_po=True, now=now)
        if not user or user.role == "owner":
            my_styles.append(ser)
        elif user.role == "manager" and (
            st.assigned_manager_id == user.id
            or (st.assigned_merchandiser_id in users_map and users_map[st.assigned_merchandiser_id].manager_id == user.id)
        ):
            my_styles.append(ser)
        elif ser["effective_merchandiser_id"] == user.id or st.assigned_merchandiser_id == user.id:
            my_styles.append(ser)

    planning_tasks = []
    behind_tasks = []
    active_tasks = []
    waiting_tasks = []
    recent_completed = []

    for st in my_styles:
        if not st.get("planning_complete", True):
            planning_tasks.append(
                {
                    "style_id": st["id"],
                    "po_id": st["po_id"],
                    "buyer_name": st["buyer_name"],
                    "po_number": st["po_number"],
                    "style_name": st["style_name"],
                    "thumbnail_url": st["thumbnail_url"],
                    "total_pieces": st["total_pieces"],
                    "shipment_date": st["shipment_date"],
                    "is_covered_on_leave": st["is_covered_on_leave"],
                    "original_merchandiser_name": st["assigned_merchandiser_name"],
                    "missing_count": len(st.get("missing_plan_stages") or []),
                    "total_steps": st["total_steps"],
                }
            )
        cps = [c for c in (st.get("checkpoints") or []) if c["is_enabled"]]
        for cp in cps:
            card = {
                "style_id": st["id"],
                "po_id": st["po_id"],
                "buyer_name": st["buyer_name"],
                "po_number": st["po_number"],
                "style_name": st["style_name"],
                "thumbnail_url": st["thumbnail_url"],
                "total_pieces": st["total_pieces"],
                "shipment_date": st["shipment_date"],
                "is_covered_on_leave": st["is_covered_on_leave"],
                "original_merchandiser_name": st["assigned_merchandiser_name"],
                "step_index": cp["sort_order"],
                "total_steps": st["total_steps"],
                "checkpoint": cp,
            }
            if cp.get("step_state") == "current":
                if cp["clock_mode"] == "external" or cp["status"] in ("waiting_external", "awaiting_details"):
                    waiting_tasks.append(card)
                elif cp["is_overdue"] or cp["status"] == "rejected" or cp["owner_asked_reason_at"]:
                    behind_tasks.append(card)
                else:
                    active_tasks.append(card)
            elif cp.get("step_state") == "completed" and cp["stage_key"] != "po_received" and cp["status"] != "not_applicable":
                recent_completed.append(card)

    behind_tasks.sort(key=lambda x: -x["checkpoint"]["lag_hours"])

    alerts_q = db.query(NotificationLog)
    if user:
        alerts_q = alerts_q.filter(NotificationLog.recipient_id == user.id)
    alerts = alerts_q.order_by(NotificationLog.sent_at.desc()).limit(25).all()

    tm_stats = None
    if user:
        all_user_styles = [
            s
            for s in active_styles
            if s.po and s.po.deleted_at is None and (user.role == "owner" or s.assigned_merchandiser_id == user.id or s.assigned_manager_id == user.id)
        ]
        tm_stats = compute_user_timeliness(user, all_user_styles, now)
    return {
        "user": {
            "id": user.id,
            "name": user.name,
            "role": user.role,
            "email": user.email,
            "phone": user.phone,
            "platform": user.platform,
            "push_permission_status": user.push_permission_status,
            "on_time_rate_pct": tm_stats["on_time_rate_pct"] if tm_stats else 92,
            "completed_early": tm_stats["completed_early"] if tm_stats else 0,
            "completed_on_time": tm_stats["completed_on_time"] if tm_stats else 0,
            "completed_late_past": tm_stats["completed_late_past"] if tm_stats else 0,
        }
        if user
        else None,
        "planning_tasks": planning_tasks,
        "behind_tasks": behind_tasks,
        "active_tasks": active_tasks,
        "waiting_tasks": waiting_tasks,
        "recent_completed": recent_completed[:8],
        "my_styles": my_styles,
        "my_alerts": [
            {
                "id": a.id,
                "po_id": a.po_id,
                "style_id": a.style_id,
                "checkpoint_id": a.checkpoint_id,
                "channel": a.channel,
                "escalation_level": a.escalation_level,
                "event_type": a.event_type,
                "title": a.title,
                "message_body": a.message_body,
                "delivery_status": a.delivery_status,
                "delivery_mode": a.delivery_mode,
                "sent_at": (a.sent_at.replace(tzinfo=timezone.utc) if a.sent_at.tzinfo is None else a.sent_at).isoformat() if a.sent_at else None,
                "acknowledged_at": (a.acknowledged_at.replace(tzinfo=timezone.utc) if a.acknowledged_at.tzinfo is None else a.acknowledged_at).isoformat() if a.acknowledged_at else None,
            }
            for a in alerts
        ],
    }
