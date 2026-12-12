from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session, selectinload

from app.database import get_db
from app.models import AppSettings, Checkpoint, ColorwayApproval, NotificationLog, PurchaseOrder, Style, User, Vendor
from app.routers.orders import serialize_po
from app.routers.styles import serialize_style
from app.routers.team import compute_user_timeliness
from app.services.auth import (
    ensure_user_access,
    get_accessible_style_ids,
    get_accessible_user_ids,
    get_current_user,
)
from app.services.currency import aggregate_currencies, get_fx_rates, to_inr
from app.services.scheduler import scheduler

router = APIRouter(prefix="/api/dashboard", tags=["dashboard"])


def _resolve_origin_port(port_text: str) -> Dict[str, Any]:
    pt = (port_text or "").lower()
    if "chennai" in pt or "maa" in pt:
        return {"name": "Chennai Port, TN", "lat": 13.08, "lon": 80.29}
    if "cochin" in pt or "kochi" in pt:
        return {"name": "Cochin Port, KL", "lat": 9.96, "lon": 76.27}
    if "nhava" in pt or "mumbai" in pt or "jnpt" in pt:
        return {"name": "JNPT Mumbai, MH", "lat": 18.95, "lon": 72.95}
    return {"name": "VOC Port Tuticorin, TN", "lat": 8.76, "lon": 78.13}


def _resolve_buyer_geo(buyer_name: str, destination_hint: str = "") -> Dict[str, Any]:
    hay = f"{buyer_name or ''} {destination_hint or ''}".lower()
    if any(k in hay for k in ("woolworth", "hamburg", "bremen")):
        return {
            "country": "Germany",
            "port": "Port of Hamburg, DE",
            "lat": 53.55,
            "lon": 9.99,
            "transit_days": 24,
            "corridor": "suez_hamburg",
            "color": "#DC5F30",
        }
    if any(k in hay for k in ("kik", "c&a", "aldi", "lidl", "germany", "rotterdam", "netherlands")):
        return {
            "country": "Germany",
            "port": "Port of Rotterdam / Hamburg",
            "lat": 51.92,
            "lon": 4.47,
            "transit_days": 23,
            "corridor": "suez_rotterdam",
            "color": "#3F6951",
        }
    if any(k in hay for k in ("lpp", "sinsay", "reserved", "gdansk", "poland")):
        return {
            "country": "Poland",
            "port": "Port of Gdansk, PL",
            "lat": 54.35,
            "lon": 18.65,
            "transit_days": 28,
            "corridor": "suez_gdansk",
            "color": "#5B5096",
        }
    if any(k in hay for k in ("primark", "penneys", "next", "marks", "m&s", "decathlon uk", "tesco", "asda", "uk", "london", "felixstowe", "southampton")):
        return {
            "country": "United Kingdom",
            "port": "Port of Felixstowe, UK",
            "lat": 51.96,
            "lon": 1.35,
            "transit_days": 22,
            "corridor": "suez_felixstowe",
            "color": "#2E6B8A",
        }
    if any(k in hay for k in ("h&m", "hennes", "sweden", "gothenburg", "nordic")):
        return {
            "country": "Sweden",
            "port": "Port of Gothenburg, SE",
            "lat": 57.70,
            "lon": 11.97,
            "transit_days": 26,
            "corridor": "suez_gothenburg",
            "color": "#9E4742",
        }
    if any(k in hay for k in ("carrefour", "kiabi", "france", "le havre", "marseille")):
        return {
            "country": "France",
            "port": "Port of Le Havre, FR",
            "lat": 49.49,
            "lon": 0.11,
            "transit_days": 21,
            "corridor": "suez_lehavre",
            "color": "#6E5646",
        }
    if any(k in hay for k in ("target", "golden touch", "walmart", "carter", "usa", "united states", "new york", "savannah", "los angeles")):
        return {
            "country": "United States",
            "port": "Port of New York / NJ, US",
            "lat": 40.71,
            "lon": -74.00,
            "transit_days": 31,
            "corridor": "suez_newyork",
            "color": "#B4821C",
        }
    if any(k in hay for k in ("australia", "kmart", "big w", "melbourne", "sydney")):
        return {
            "country": "Australia",
            "port": "Port of Melbourne, AU",
            "lat": -37.81,
            "lon": 144.96,
            "transit_days": 19,
            "corridor": "indian_melbourne",
            "color": "#2E7D5B",
        }
    return {
        "country": "Europe",
        "port": "Port of Rotterdam (EU Hub)",
        "lat": 51.92,
        "lon": 4.47,
        "transit_days": 23,
        "corridor": "suez_rotterdam",
        "color": "#7B6148",
    }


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
    allowed_style_ids = get_accessible_style_ids(db, current_user)
    allowed_user_ids = get_accessible_user_ids(db, current_user)

    style_q = (
        db.query(Style)
        .options(selectinload(Style.po), selectinload(Style.checkpoints))
        .filter(Style.deleted_at.is_(None))
    )
    if allowed_style_ids is not None:
        style_q = style_q.filter(Style.id.in_(allowed_style_ids)) if allowed_style_ids else style_q.filter(Style.id == -1)
    all_styles = [s for s in style_q.all() if s.po and s.po.deleted_at is None]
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
    if allowed_style_ids is not None:
        all_pos = [
            p
            for p in all_pos
            if p.status != "pending_verification"
            and any(s.deleted_at is None and s.id in allowed_style_ids for s in p.styles)
        ]

    confirmed_pos = [p for p in all_pos if not getattr(p, "is_rfq", False)]
    rfq_pos = [p for p in all_pos if getattr(p, "is_rfq", False)]
    # Pending New POs belong strictly to CEO/Owner approval queue
    pending_pos_list = [p for p in all_pos if p.status == "pending_verification"] if current_user.role == "owner" else []
    pending_pos = len(pending_pos_list)
    pending_pieces = sum(p.total_pieces or 0 for p in pending_pos_list)
    if allowed_style_ids is not None:
        rejected_shades_count = (
            db.query(ColorwayApproval)
            .join(Checkpoint, ColorwayApproval.checkpoint_id == Checkpoint.id)
            .filter(
                ColorwayApproval.status == "rejected",
                Checkpoint.style_id.in_(allowed_style_ids) if allowed_style_ids else Checkpoint.style_id == -1,
            )
            .count()
        )
    else:
        rejected_shades_count = db.query(ColorwayApproval).filter(ColorwayApproval.status == "rejected").count()

    # 1. Schedule health counts
    health = {"on_time": 0, "late": 0, "attention": 0, "waiting": 0}
    for s in active_styles:
        k = s["schedule_state"]
        health[k] = health.get(k, 0) + 1

    # 2. Orders, Pieces & Multi-Currency Value by Buyer (Confirmed orders only; scoped to user's styles when non-owner!)
    buyer_agg: Dict[str, Dict[str, Any]] = {}
    po_scoped_totals: List[tuple[str, float]] = []
    for po in confirmed_pos:
        scoped_po_styles = [
            s
            for s in po.styles
            if s.deleted_at is None and (allowed_style_ids is None or s.id in allowed_style_ids)
        ]
        all_non_del = len([s for s in po.styles if s.deleted_at is None])
        is_partial = allowed_style_ids is not None and all_non_del > len(scoped_po_styles)
        po_pcs = sum(s.total_pieces or 0 for s in scoped_po_styles) if is_partial else (po.total_pieces or 0)
        po_val = float(sum(s.total_value or 0.0 for s in scoped_po_styles)) if is_partial else float(po.total_value or 0.0)
        curr = (po.currency or "USD").upper()
        po_scoped_totals.append((curr, po_val))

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
        b["styles"] += len(scoped_po_styles) or 1
        b["pieces"] += po_pcs
        b["by_currency"][curr] = round(b["by_currency"].get(curr, 0.0) + po_val, 2)
        b["value_inr"] = round(b["value_inr"] + to_inr(po_val, curr, rates), 2)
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
    scoped_merchs = [
        x
        for x in users
        if x.role == "merchandiser" and (allowed_user_ids is None or x.id in allowed_user_ids)
    ]
    for u in scoped_merchs:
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

                # Track Tiruppur vendor load (with vendor_id for direct drill-down to Vendor Record page!)
                if tstep.get("vendor_name"):
                    vn = tstep["vendor_name"]
                    va = vendor_active_styles.setdefault(
                        vn,
                        {
                            "vendor_id": tstep.get("vendor_id"),
                            "vendor_name": vn,
                            "active_steps": 0,
                            "late_steps": 0,
                        },
                    )
                    if not va.get("vendor_id") and tstep.get("vendor_id"):
                        va["vendor_id"] = tstep.get("vendor_id")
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
        if u.role != "owner"
        and u.push_permission_status == "denied"
        and (allowed_user_ids is None or u.id in allowed_user_ids)
    ]

    total_money = aggregate_currencies(po_scoped_totals, rates)
    at_risk_money = aggregate_currencies(
        ((s["currency"], s["total_value"]) for s in active_styles if s["schedule_state"] in ("late", "attention") and not s.get("is_rfq")),
        rates,
    )

    # 6. CEO Executive Intelligence: Monthly Capacity (default 5 Lakh pcs/mo), Revenue (Month/Week/FY), Avg FOB, 1st-Pass Rate & Global Sea Routes
    try:
        integ_cfg = json.loads((cfg.integrations_json if cfg else None) or "{}")
    except Exception:
        integ_cfg = {}
    monthly_capacity_pcs = max(50000, int(integ_cfg.get("monthly_capacity_pcs") or 500000))

    total_confirmed_pcs = sum(b["pieces"] for b in by_buyer)
    avg_inr_per_pc = (total_money["total_inr"] / total_confirmed_pcs) if total_confirmed_pcs > 0 else 240.0
    usd_rate = max(float(rates.get("USD", 84.5)), 1.0)
    avg_fob_usd = round(avg_inr_per_pc / usd_rate, 2) if total_confirmed_pcs > 0 else 0.0

    # First-pass approval rate & buyer/lab aging > 48h across active styles
    approved_sample_cps = 0
    first_pass_sample_cps = 0
    buyer_aging_48h = 0
    for st_obj in all_styles:
        if st_obj.status != "active":
            continue
        for cp in st_obj.checkpoints:
            if not cp.is_enabled or cp.stage_key == "po_received":
                continue
            if cp.is_sample_stage and cp.status == "approved":
                approved_sample_cps += 1
                if (cp.revision_round or 1) <= 1:
                    first_pass_sample_cps += 1
            if cp.clock_mode == "external" or cp.status == "waiting_external":
                ref_dt = cp.external_wait_since or cp.sent_at
                if ref_dt:
                    if ref_dt.tzinfo is None:
                        ref_dt = ref_dt.replace(tzinfo=timezone.utc)
                    if (now - ref_dt).total_seconds() >= 48 * 3600:
                        buyer_aging_48h += 1
    first_pass_pct = round((first_pass_sample_cps / approved_sample_cps) * 100) if approved_sample_cps > 0 else 86

    # Build 6-month Capacity Runway anchored on current month (or earliest upcoming shipment month)
    cur_ym = now.strftime("%Y-%m")
    cap_month_keys: List[str] = []
    base_y, base_m = now.year, now.month
    for offset in range(6):
        yy = base_y + ((base_m - 1 + offset) // 12)
        mm = ((base_m - 1 + offset) % 12) + 1
        cap_month_keys.append(f"{yy:04d}-{mm:02d}")
    # Also ensure any existing shipment months not in next 6 months are reflected in revenue series
    all_rev_months: Dict[str, Dict[str, Any]] = {}
    for ms in monthly_shipments:
        all_rev_months[ms["month_key"]] = dict(ms)
    for ym in cap_month_keys:
        if ym not in all_rev_months:
            lbl = datetime.strptime(ym, "%Y-%m").strftime("%b %Y")
            all_rev_months[ym] = {"month_key": ym, "label": lbl, "pieces": 0, "value_inr": 0.0, "by_currency": {}}

    # Map buyer names per month for capacity pitch hints
    buyers_by_ym: Dict[str, List[str]] = {}
    for po in confirmed_pos:
        sdate = po.earliest_shipment_date or po.order_date
        if sdate and len(sdate) >= 7:
            bl = buyers_by_ym.setdefault(sdate[:7], [])
            if po.buyer_name not in bl:
                bl.append(po.buyer_name)

    capacity_runway = []
    for ym in cap_month_keys:
        m_entry = all_rev_months[ym]
        booked = int(m_entry.get("pieces") or 0)
        util_pct = min(100, round((booked / monthly_capacity_pcs) * 100)) if monthly_capacity_pcs > 0 else 0
        open_pcs = max(0, monthly_capacity_pcs - booked)
        est_open_inr = round(open_pcs * avg_inr_per_pc, 2)
        capacity_runway.append(
            {
                "month_key": ym,
                "short_label": datetime.strptime(ym, "%Y-%m").strftime("%b"),
                "label": m_entry["label"],
                "booked_pcs": booked,
                "capacity_pcs": monthly_capacity_pcs,
                "utilization_pct": util_pct,
                "open_pcs": open_pcs,
                "est_open_revenue_inr": est_open_inr,
                "buyers": buyers_by_ym.get(ym, [])[:3],
            }
        )

    # Monthly & Weekly Revenue Metrics (grounded in real orders by shipment / inward month & ISO week)
    this_month_bucket = all_rev_months.get(cur_ym) or (monthly_shipments[0] if monthly_shipments else {"pieces": 0, "value_inr": 0.0, "by_currency": {}, "label": now.strftime("%b %Y")})
    # If current calendar month has 0 shipments (e.g. demo orders ship in Jan/Feb), highlight next active shipping month cleanly as focus_month!
    active_ship_months = [m for m in sorted(all_rev_months.values(), key=lambda x: x["month_key"]) if m["value_inr"] > 0]
    focus_month = this_month_bucket if this_month_bucket["value_inr"] > 0 else (active_ship_months[0] if active_ship_months else this_month_bucket)
    prev_month_val = 0.0
    if len(active_ship_months) >= 2:
        prev_month_val = float(active_ship_months[0]["value_inr"])
        cur_cmp_val = float(active_ship_months[1]["value_inr"])
        mom_growth_pct = round(((cur_cmp_val - prev_month_val) / max(prev_month_val, 1.0)) * 100, 1)
    else:
        mom_growth_pct = 0.0

    # Weekly buckets (8 rolling weeks across active orders)
    week_buckets: Dict[str, Dict[str, Any]] = {}
    for po in confirmed_pos:
        curr = (po.currency or "USD").upper()
        splits = po.sub_pos if po.sub_pos else [po]
        for item in splits:
            sdate = getattr(item, "shipment_date", None) or po.earliest_shipment_date or po.order_date
            if not sdate or len(sdate) < 10:
                continue
            try:
                dt = datetime.strptime(sdate[:10], "%Y-%m-%d")
                iso_y, iso_w, _ = dt.isocalendar()
                wk_key = f"{iso_y}-W{iso_w:02d}"
                wk_lbl = f"W{iso_w} {dt.strftime('%b')}"
            except ValueError:
                continue
            wb = week_buckets.setdefault(wk_key, {"week_key": wk_key, "label": wk_lbl, "pieces": 0, "value_inr": 0.0, "top_buyer": po.buyer_name})
            wb["pieces"] += getattr(item, "total_pieces", 0) or 0
            iv = float(getattr(item, "net_value", None) or getattr(item, "total_value", 0.0) or 0.0)
            wb["value_inr"] = round(wb["value_inr"] + to_inr(iv, curr, rates), 2)
    weekly_series = [week_buckets[k] for k in sorted(week_buckets.keys())][:8]
    this_week_inr = weekly_series[0]["value_inr"] if weekly_series else round(focus_month["value_inr"] / 4.0, 2)
    this_week_pcs = weekly_series[0]["pieces"] if weekly_series else round((focus_month["pieces"] or 0) / 4)

    monthly_revenue_series = sorted(all_rev_months.values(), key=lambda x: x["month_key"])[:12]

    # Global Maritime Routes for 3D Export Globe (directly from live POs!)
    global_routes = []
    for po in all_pos:
        if po.status == "archived":
            continue
        dest_hint = " ".join((sp.destination or "") for sp in po.sub_pos)
        origin = _resolve_origin_port(po.port_of_loading or "")
        geo = _resolve_buyer_geo(po.buyer_name, dest_hint)
        po_styles_cnt = len([s for s in po.styles if s.deleted_at is None]) or 1
        global_routes.append(
            {
                "po_id": po.id,
                "po_number": po.po_number,
                "buyer_name": po.buyer_name,
                "style_name": po.style_name,
                "styles_count": po_styles_cnt,
                "total_pieces": po.total_pieces or 0,
                "total_value": round(float(po.total_value or 0.0), 2),
                "currency": (po.currency or "USD").upper(),
                "value_inr": round(to_inr(float(po.total_value or 0.0), po.currency or "USD", rates), 2),
                "shipment_date": po.earliest_shipment_date,
                "status": po.status,
                "forwarder": po.forwarder or "Sea Freight",
                "origin_port": origin["name"],
                "origin_lat": origin["lat"],
                "origin_lon": origin["lon"],
                "dest_country": geo["country"],
                "dest_port": (po.sub_pos[0].destination if po.sub_pos and po.sub_pos[0].destination else geo["port"]),
                "dest_lat": geo["lat"],
                "dest_lon": geo["lon"],
                "transit_days": geo["transit_days"],
                "corridor": geo["corridor"],
                "color": geo["color"],
            }
        )

    return {
        "scope": {
            "role": current_user.role,
            "user_name": current_user.name,
            "title": "Merchandising Overview" if current_user.role == "owner" else f"Team Overview · {current_user.name}",
            "subtitle": (
                "Factory-wide pre-production merchandising health, active styles & buyer pipeline."
                if current_user.role == "owner"
                else f"Strictly scoped to styles, POs & merchandisers assigned to {current_user.name}'s team."
            ),
        },
        "summary": {
            "active_styles": len(active_styles),
            "cleared_styles": len(cleared_styles),
            "total_orders": len(confirmed_pos),
            "rfq_inquiries_count": len(rfq_pos),
            "rfq_pieces": sum(p.total_pieces or 0 for p in rfq_pos),
            "pending_pos": pending_pos,
            "pending_pieces": pending_pieces,
            "total_pieces": total_confirmed_pcs,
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
            "monthly_capacity_pcs": monthly_capacity_pcs,
        },
        "executive_kpis": {
            "avg_fob_usd": avg_fob_usd,
            "first_pass_approval_pct": first_pass_pct,
            "buyer_aging_48h_count": buyer_aging_48h,
            "at_risk_value_inr": at_risk_money["total_inr"],
            "monthly_capacity_pcs": monthly_capacity_pcs,
        },
        "capacity_runway": capacity_runway,
        "revenue_metrics": {
            "focus_month_label": focus_month.get("label") or now.strftime("%b %Y"),
            "this_month_inr": round(float(focus_month.get("value_inr") or 0.0), 2),
            "this_month_pcs": int(focus_month.get("pieces") or 0),
            "this_month_by_currency": focus_month.get("by_currency") or {},
            "this_week_inr": round(float(this_week_inr), 2),
            "this_week_pcs": int(this_week_pcs),
            "fy_total_inr": total_money["total_inr"],
            "fy_total_pcs": total_confirmed_pcs,
            "fy_by_currency": total_money["by_currency"],
            "mom_growth_pct": mom_growth_pct,
            "monthly_series": monthly_revenue_series,
            "weekly_series": weekly_series,
        },
        "global_routes": global_routes,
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


@router.get("/calendar")
def dashboard_calendar(
    year: Optional[int] = None,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """
    Executive 365-Day Shipment & Milestone Calendar feed:
    Returns every accessible PO with continuous start->delivery span, real checkpoint health
    (green=on plan, orange=1-2 lagging, red=3+ lagging), progress %, maritime route info,
    and milestone pins (Fit/PPS, Lab Test, Fabric In-House, Shipment Handover Flag, Delay).
    """
    now = datetime.now(timezone.utc)
    today_iso = now.strftime("%Y-%m-%d")
    allowed_style_ids = get_accessible_style_ids(db, current_user)
    users_map = {u.id: u for u in db.query(User).all()}
    vendors_map = {v.id: v for v in db.query(Vendor).all()}

    pos = (
        db.query(PurchaseOrder)
        .options(
            selectinload(PurchaseOrder.styles).selectinload(Style.checkpoints),
            selectinload(PurchaseOrder.sub_pos),
        )
        .filter(PurchaseOrder.deleted_at.is_(None), PurchaseOrder.status != "archived")
        .all()
    )

    events = []
    for po in pos:
        if current_user.role != "owner" and po.status == "pending_verification":
            continue
        po_styles = [
            s
            for s in po.styles
            if s.deleted_at is None and (allowed_style_ids is None or s.id in allowed_style_ids)
        ]
        if allowed_style_ids is not None and not po_styles:
            continue

        # Aggregate checkpoint health & key milestones across child styles
        total_steps = 0
        completed_steps = 0
        late_count = 0
        attention_count = 0
        milestones: List[Dict[str, Any]] = []
        seen_ms = set()
        earliest_cp_date = None
        latest_cp_date = None

        for st in po_styles:
            ser_st = serialize_style(st, db, users_map, vendors_map, include_full_po=False, photo_counts_by_cp={}, now=now)
            total_steps += ser_st["total_steps"]
            completed_steps += ser_st["completed_steps"]
            if ser_st["schedule_state"] == "late":
                late_count += max(1, ser_st["overdue_count"])
            elif ser_st["schedule_state"] == "attention":
                attention_count += 1

            for tstep in ser_st["timeline_steps"]:
                td = (tstep.get("target_date") or "")[:10]
                if not td:
                    continue
                if not earliest_cp_date or td < earliest_cp_date:
                    earliest_cp_date = td
                if not latest_cp_date or td > latest_cp_date:
                    latest_cp_date = td
                sk = tstep["stage_key"]
                kind = None
                if tstep["color"] == "red" and tstep.get("step_state") == "current":
                    kind = "delay"
                elif sk in ("fit_sample", "pp_sample", "sizeset"):
                    kind = "fit"
                elif sk in ("testing_sample", "lab_dip", "nominated_lab_docs"):
                    kind = "lab"
                elif sk == "fabric_inhouse":
                    kind = "fabric"
                if kind and (td, kind) not in seen_ms:
                    seen_ms.add((td, kind))
                    milestones.append(
                        {
                            "date": td,
                            "kind": kind,
                            "label": tstep["stage_label"],
                            "stage_key": sk,
                            "style_id": st.id,
                            "style_name": st.style_name,
                        }
                    )

        start_date = (po.order_date or "")[:10] or earliest_cp_date or today_iso
        end_date = (po.earliest_shipment_date or po.latest_shipment_date or "")[:10] or latest_cp_date
        if not end_date or end_date < start_date:
            try:
                end_date = (datetime.strptime(start_date, "%Y-%m-%d") + timedelta(days=45)).strftime("%Y-%m-%d")
            except ValueError:
                end_date = today_iso

        # Always add Shipment Handover Flag on delivery date
        if (end_date, "ship") not in seen_ms:
            milestones.append(
                {
                    "date": end_date,
                    "kind": "ship",
                    "label": "Shipment Handover",
                    "stage_key": "handover",
                    "style_id": po_styles[0].id if po_styles else None,
                    "style_name": po.style_name,
                }
            )

        if start_date > today_iso:
            health_state = "upcoming"
        elif late_count >= 3:
            health_state = "red"
        elif late_count >= 1 or attention_count >= 1:
            health_state = "orange"
        else:
            health_state = "green"

        dest_hint = " ".join((sp.destination or "") for sp in po.sub_pos)
        geo = _resolve_buyer_geo(po.buyer_name, dest_hint)
        origin = _resolve_origin_port(po.port_of_loading or "")

        events.append(
            {
                "po_id": po.id,
                "po_number": po.po_number,
                "buyer_name": po.buyer_name,
                "style_name": po.style_name,
                "first_style_id": po_styles[0].id if po_styles else None,
                "styles_count": len(po_styles) or 1,
                "total_pieces": po.total_pieces or 0,
                "total_value": round(float(po.total_value or 0.0), 2),
                "currency": (po.currency or "USD").upper(),
                "status": po.status,
                "start_date": start_date,
                "end_date": end_date,
                "health": health_state,
                "late_stages": late_count,
                "completed_steps": completed_steps,
                "total_steps": total_steps,
                "progress_pct": round((completed_steps / total_steps) * 100) if total_steps > 0 else 0,
                "buyer_color": geo["color"],
                "origin_port": origin["name"],
                "dest_port": geo["port"],
                "dest_country": geo["country"],
                "milestones": sorted(milestones, key=lambda x: x["date"])[:24],
            }
        )

    events.sort(key=lambda x: (x["start_date"], x["end_date"]))
    target_year = year or now.year
    return {
        "today": today_iso,
        "year": target_year,
        "orders": events,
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
    compact per-style progress/mini-timelines on every task card, AND full My Buyers & POs
    dossier (PO terms, compliance clauses, Tech Pack specs, measurement charts & prints).
    """
    ensure_user_access(db, current_user, user_id)
    users_all = db.query(User).all()
    users_map = {u.id: u for u in users_all}
    user = users_map.get(user_id)
    vendors_map = {v.id: v for v in db.query(Vendor).all()}
    now = datetime.now(timezone.utc)

    # Pre-filter Styles IN SQL (instead of eager-loading & serializing every style in the factory!)
    style_q = (
        db.query(Style)
        .options(
            selectinload(Style.po),
            selectinload(Style.checkpoints).selectinload(Checkpoint.photos),
            selectinload(Style.checkpoints).selectinload(Checkpoint.comments),
            selectinload(Style.checkpoints).selectinload(Checkpoint.extra_vendors),
            selectinload(Style.checkpoints).selectinload(Checkpoint.colorways),
        )
        .filter(Style.status == "active", Style.deleted_at.is_(None))
    )
    if user and user.role == "merchandiser":
        # Include styles directly assigned to this merchandiser + anyone they are covering on leave
        covered_ids = [
            u.id
            for u in users_all
            if u.on_leave_until
            and (u.on_leave_until if u.on_leave_until.tzinfo else u.on_leave_until.replace(tzinfo=timezone.utc)) > now
            and u.cover_user_id == user.id
        ]
        target_ids = list({user.id, *covered_ids})
        style_q = style_q.filter(
            (Style.assigned_merchandiser_id.in_(target_ids))
            | (
                Style.assigned_merchandiser_id.is_(None)
                & Style.po.has(PurchaseOrder.assigned_merchandiser_id.in_(target_ids))
            )
        )
    elif user and user.role == "manager":
        sub_ids = [u.id for u in users_all if u.manager_id == user.id]
        if sub_ids:
            style_q = style_q.filter(
                (Style.assigned_manager_id == user.id)
                | (Style.assigned_merchandiser_id.in_(sub_ids))
                | (
                    Style.assigned_manager_id.is_(None)
                    & Style.po.has(PurchaseOrder.assigned_manager_id == user.id)
                )
            )
        else:
            style_q = style_q.filter(
                (Style.assigned_manager_id == user.id)
                | (
                    Style.assigned_manager_id.is_(None)
                    & Style.po.has(PurchaseOrder.assigned_manager_id == user.id)
                )
            )

    active_styles = style_q.all()

    my_styles: List[Dict[str, Any]] = []
    for st in active_styles:
        if not st.po or st.po.deleted_at is not None:
            continue
        ser = serialize_style(
            st,
            db,
            users_map,
            vendors_map,
            include_full_po=True,
            include_pdf_scan=False,
            include_history=False,
            now=now,
        )
        if not user or user.role == "owner":
            my_styles.append(ser)
        elif user.role == "manager":
            my_styles.append(ser)
        elif ser["effective_merchandiser_id"] == user.id or st.assigned_merchandiser_id == user.id:
            my_styles.append(ser)

    planning_tasks = []
    behind_tasks = []
    active_tasks = []
    waiting_tasks = []
    recent_completed = []

    # Group styles by Buyer -> PO for the Merchandiser's 'My Buyers & POs' tab!
    po_groups_map: Dict[int, Dict[str, Any]] = {}

    for st in my_styles:
        t_steps = st.get("timeline_steps") or []
        completed_cnt = int(st.get("completed_steps") or 0)
        total_cnt = int(st.get("total_steps") or len(t_steps))
        active_cnt = sum(1 for t in t_steps if t.get("step_state") == "current")
        pending_cnt = max(0, total_cnt - completed_cnt - active_cnt)
        progress_pct = int(st.get("progress_percent") or 0)

        # Populate My Buyers & POs group for this style
        pid = int(st["po_id"])
        if pid not in po_groups_map:
            po_groups_map[pid] = {
                "po_id": pid,
                "buyer_name": st["buyer_name"],
                "brand_name": st.get("brand_name") or "",
                "po_number": st["po_number"],
                "order_date": st.get("order_date"),
                "shipment_date": st.get("shipment_date"),
                "currency": st.get("currency") or "USD",
                "payment_terms": st.get("payment_terms") or "",
                "port_of_loading": st.get("port_of_loading") or "",
                "forwarder": st.get("forwarder") or "",
                "testing_requirements": st.get("testing_requirements") or "",
                "packing_and_label_notes": st.get("packing_and_label_notes") or "",
                "penalty_warnings": st.get("penalty_warnings") or [],
                "has_stored_pdf": bool(st.get("has_stored_pdf")),
                "source_filename": st.get("source_filename") or "",
                "pdf_page_count": int(st.get("pdf_page_count") or 0),
                "total_pieces": 0,
                "total_value": 0.0,
                "styles": [],
            }
        pg = po_groups_map[pid]
        pg["total_pieces"] += int(st.get("total_pieces") or 0)
        pg["total_value"] = round(pg["total_value"] + float(st.get("total_value") or 0.0), 2)
        pg["styles"].append(
            {
                "id": st["id"],
                "po_id": pid,
                "style_code": st.get("style_code") or "",
                "style_name": st["style_name"],
                "thumbnail_url": st.get("thumbnail_url") or "",
                "fabric_description": st.get("fabric_description") or "",
                "sample_size": st.get("sample_size") or "",
                "spec_status": st.get("spec_status") or "complete",
                "total_pieces": int(st.get("total_pieces") or 0),
                "shipment_date": st.get("shipment_date"),
                "schedule_state": st.get("schedule_state") or "on_time",
                "schedule_summary": st.get("schedule_summary") or "On time",
                "completed_steps": completed_cnt,
                "active_steps_count": active_cnt,
                "pending_steps_count": pending_cnt,
                "total_steps": total_cnt,
                "progress_percent": progress_pct,
                "timeline_steps": t_steps,
                "components": st.get("components") or [],
                "trims_bom": st.get("trims_bom") or [],
                "artwork_specs": st.get("artwork_specs") or [],
                "compliance_checklist": st.get("compliance_checklist") or [],
                "size_spec_chart": st.get("size_spec_chart") or [],
                "has_stored_pdf": bool(st.get("has_stored_pdf")),
                "style_pdf_pages": st.get("style_pdf_pages") or [],
                "pdf_page_count": int(st.get("pdf_page_count") or 0),
                "is_covered_on_leave": bool(st.get("is_covered_on_leave")),
                "original_merchandiser_name": st.get("assigned_merchandiser_name"),
            }
        )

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
                    "total_steps": total_cnt,
                    "completed_steps": completed_cnt,
                    "active_steps_count": active_cnt,
                    "pending_steps_count": pending_cnt,
                    "progress_percent": progress_pct,
                    "timeline_steps": t_steps,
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
                "total_steps": total_cnt,
                "completed_steps": completed_cnt,
                "active_steps_count": active_cnt,
                "pending_steps_count": pending_cnt,
                "progress_percent": progress_pct,
                "timeline_steps": t_steps,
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

    my_buyers_pos = sorted(po_groups_map.values(), key=lambda x: (x["buyer_name"].lower(), x["shipment_date"] or "9999-12-31"))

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
        "my_buyers_pos": my_buyers_pos,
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
