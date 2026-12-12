"""
Jarvis — CEO-Only Executive AI Chief of Staff for Wiintrack Exports.

Architecture:
- Strictly scoped inside Wiintrack Exports merchandising data (refuses outside non-business queries).
- Ultra-low token consumption via Gemini Interactions API live Function Calling (fetches only the tiny live
  slice needed per question) + stateful `previous_interaction_id` conversation memory + compact persistent
  `JarvisMemory` table for CEO standing rules, preferences, and watchlists (never stale live counts!).
- Proactive Zero-Token Radar flags imminent shipment-date risks, overloaded/push-off merchandisers, and
  delayed Tiruppur outside vendors, recommending direct calls or scheduled review meetings.
- All write / outbound commands (Call Bridge, Schedule Meeting + Calendar Invite + Attendee Alerts,
  Ask Reason Nudge, Step Comment, Reassign Style, Pin Style, Escalation Sweep) produce structured
  1-Tap Confirmation Cards so nothing mutates accidentally.
- Supports natural spoken voice output via Gemini 3.8 Flash-Lite TTS (`gemini-3.8-flash-lite-tts`).
"""

from __future__ import annotations

import base64
import difflib
import json
import re
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import quote

from sqlalchemy.orm import Session, selectinload

from app.config import get_effective_gemini_api_key, get_effective_gemini_model
from app.models import (
    AppSettings,
    Checkpoint,
    CheckpointComment,
    CheckpointHistory,
    JarvisMemory,
    JarvisMessage,
    JarvisSession,
    NotificationLog,
    PurchaseOrder,
    ScheduledMeeting,
    Style,
    User,
    Vendor,
)
from app.services.currency import get_fx_rates, to_inr
from app.services.dispatchers import dispatch_outbound
from app.services.escalation_engine import (
    compute_lag_hours,
    format_duration_human,
    format_short_date_str,
    is_checkpoint_unlocked_dag,
    notify_style_reassigned,
    parse_target_datetime,
    record_notification,
    resolve_effective_assignee,
    resolve_effective_assignee_from_map,
    run_escalation_sweep,
)

IST = timezone(timedelta(hours=5, minutes=30))


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _now_ist() -> datetime:
    return datetime.now(IST)


def _fmt_inr_compact(val: float) -> str:
    if val >= 1e7:
        return f"₹{val / 1e7:.2f} Cr"
    if val >= 1e5:
        return f"₹{val / 1e5:.2f} L"
    return f"₹{val:,.0f}"


def _clean_digits(phone: str) -> str:
    return "".join(ch for ch in (phone or "") if ch.isdigit())


def _parse_meeting_time_ist(raw: str) -> datetime:
    """Parses ISO or natural IST datetime strings ('2026-12-11 16:00', 'today 4:30 PM', 'tomorrow 10:00', 'in 2 hours') -> UTC."""
    now_ist = _now_ist()
    s = (raw or "").strip()
    if not s:
        # Default: 2 hours from now rounded to next half hour
        target = (now_ist + timedelta(hours=2)).replace(second=0, microsecond=0)
        return target.astimezone(timezone.utc)

    low = s.lower()
    m_in = re.search(r"in\s+(\d+(?:\.\d+)?)\s*(hour|hr|minute|min)", low)
    if m_in:
        amt = float(m_in.group(1))
        unit = m_in.group(2)
        delta = timedelta(hours=amt) if unit.startswith("h") else timedelta(minutes=amt)
        return (now_ist + delta).replace(second=0, microsecond=0).astimezone(timezone.utc)

    # ISO-like YYYY-MM-DD[T ]HH:MM
    iso_clean = s.replace("IST", "").replace("ist", "").strip()
    for fmt in ("%Y-%m-%dT%H:%M:%S%z", "%Y-%m-%dT%H:%M%z", "%Y-%m-%dT%H:%M:%S", "%Y-%m-%dT%H:%M", "%Y-%m-%d %H:%M", "%Y-%m-%d %I:%M %p"):
        try:
            dt = datetime.strptime(iso_clean, fmt)
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=IST)
            return dt.astimezone(timezone.utc)
        except ValueError:
            continue

    # Natural "today 4:30 PM" / "tomorrow 11 am" / "4 PM"
    base_date = now_ist.date()
    if "tomorrow" in low:
        base_date = base_date + timedelta(days=1)
    m_time = re.search(r"(\d{1,2})(?::(\d{2}))?\s*(am|pm)?", low)
    if m_time:
        hh = int(m_time.group(1))
        mm = int(m_time.group(2) or 0)
        ampm = (m_time.group(3) or "").lower()
        if ampm == "pm" and hh < 12:
            hh += 12
        elif ampm == "am" and hh == 12:
            hh = 0
        dt_ist = datetime(base_date.year, base_date.month, base_date.day, min(hh, 23), min(mm, 59), tzinfo=IST)
        if dt_ist <= now_ist and "tomorrow" not in low:
            dt_ist = dt_ist + timedelta(days=1)
        return dt_ist.astimezone(timezone.utc)

    return (now_ist + timedelta(hours=2)).replace(second=0, microsecond=0).astimezone(timezone.utc)


def _format_ist_human(dt: datetime) -> str:
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    dt_ist = dt.astimezone(IST)
    return dt_ist.strftime("%d %b %Y, %I:%M %p IST")


def _build_google_calendar_url(m: ScheduledMeeting) -> str:
    start = m.scheduled_for if m.scheduled_for.tzinfo else m.scheduled_for.replace(tzinfo=timezone.utc)
    end = start + timedelta(minutes=m.duration_minutes or 30)
    dates = f"{start.strftime('%Y%m%dT%H%M%SZ')}/{end.strftime('%Y%m%dT%H%M%SZ')}"
    return (
        "https://calendar.google.com/calendar/render?action=TEMPLATE"
        f"&text={quote(m.title)}"
        f"&dates={dates}"
        f"&details={quote(m.agenda or 'Wiintrack Exports CEO Merchandising Review')}"
        f"&location={quote(m.location or 'CEO Conference Room')}"
    )


def build_meeting_ics(m: ScheduledMeeting, attendee_emails: List[str]) -> str:
    start = m.scheduled_for if m.scheduled_for.tzinfo else m.scheduled_for.replace(tzinfo=timezone.utc)
    end = start + timedelta(minutes=m.duration_minutes or 30)
    now = _utcnow()
    esc = lambda s: (s or "").replace("\\", "\\\\").replace("\n", "\\n").replace(",", "\\,").replace(";", "\\;")
    lines = [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//Wiintrack Exports//Jarvis Executive Assistant//EN",
        "METHOD:REQUEST",
        "BEGIN:VEVENT",
        f"UID:wiintrack-meeting-{m.id}@wiintrackexports.com",
        f"DTSTAMP:{now.strftime('%Y%m%dT%H%M%SZ')}",
        f"DTSTART:{start.strftime('%Y%m%dT%H%M%SZ')}",
        f"DTEND:{end.strftime('%Y%m%dT%H%M%SZ')}",
        f"SUMMARY:{esc(m.title)}",
        f"DESCRIPTION:{esc(m.agenda or 'Scheduled via Jarvis — Wiintrack Exports')}",
        f"LOCATION:{esc(m.location or 'CEO Office / Conference Room')}",
    ]
    for em in attendee_emails:
        if em:
            lines.append(f"ATTENDEE;CN={esc(em)}:mailto:{em}")
    rem_mins = max(15, int(round((m.reminder_hours_before or 2.0) * 60)))
    lines.extend(
        [
            "BEGIN:VALARM",
            "ACTION:DISPLAY",
            f"DESCRIPTION:Reminder: {esc(m.title)}",
            f"TRIGGER:-PT{rem_mins}M",
            "END:VALARM",
            "END:VEVENT",
            "END:VCALENDAR",
        ]
    )
    return "\r\n".join(lines) + "\r\n"


def serialize_meeting(m: ScheduledMeeting, users_map: Dict[int, User]) -> Dict[str, Any]:
    att_ids = json.loads(m.attendee_ids_json or "[]")
    style_ids = json.loads(m.related_style_ids_json or "[]")
    attendees = []
    for uid in att_ids:
        u = users_map.get(uid)
        if u:
            attendees.append({"id": u.id, "name": u.name, "role": u.role, "email": u.email, "phone": u.phone})
    sched_utc = m.scheduled_for if m.scheduled_for.tzinfo else m.scheduled_for.replace(tzinfo=timezone.utc)
    return {
        "id": m.id,
        "title": m.title,
        "agenda": m.agenda,
        "scheduled_for": sched_utc.isoformat(),
        "scheduled_for_ist": _format_ist_human(sched_utc),
        "duration_minutes": m.duration_minutes,
        "location": m.location,
        "attendees": attendees,
        "related_style_ids": style_ids,
        "reminder_hours_before": m.reminder_hours_before,
        "reminder_sent": m.reminder_sent_at is not None,
        "status": m.status,
        "ics_url": f"/api/jarvis/meetings/{m.id}/ics",
        "google_calendar_url": _build_google_calendar_url(m),
        "created_at": m.created_at.isoformat() if m.created_at else None,
    }


def _resolve_style(db: Session, query: str) -> Optional[Style]:
    q = (query or "").strip()
    if not q:
        return None
    if q.isdigit():
        st = db.query(Style).options(selectinload(Style.po), selectinload(Style.checkpoints)).filter(Style.id == int(q), Style.deleted_at.is_(None)).first()
        if st:
            return st
    ql = q.lower()
    styles = (
        db.query(Style)
        .options(selectinload(Style.po), selectinload(Style.checkpoints))
        .filter(Style.deleted_at.is_(None))
        .all()
    )
    # Exact code match first, then substring on style_name / buyer / po_number
    for s in styles:
        if (s.style_code or "").lower() == ql:
            return s
    for s in styles:
        hay = f"{s.style_code} {s.style_name} {s.po.buyer_name if s.po else ''} {s.po.po_number if s.po else ''}".lower()
        if ql in hay:
            return s
    tokens = [t for t in re.split(r"\W+", ql) if len(t) >= 3]
    if tokens:
        best = None
        best_score = 0
        for s in styles:
            hay = f"{s.style_code} {s.style_name} {s.po.buyer_name if s.po else ''} {s.po.po_number if s.po else ''}".lower()
            sc = sum(1 for t in tokens if t in hay)
            if sc > best_score:
                best_score = sc
                best = s
        if best_score > 0:
            return best
    return None


def _collapse_spelled_letters(raw: str) -> str:
    """Collapses spelled-out letter sequences like 'K-A-R-T-H-I-K' or 'S U B R A M A N I A N' into 'karthik' / 'subramanian'."""
    s = (raw or "").strip()
    if not s:
        return ""
    # Replace runs of 3+ single letters separated by spaces, hyphens, or dots (e.g. 'P. R. I. Y. A' or 'k-a-v-i-t-h-a')
    def _join_run(m: re.Match) -> str:
        return re.sub(r"[\s\-.]+", "", m.group(0))

    return re.sub(r"\b(?:[A-Za-z][\s\-.]+){2,}[A-Za-z]\b", _join_run, s)


def _phonetic_norm(raw: str) -> str:
    """Phonetic / South-Indian transliteration normalizer for resilient voice & spelling matches."""
    s = re.sub(r"[^a-z]", "", _collapse_spelled_letters(raw).lower())
    if not s:
        return ""
    for src, dst in (
        ("ph", "f"),
        ("th", "t"),
        ("dh", "d"),
        ("bh", "b"),
        ("gh", "g"),
        ("kh", "k"),
        ("sh", "s"),
        ("ch", "c"),
        ("zh", "l"),
        ("ee", "i"),
        ("oo", "u"),
        ("aa", "a"),
        ("w", "v"),
        ("y", "i"),
    ):
        s = s.replace(src, dst)
    # Collapse repeated adjacent consonants/vowels (e.g. 'priyyadarshini' -> 'priiadarsini', 'karthikk' -> 'kartik')
    s = re.sub(r"(.)\1+", r"\1", s)
    return s


def _resolve_user(
    users: List[User],
    name_query: str,
    role_filter: Optional[str] = None,
    include_inactive: bool = False,
) -> Optional[User]:
    raw_q = _collapse_spelled_letters(name_query or "").strip()
    ql = raw_q.lower()
    if not ql:
        return None
    pool = [
        u
        for u in users
        if (include_inactive or u.active) and (not role_filter or u.role == role_filter)
    ]
    if not pool:
        return None

    # 1. Exact name or email match
    for u in pool:
        if u.name.lower() == ql or u.email.lower() == ql:
            return u

    # 2. Direct substring or space-stripped match (e.g. 'Priyadarshini' <-> 'Priya Dharshini')
    ql_compact = re.sub(r"[^a-z0-9]", "", ql)
    for u in pool:
        ul = u.name.lower()
        ul_compact = re.sub(r"[^a-z0-9]", "", ul)
        if ql in ul or (len(ql_compact) >= 3 and (ql_compact == ul_compact or ql_compact in ul_compact)):
            return u

    # 3. Phonetic / transliteration exact or prefix match
    q_phon = _phonetic_norm(raw_q)
    if len(q_phon) >= 3:
        for u in pool:
            u_phon = _phonetic_norm(u.name)
            u_tok_phons = [_phonetic_norm(t) for t in u.name.split() if len(t) >= 2]
            if q_phon == u_phon or q_phon in u_tok_phons or (len(q_phon) >= 4 and (q_phon in u_phon or u_phon in q_phon)):
                return u

    # 4. First-token match
    tok = ql.split()[0]
    if len(tok) >= 3:
        for u in pool:
            if tok in u.name.lower():
                return u

    # 5. Fuzzy SequenceMatcher on both raw compact & phonetic normalized names (handles complicated/misspelled names!)
    best_user: Optional[User] = None
    best_score = 0.0
    for u in pool:
        u_compact = re.sub(r"[^a-z0-9]", "", u.name.lower())
        u_phon = _phonetic_norm(u.name)
        candidates = [u_compact] + [re.sub(r"[^a-z0-9]", "", t.lower()) for t in u.name.split() if len(t) >= 3]
        phon_cands = [u_phon] + [_phonetic_norm(t) for t in u.name.split() if len(t) >= 3]
        s1 = max((difflib.SequenceMatcher(None, ql_compact, c).ratio() for c in candidates if c), default=0.0)
        s2 = max((difflib.SequenceMatcher(None, q_phon, c).ratio() for c in phon_cands if c), default=0.0) if q_phon else 0.0
        # Slight preference for active users when include_inactive=True and scores tie
        sc = max(s1, s2) + (0.02 if u.active else 0.0)
        if sc > best_score:
            best_score = sc
            best_user = u
    if best_user and best_score >= 0.72:
        return best_user
    return None


def _resolve_vendor(vendors: List[Vendor], name_query: str) -> Optional[Vendor]:
    ql = (name_query or "").strip().lower()
    if not ql:
        return None
    for v in vendors:
        if v.name.lower() == ql:
            return v
    for v in vendors:
        if ql in v.name.lower() or ql in (v.contact_person or "").lower():
            return v
    tokens = [t for t in re.split(r"\W+", ql) if len(t) >= 3]
    best = None
    best_sc = 0
    for v in vendors:
        hay = f"{v.name} {v.category} {v.contact_person}".lower()
        sc = sum(1 for t in tokens if t in hay)
        if sc > best_sc:
            best_sc = sc
            best = v
    return best if best_sc > 0 else None


def _resolve_checkpoint(style: Style, stage_hint: str = "") -> Optional[Checkpoint]:
    enabled = [c for c in style.checkpoints if c.is_enabled and c.status not in ("not_applicable",)]
    hl = (stage_hint or "").strip().lower()
    if hl:
        for c in enabled:
            if hl in c.stage_key.lower() or hl in c.stage_label.lower():
                return c
    # Pick worst overdue unlocked step, else first unlocked incomplete step
    now = _utcnow()
    unlocked_open = []
    for c in enabled:
        if c.status == "approved":
            continue
        ok, _ = is_checkpoint_unlocked_dag(c, style.checkpoints)
        if ok:
            unlocked_open.append((compute_lag_hours(c, now), c))
    if unlocked_open:
        unlocked_open.sort(key=lambda x: x[0], reverse=True)
        return unlocked_open[0][1]
    return enabled[0] if enabled else None


# ---------------------------------------------------------------------------
# PROACTIVE ZERO-TOKEN SHIPMENT-RISK & PRODUCTIVITY RADAR
# ---------------------------------------------------------------------------

def compute_jarvis_radar(db: Session, owner_id: int) -> Dict[str, Any]:
    """
    Fast, 0-token live intelligence scan powering the Jarvis badge & Proactive Alerts tab.
    Flags:
    1. Shipment-Date Threats (styles whose delays threaten handover buffer) -> recommends CEO review meeting!
    2. Overloaded / Push-Off Merchandisers -> recommends workload rebalancing or direct call!
    3. Delayed Tiruppur Outside Vendors -> recommends vendor escalation call!
    4. Pending Owner Approvals & Upcoming Meetings!
    """
    now = _utcnow()
    cfg = db.query(AppSettings).first()
    rates = get_fx_rates(cfg)
    users = db.query(User).filter(User.active == True).all()
    users_map = {u.id: u for u in users}
    vendors_map = {v.id: v for v in db.query(Vendor).all()}

    active_styles = (
        db.query(Style)
        .options(selectinload(Style.po), selectinload(Style.checkpoints))
        .filter(Style.status == "active", Style.deleted_at.is_(None))
        .all()
    )
    active_styles = [s for s in active_styles if s.po and s.po.deleted_at is None and s.po.status == "active"]
    pending_pos = db.query(PurchaseOrder).filter(PurchaseOrder.status == "pending_verification", PurchaseOrder.deleted_at.is_(None)).count()

    alerts: List[Dict[str, Any]] = []
    shipment_threat_styles: List[Dict[str, Any]] = []
    merch_load: Dict[int, Dict[str, Any]] = {}
    vendor_late: Dict[int, Dict[str, Any]] = {}
    total_inr = 0.0
    delayed_inr = 0.0

    for st in active_styles:
        po = st.po
        val_inr = to_inr(st.total_value or 0.0, po.currency, rates) if not getattr(st, "is_rfq", False) else 0.0
        total_inr += val_inr

        eff_merch, _ = resolve_effective_assignee_from_map(users_map, st.assigned_merchandiser_id or po.assigned_merchandiser_id, now)
        mgr_id = st.assigned_manager_id or po.assigned_manager_id or (eff_merch.manager_id if eff_merch else None)
        mgr = users_map.get(mgr_id) if mgr_id else None

        if eff_merch:
            ml = merch_load.setdefault(eff_merch.id, {"user": eff_merch, "manager": mgr, "active": 0, "overdue_styles": 0, "max_lag": 0.0})
            ml["active"] += 1

        enabled = [c for c in st.checkpoints if c.is_enabled]
        remaining_steps = sum(1 for c in enabled if c.status not in ("approved", "not_applicable"))
        overdue_list = []
        for cp in enabled:
            if cp.status in ("approved", "not_applicable", "awaiting_details"):
                continue
            ok, _ = is_checkpoint_unlocked_dag(cp, st.checkpoints)
            if not ok or cp.clock_mode == "external" or cp.status == "waiting_external":
                continue
            lh = compute_lag_hours(cp, now)
            if lh > 0:
                overdue_list.append((lh, cp))
                if cp.vendor_id and cp.vendor_id in vendors_map:
                    vl = vendor_late.setdefault(cp.vendor_id, {"vendor": vendors_map[cp.vendor_id], "late_jobs": 0, "styles": []})
                    vl["late_jobs"] += 1
                    vl["styles"].append(st.style_name)

        ship_raw = st.shipment_date or po.earliest_shipment_date
        days_to_ship = None
        if ship_raw:
            try:
                sdt = datetime.strptime(ship_raw[:10], "%Y-%m-%d").replace(tzinfo=timezone.utc)
                days_to_ship = (sdt - now).days
            except ValueError:
                pass

        if overdue_list:
            delayed_inr += val_inr
            overdue_list.sort(key=lambda x: x[0], reverse=True)
            worst_lag, worst_cp = overdue_list[0]
            if eff_merch:
                merch_load[eff_merch.id]["overdue_styles"] += 1
                merch_load[eff_merch.id]["max_lag"] = max(merch_load[eff_merch.id]["max_lag"], worst_lag)

            # Flag shipment-date impact when overdue >= 48h OR days_to_ship <= 55 with remaining pre-prod steps
            is_shipment_threat = worst_lag >= 48 or (days_to_ship is not None and days_to_ship <= 55 and remaining_steps >= 4)
            if is_shipment_threat:
                shipment_threat_styles.append(
                    {
                        "style_id": st.id,
                        "buyer_name": po.buyer_name,
                        "po_number": po.po_number,
                        "style_name": st.style_name,
                        "stage_label": worst_cp.stage_label,
                        "lag_hours": worst_lag,
                        "lag_human": format_duration_human(worst_lag),
                        "days_to_ship": days_to_ship,
                        "shipment_date": ship_raw,
                        "value_inr": val_inr,
                        "merchandiser": eff_merch.name if eff_merch else "Unassigned",
                        "manager": mgr.name if mgr else "Unassigned",
                    }
                )

    shipment_threat_styles.sort(key=lambda x: (-(x["lag_hours"]), -(x["value_inr"])))

    if shipment_threat_styles:
        top_t = shipment_threat_styles[0]
        involved_mgrs = list(dict.fromkeys(x["manager"] for x in shipment_threat_styles[:3] if x["manager"] != "Unassigned"))
        involved_merchs = list(dict.fromkeys(x["merchandiser"] for x in shipment_threat_styles[:3] if x["merchandiser"] != "Unassigned"))
        alerts.append(
            {
                "id": "radar_shipment_threat",
                "severity": "critical",
                "category": "Shipment Threat",
                "title": f"{len(shipment_threat_styles)} delayed style(s) risking handover schedule ({_fmt_inr_compact(delayed_inr)} exposed)",
                "detail": (
                    f"Worst: {top_t['buyer_name']} — {top_t['style_name']} is {top_t['lag_human']} overdue on {top_t['stage_label']} "
                    f"(Handover {format_short_date_str(top_t['shipment_date'])}, Merchandiser: {top_t['merchandiser']})."
                ),
                "recommendation": f"Arrange an urgent review meeting with {', '.join((involved_mgrs + involved_merchs)[:4])}.",
                "suggested_prompt": (
                    f"Jarvis, analyze the {len(shipment_threat_styles)} shipment-risk styles starting with {top_t['buyer_name']} {top_t['style_name']}, "
                    f"and prepare a review meeting with {', '.join((involved_mgrs + involved_merchs)[:4])} in 2 hours at CEO Conference Room."
                ),
                "style_id": top_t["style_id"],
            }
        )

    # Check overloaded or push-off merchandisers + find best spare-capacity teammate
    all_merchs = [u for u in users if u.role == "merchandiser"]
    spare_candidates = []
    for u in all_merchs:
        st_m = merch_load.get(u.id, {"active": 0, "overdue_styles": 0})
        hist = json.loads(u.historical_metrics_json or "{}")
        rate = int(hist.get("on_time_rate_pct", 90))
        if st_m["overdue_styles"] == 0 and u.push_permission_status == "granted" and not u.on_leave_until:
            spare_candidates.append((st_m["active"], -rate, u))
    spare_candidates.sort(key=lambda x: (x[0], x[1]))
    best_spare = spare_candidates[0][2] if spare_candidates else None

    for ml in sorted(merch_load.values(), key=lambda x: (-x["overdue_styles"], -x["max_lag"])):
        u = ml["user"]
        if ml["overdue_styles"] >= 2 or (u.push_permission_status == "denied" and ml["overdue_styles"] >= 1):
            push_note = " (phone push alerts are OFF)" if u.push_permission_status == "denied" else ""
            spare_note = f" Consider rebalancing 1 style to {best_spare.name}." if best_spare and best_spare.id != u.id else ""
            alerts.append(
                {
                    "id": f"radar_staff_{u.id}",
                    "severity": "high",
                    "category": "Team Bottleneck",
                    "title": f"{u.name} has {ml['overdue_styles']} overdue style(s){push_note}",
                    "detail": f"Handling {ml['active']} active styles under {ml['manager'].name if ml['manager'] else 'Team'}.{spare_note}",
                    "recommendation": f"Call {u.name} directly or rebalance workload.",
                    "suggested_prompt": f"Jarvis, connect me on a call with {u.name} regarding their overdue styles and suggest who can take 1 style off their plate.",
                }
            )
            break

    if vendor_late:
        worst_v = sorted(vendor_late.values(), key=lambda x: -x["late_jobs"])[0]
        v = worst_v["vendor"]
        alerts.append(
            {
                "id": f"radar_vendor_{v.id}",
                "severity": "medium",
                "category": "Outside Vendor Delay",
                "title": f"{v.name} is holding {worst_v['late_jobs']} overdue job(s)",
                "detail": f"Affected: {', '.join(worst_v['styles'][:2])} · Contact: {v.contact_person} ({v.phone}).",
                "recommendation": f"Escalate directly with {v.contact_person} at {v.name}.",
                "suggested_prompt": f"Jarvis, check {v.name}'s track record and connect a call with {v.contact_person} if we should escalate.",
            }
        )

    if pending_pos > 0:
        alerts.append(
            {
                "id": "radar_pending_pos",
                "severity": "info",
                "category": "Owner Approval Queue",
                "title": f"{pending_pos} incoming PO / Tech Pack document(s) waiting for CEO approval",
                "detail": "Review extracted styles & assign Managers/Merchandisers in New POs to start Day-1 parallel sampling.",
                "recommendation": "Review New POs queue.",
                "suggested_prompt": "Jarvis, summarize all pending POs and Tech Packs waiting for my approval and recommend who should handle them.",
            }
        )

    upcoming_meetings = (
        db.query(ScheduledMeeting)
        .filter(ScheduledMeeting.status == "scheduled", ScheduledMeeting.scheduled_for >= now - timedelta(hours=1))
        .order_by(ScheduledMeeting.scheduled_for.asc())
        .all()
    )
    memories_count = db.query(JarvisMemory).filter(JarvisMemory.owner_id == owner_id, JarvisMemory.active == True).count()

    return {
        "risk_count": sum(1 for a in alerts if a["severity"] in ("critical", "high")),
        "total_alerts": len(alerts),
        "alerts": alerts,
        "shipment_threats": shipment_threat_styles[:6],
        "upcoming_meetings_count": len(upcoming_meetings),
        "memories_count": memories_count,
        "quick_stats": {
            "active_styles": len(active_styles),
            "pending_pos": pending_pos,
            "total_value_inr_label": _fmt_inr_compact(total_inr),
            "delayed_value_inr_label": _fmt_inr_compact(delayed_inr),
            "gemini_ready": bool(get_effective_gemini_api_key()),
            "gemini_model": get_effective_gemini_model(),
        },
    }


# ---------------------------------------------------------------------------
# GEMINI INTERACTIONS API TOOL DECLARATIONS
# ---------------------------------------------------------------------------

JARVIS_TOOLS: List[Dict[str, Any]] = [
    {
        "type": "function",
        "name": "get_factory_summary",
        "description": "Live KPIs: active/overdue styles, INR & FX order book, pending POs, handoffs.",
        "parameters": {"type": "object", "properties": {}},
    },
    {
        "type": "function",
        "name": "search_styles",
        "description": "Search active styles by buyer, merchandiser, manager, stage, or only_late.",
        "parameters": {
            "type": "object",
            "properties": {
                "buyer": {"type": "string"},
                "merchandiser": {"type": "string"},
                "manager": {"type": "string"},
                "stage": {"type": "string"},
                "only_late": {"type": "boolean"},
            },
        },
    },
    {
        "type": "function",
        "name": "get_style_details",
        "description": "Full checkpoints, dates, lag, vendor, comments, specs & compliance for a style.",
        "parameters": {
            "type": "object",
            "properties": {"style_query": {"type": "string", "description": "ID, code, PO, or name"}},
            "required": ["style_query"],
        },
    },
    {
        "type": "function",
        "name": "get_order_book",
        "description": "Confirmed & pending POs/Tech Packs, money in FX/INR, ship dates, penalty flags.",
        "parameters": {
            "type": "object",
            "properties": {
                "buyer": {"type": "string"},
                "include_pending": {"type": "boolean"},
            },
        },
    },
    {
        "type": "function",
        "name": "get_team_workload",
        "description": "Managers & merchandisers: active/overdue count, on-time %, leave, push alerts, phone.",
        "parameters": {
            "type": "object",
            "properties": {"manager_name": {"type": "string"}},
        },
    },
    {
        "type": "function",
        "name": "get_vendor_performance",
        "description": "Tiruppur outside vendors: active/late jobs, on-time %, turnaround, contact, phone.",
        "parameters": {
            "type": "object",
            "properties": {"vendor_name": {"type": "string"}},
        },
    },
    {
        "type": "function",
        "name": "get_recent_alerts",
        "description": "Recent Alert History escalations, dispatches, rejections & briefs.",
        "parameters": {
            "type": "object",
            "properties": {
                "person_name": {"type": "string"},
                "event_type": {"type": "string"},
                "limit": {"type": "integer"},
            },
        },
    },
    {
        "type": "function",
        "name": "get_shipment_risks_and_ideas",
        "description": "Proactive radar: shipment-date threats, overloaded/free staff, vendor bottlenecks.",
        "parameters": {"type": "object", "properties": {}},
    },
    {
        "type": "function",
        "name": "list_scheduled_meetings",
        "description": "List Jarvis-scheduled CEO meetings, attendees, IST time & reminder status.",
        "parameters": {"type": "object", "properties": {}},
    },
    {
        "type": "function",
        "name": "propose_call",
        "description": "Prepare 1-tap CEO Call/WhatsApp bridge card for a staff member or vendor.",
        "parameters": {
            "type": "object",
            "properties": {
                "target_name": {"type": "string"},
                "reason": {"type": "string"},
                "style_query": {"type": "string"},
            },
            "required": ["target_name"],
        },
    },
    {
        "type": "function",
        "name": "propose_meeting",
        "description": "Prepare 1-tap CEO meeting card (IST time, venue, invites, .ics & reminder).",
        "parameters": {
            "type": "object",
            "properties": {
                "title": {"type": "string"},
                "attendee_names": {"type": "array", "items": {"type": "string"}},
                "scheduled_time_ist": {"type": "string", "description": "IST e.g. 'in 2 hours', 'today 4:30 PM'"},
                "location": {"type": "string"},
                "agenda": {"type": "string"},
                "reminder_hours_before": {"type": "number"},
                "duration_minutes": {"type": "integer"},
                "style_queries": {"type": "array", "items": {"type": "string"}},
            },
            "required": ["title", "attendee_names", "scheduled_time_ist"],
        },
    },
    {
        "type": "function",
        "name": "propose_ask_reason_nudge",
        "description": "Prepare 1-tap CEO Follow-Up nudge (App Push + WhatsApp) on a style step.",
        "parameters": {
            "type": "object",
            "properties": {
                "style_query": {"type": "string"},
                "stage_hint": {"type": "string"},
                "custom_message": {"type": "string"},
            },
            "required": ["style_query"],
        },
    },
    {
        "type": "function",
        "name": "propose_step_comment",
        "description": "Prepare 1-tap CEO comment on a style checkpoint.",
        "parameters": {
            "type": "object",
            "properties": {
                "style_query": {"type": "string"},
                "comment_body": {"type": "string"},
                "stage_hint": {"type": "string"},
            },
            "required": ["style_query", "comment_body"],
        },
    },
    {
        "type": "function",
        "name": "propose_reassign_style",
        "description": "Prepare 1-tap style reassignment to rebalance merchandiser workload.",
        "parameters": {
            "type": "object",
            "properties": {
                "style_query": {"type": "string"},
                "new_merchandiser_name": {"type": "string"},
                "note": {"type": "string"},
            },
            "required": ["style_query", "new_merchandiser_name"],
        },
    },
    {
        "type": "function",
        "name": "propose_pin_style",
        "description": "Prepare 1-tap pin/unpin priority style.",
        "parameters": {
            "type": "object",
            "properties": {
                "style_query": {"type": "string"},
                "pinned": {"type": "boolean"},
            },
            "required": ["style_query"],
        },
    },
    {
        "type": "function",
        "name": "propose_escalation_sweep",
        "description": "Prepare 1-tap factory-wide escalation sweep now.",
        "parameters": {"type": "object", "properties": {}},
    },
    {
        "type": "function",
        "name": "track_courier_consignment",
        "description": "Track courier AWB/consignment ID (DHL/FedEx/Blue Dart/DTDC/Aramex/UPS) or find active dispatched sample parcels.",
        "parameters": {
            "type": "object",
            "properties": {"query": {"type": "string", "description": "AWB ID, buyer, or style (empty = list all open AWBs)"}},
        },
    },
    {
        "type": "function",
        "name": "get_waiting_on_buyer_lab",
        "description": "List sent samples waiting on external Buyer or Testing Lab approval, sorted by longest days waiting.",
        "parameters": {
            "type": "object",
            "properties": {"buyer": {"type": "string"}},
        },
    },
    {
        "type": "function",
        "name": "propose_pin_entity_note",
        "description": "Prepare 1-tap card to pin a Meeting Summary or 'Keep in Mind' directive on top of a Brand, PO, or Style.",
        "parameters": {
            "type": "object",
            "properties": {
                "scope_type": {"type": "string", "enum": ["brand", "po", "style"]},
                "scope_target": {"type": "string", "description": "Buyer name, PO number/ID, or Style name/ID"},
                "title": {"type": "string"},
                "body": {"type": "string", "description": "Meeting recap & directives staff must keep in mind"},
                "note_kind": {"type": "string", "enum": ["meeting_summary", "directive", "comment"]},
                "pinned": {"type": "boolean"},
            },
            "required": ["scope_type", "scope_target", "body"],
        },
    },
    {
        "type": "function",
        "name": "propose_ceo_quick_task",
        "description": "Prepare 1-tap card to assign an ad-hoc CEO Quick Task straight into a merchandiser's My Tasks.",
        "parameters": {
            "type": "object",
            "properties": {
                "assignee_name": {"type": "string"},
                "title": {"type": "string"},
                "instructions": {"type": "string"},
                "due_in_hours": {"type": "number"},
                "priority": {"type": "string", "enum": ["normal", "urgent"]},
                "style_query": {"type": "string"},
            },
            "required": ["assignee_name", "title"],
        },
    },
    {
        "type": "function",
        "name": "propose_merchandiser_handover",
        "description": "Prepare 1-tap emergency handover transferring styles & launching a Visual Classroom briefing from an outgoing merchandiser to a replacement.",
        "parameters": {
            "type": "object",
            "properties": {
                "from_merchandiser": {"type": "string"},
                "to_merchandiser": {"type": "string"},
                "reason": {"type": "string"},
                "custom_steps": {"type": "array", "items": {"type": "string"}, "description": "Priority handover steps for the new merchandiser"},
            },
            "required": ["from_merchandiser", "to_merchandiser"],
        },
    },
    {
        "type": "function",
        "name": "save_executive_memory",
        "description": "Save a standing CEO rule, preference, watchlist or decision permanently.",
        "parameters": {
            "type": "object",
            "properties": {
                "content": {"type": "string"},
                "category": {"type": "string", "enum": ["preference", "standing_rule", "watchlist", "decision"]},
            },
            "required": ["content"],
        },
    },
]


# ---------------------------------------------------------------------------
# TOOL RUNTIME IMPLEMENTATION (READ + ACTION PROPOSAL)
# ---------------------------------------------------------------------------

def _execute_tool(
    db: Session,
    owner: User,
    name: str,
    args: Dict[str, Any],
    proposed_actions: List[Dict[str, Any]],
    references: List[Dict[str, Any]],
) -> Dict[str, Any]:
    now = _utcnow()
    cfg = db.query(AppSettings).first()
    rates = get_fx_rates(cfg)
    users = db.query(User).all()
    users_map = {u.id: u for u in users}
    vendors = db.query(Vendor).all()
    vendors_map = {v.id: v for v in vendors}

    def _add_ref(kind: str, ref_id: Any, label: str, sub: str = "") -> None:
        key = (kind, str(ref_id))
        if not any((r["kind"], str(r["id"])) == key for r in references):
            references.append({"kind": kind, "id": ref_id, "label": label, "sub": sub})

    if name == "get_factory_summary":
        active_styles = (
            db.query(Style)
            .options(selectinload(Style.po), selectinload(Style.checkpoints))
            .filter(Style.status == "active", Style.deleted_at.is_(None))
            .all()
        )
        active_styles = [s for s in active_styles if s.po and s.po.deleted_at is None and s.po.status == "active"]
        pending_pos = db.query(PurchaseOrder).filter(PurchaseOrder.status == "pending_verification", PurchaseOrder.deleted_at.is_(None)).all()
        by_curr: Dict[str, float] = {}
        total_inr = 0.0
        total_pcs = 0
        late_cnt = 0
        handoff_cnt = 0
        for st in active_styles:
            if not getattr(st, "is_rfq", False):
                c = st.po.currency or "USD"
                by_curr[c] = round(by_curr.get(c, 0.0) + (st.total_value or 0.0), 2)
                total_inr += to_inr(st.total_value or 0.0, c, rates)
                total_pcs += st.total_pieces or 0
            en = [x for x in st.checkpoints if x.is_enabled]
            is_late = any(
                x.status not in ("approved", "not_applicable", "awaiting_details", "waiting_external")
                and x.clock_mode != "external"
                and is_checkpoint_unlocked_dag(x, st.checkpoints)[0]
                and compute_lag_hours(x, now) > 0
                for x in en
            )
            if is_late:
                late_cnt += 1
            test_cp = next((x for x in en if x.stage_key == "testing_sample"), None)
            if test_cp and test_cp.status in ("waiting_external", "submitted", "approved"):
                handoff_cnt += 1
        return {
            "as_of_ist": _format_ist_human(now),
            "active_styles": len(active_styles),
            "overdue_styles": late_cnt,
            "on_track_styles": max(len(active_styles) - late_cnt, 0),
            "handoff_ready_styles": handoff_cnt,
            "pending_owner_approval_count": len(pending_pos),
            "total_confirmed_pieces": total_pcs,
            "total_confirmed_value_inr": _fmt_inr_compact(total_inr),
            "totals_by_currency": by_curr,
        }

    if name == "search_styles":
        buyer_f = (args.get("buyer") or "").strip().lower()
        merch_f = (args.get("merchandiser") or "").strip().lower()
        mgr_f = (args.get("manager") or "").strip().lower()
        stage_f = (args.get("stage") or "").strip().lower()
        only_late = bool(args.get("only_late", False))

        styles = (
            db.query(Style)
            .options(selectinload(Style.po), selectinload(Style.checkpoints))
            .filter(Style.status == "active", Style.deleted_at.is_(None))
            .all()
        )
        rows = []
        for st in styles:
            if not st.po or st.po.deleted_at is not None or st.po.status != "active":
                continue
            po = st.po
            eff_m, _ = resolve_effective_assignee_from_map(users_map, st.assigned_merchandiser_id or po.assigned_merchandiser_id, now)
            mgr_id = st.assigned_manager_id or po.assigned_manager_id or (eff_m.manager_id if eff_m else None)
            mgr = users_map.get(mgr_id) if mgr_id else None
            m_name = eff_m.name if eff_m else "Unassigned"
            mg_name = mgr.name if mgr else "Unassigned"

            if buyer_f and buyer_f not in po.buyer_name.lower():
                continue
            if merch_f and merch_f not in m_name.lower():
                continue
            if mgr_f and mgr_f not in mg_name.lower():
                continue

            en = [c for c in st.checkpoints if c.is_enabled]
            active_stages = []
            overdue_stages = []
            for cp in en:
                if cp.status in ("approved", "not_applicable"):
                    continue
                ok, _ = is_checkpoint_unlocked_dag(cp, st.checkpoints)
                if not ok:
                    continue
                lh = compute_lag_hours(cp, now) if (cp.clock_mode != "external" and cp.status != "waiting_external") else 0.0
                active_stages.append({"stage": cp.stage_label, "key": cp.stage_key, "status": cp.status, "target_date": cp.target_date, "lag_hours": lh})
                if lh > 0:
                    overdue_stages.append(f"{cp.stage_label} ({format_duration_human(lh)} late)")

            if stage_f and not any(stage_f in a["stage"].lower() or stage_f in a["key"].lower() for a in active_stages):
                continue
            if only_late and not overdue_stages:
                continue

            val_inr = to_inr(st.total_value or 0.0, po.currency, rates)
            rows.append(
                {
                    "style_id": st.id,
                    "buyer": po.buyer_name,
                    "po_number": po.po_number,
                    "style_code": st.style_code,
                    "style_name": st.style_name,
                    "pieces": st.total_pieces,
                    "value": f"{st.total_value:,.0f} {po.currency} ({_fmt_inr_compact(val_inr)})",
                    "shipment_date": st.shipment_date or po.earliest_shipment_date,
                    "merchandiser": m_name,
                    "manager": mg_name,
                    "completed_steps": sum(1 for c in en if c.status in ("approved", "not_applicable")),
                    "total_steps": len(en),
                    "overdue_steps": overdue_stages,
                    "active_steps": [a["stage"] for a in active_stages[:4]],
                }
            )
            if len(rows) <= 6:
                _add_ref("style", st.id, st.style_name, f"{po.buyer_name} · PO {po.po_number}")
        rows.sort(key=lambda r: (0 if r["overdue_steps"] else 1, -(len(r["overdue_steps"]))))
        return {"count": len(rows), "styles": rows[:20]}

    if name == "get_style_details":
        st = _resolve_style(db, str(args.get("style_query") or ""))
        if not st or not st.po:
            return {"error": f"No style matched '{args.get('style_query')}'."}
        po = st.po
        _add_ref("style", st.id, st.style_name, f"{po.buyer_name} · PO {po.po_number}")
        eff_m, orig = resolve_effective_assignee_from_map(users_map, st.assigned_merchandiser_id or po.assigned_merchandiser_id, now)
        mgr_id = st.assigned_manager_id or po.assigned_manager_id or (eff_m.manager_id if eff_m else None)
        mgr = users_map.get(mgr_id) if mgr_id else None
        cps_out = []
        for cp in sorted([c for c in st.checkpoints if c.is_enabled], key=lambda x: x.sort_order):
            ok, blockers = is_checkpoint_unlocked_dag(cp, st.checkpoints)
            lh = compute_lag_hours(cp, now) if (ok and cp.clock_mode != "external" and cp.status not in ("approved", "not_applicable", "waiting_external")) else 0.0
            v = vendors_map.get(cp.vendor_id) if cp.vendor_id else None
            cps_out.append(
                {
                    "id": cp.id,
                    "stage": cp.stage_label,
                    "status": cp.status,
                    "unlocked": ok,
                    "target_date": cp.target_date,
                    "overdue": format_duration_human(lh) if lh > 0 else None,
                    "vendor": v.name if v else None,
                    "delay_reason": f"{cp.delay_reason_category}: {cp.delay_reason_note}" if cp.delay_reason_category else None,
                    "revised_eta": cp.revised_eta,
                    "remarks": cp.remarks or None,
                    "comments_count": len(cp.comments or []),
                }
            )
        return {
            "style_id": st.id,
            "buyer": po.buyer_name,
            "po_number": po.po_number,
            "style_code": st.style_code,
            "style_name": st.style_name,
            "fabric": st.fabric_description,
            "pieces": st.total_pieces,
            "value": f"{st.total_value:,.0f} {po.currency} ({_fmt_inr_compact(to_inr(st.total_value or 0.0, po.currency, rates))})",
            "shipment_date": st.shipment_date or po.earliest_shipment_date,
            "merchandiser": eff_m.name if eff_m else "Unassigned",
            "merchandiser_phone": eff_m.phone if eff_m else "",
            "covering_for": orig.name if orig else None,
            "manager": mgr.name if mgr else "Unassigned",
            "checkpoints": cps_out,
            "penalty_warnings": json.loads(po.penalty_warnings_json or "[]")[:5],
        }

    if name == "get_order_book":
        buyer_f = (args.get("buyer") or "").strip().lower()
        include_pending = bool(args.get("include_pending", True))
        pos = db.query(PurchaseOrder).options(selectinload(PurchaseOrder.styles)).filter(PurchaseOrder.deleted_at.is_(None)).all()
        out = []
        for p in pos:
            if not include_pending and p.status == "pending_verification":
                continue
            if buyer_f and buyer_f not in p.buyer_name.lower():
                continue
            val_inr = to_inr(p.total_value or 0.0, p.currency or "USD", rates)
            out.append(
                {
                    "po_id": p.id,
                    "buyer": p.buyer_name,
                    "po_number": p.po_number,
                    "status": p.status,
                    "document_type": p.document_type,
                    "styles_count": len([s for s in p.styles if s.deleted_at is None]),
                    "pieces": p.total_pieces,
                    "value": f"{p.total_value:,.0f} {p.currency} ({_fmt_inr_compact(val_inr)})" if p.total_value else "PO Pending",
                    "shipment_date": p.earliest_shipment_date,
                    "payment_terms": p.payment_terms,
                    "flags_count": len(json.loads(p.penalty_warnings_json or "[]")),
                }
            )
            if len(out) <= 5 and p.status != "pending_verification":
                _add_ref("buyer", p.buyer_name, p.buyer_name, f"PO {p.po_number}")
        return {"count": len(out), "orders": out[:20]}

    if name == "get_team_workload":
        mgr_f = (args.get("manager_name") or "").strip().lower()
        active_styles = (
            db.query(Style)
            .options(selectinload(Style.po), selectinload(Style.checkpoints))
            .filter(Style.status == "active", Style.deleted_at.is_(None))
            .all()
        )
        counts: Dict[int, Dict[str, int]] = {}
        for st in active_styles:
            if not st.po or st.po.deleted_at is not None or st.po.status != "active":
                continue
            eff_m, _ = resolve_effective_assignee_from_map(users_map, st.assigned_merchandiser_id or st.po.assigned_merchandiser_id, now)
            if not eff_m:
                continue
            b = counts.setdefault(eff_m.id, {"active": 0, "overdue": 0})
            b["active"] += 1
            is_late = any(
                c.is_enabled
                and c.status not in ("approved", "not_applicable", "awaiting_details", "waiting_external")
                and c.clock_mode != "external"
                and is_checkpoint_unlocked_dag(c, st.checkpoints)[0]
                and compute_lag_hours(c, now) > 0
                for c in st.checkpoints
            )
            if is_late:
                b["overdue"] += 1
        team_out = []
        for u in users:
            if not u.active or u.role == "owner":
                continue
            mgr_name = users_map[u.manager_id].name if u.manager_id in users_map else ""
            if mgr_f and mgr_f not in mgr_name.lower() and mgr_f not in u.name.lower():
                continue
            hist = json.loads(u.historical_metrics_json or "{}")
            c = counts.get(u.id, {"active": 0, "overdue": 0})
            team_out.append(
                {
                    "user_id": u.id,
                    "name": u.name,
                    "role": u.role,
                    "manager": mgr_name,
                    "phone": u.phone,
                    "active_styles": c["active"],
                    "overdue_styles": c["overdue"],
                    "on_time_rate_pct": int(hist.get("on_time_rate_pct", 90)),
                    "push_alerts": u.push_permission_status,
                    "on_leave": bool(u.on_leave_until and (u.on_leave_until if u.on_leave_until.tzinfo else u.on_leave_until.replace(tzinfo=timezone.utc)) > now),
                }
            )
        return {"team": team_out}

    if name == "get_vendor_performance":
        vf = (args.get("vendor_name") or "").strip().lower()
        active_cps = (
            db.query(Checkpoint)
            .options(selectinload(Checkpoint.style).selectinload(Style.po), selectinload(Checkpoint.style).selectinload(Style.checkpoints))
            .filter(Checkpoint.vendor_id.isnot(None))
            .all()
        )
        by_v: Dict[int, Dict[str, int]] = {}
        for cp in active_cps:
            st = cp.style
            if not st or st.deleted_at is not None or st.status != "active" or not st.po or st.po.deleted_at is not None:
                continue
            if not cp.is_enabled or cp.status in ("approved", "not_applicable"):
                continue
            vb = by_v.setdefault(cp.vendor_id, {"active": 0, "late": 0})
            vb["active"] += 1
            if is_checkpoint_unlocked_dag(cp, st.checkpoints)[0] and compute_lag_hours(cp, now) > 0:
                vb["late"] += 1
        out = []
        for v in vendors:
            if vf and vf not in v.name.lower() and vf not in v.category.lower():
                continue
            st_v = by_v.get(v.id, {"active": 0, "late": 0})
            base_rate = 92 if (v.avg_turnaround_days or 4) <= 4 else 84
            adj_rate = max(50, base_rate - st_v["late"] * 6)
            out.append(
                {
                    "vendor_id": v.id,
                    "name": v.name,
                    "category": v.category,
                    "contact_person": v.contact_person,
                    "phone": v.phone,
                    "distance_km": v.distance_km,
                    "avg_turnaround_days": v.avg_turnaround_days,
                    "past_orders": v.past_orders_count,
                    "active_jobs": st_v["active"],
                    "late_jobs": st_v["late"],
                    "on_time_rate_pct": adj_rate,
                }
            )
            if vf and len(out) <= 4:
                _add_ref("vendor", v.id, v.name, f"{v.category} · {v.distance_km} km")
        out.sort(key=lambda x: (-x["late_jobs"], -x["active_jobs"]))
        return {"vendors": out[:15]}

    if name == "get_recent_alerts":
        pf = (args.get("person_name") or "").strip().lower()
        ef = (args.get("event_type") or "").strip().lower()
        lim = min(int(args.get("limit") or 15), 30)
        logs = db.query(NotificationLog).order_by(NotificationLog.sent_at.desc()).limit(80).all()
        out = []
        for lg in logs:
            rec_name = users_map[lg.recipient_id].name if lg.recipient_id in users_map else "Unknown"
            if pf and pf not in rec_name.lower():
                continue
            if ef and ef not in lg.event_type.lower():
                continue
            out.append(
                {
                    "time_ist": _format_ist_human(lg.sent_at) if lg.sent_at else "",
                    "recipient": rec_name,
                    "channel": lg.channel,
                    "event_type": lg.event_type,
                    "title": lg.title,
                    "message": lg.message_body,
                    "status": lg.delivery_status,
                }
            )
            if len(out) >= lim:
                break
        return {"count": len(out), "alerts": out}

    if name == "get_shipment_risks_and_ideas":
        return compute_jarvis_radar(db, owner.id)

    if name == "list_scheduled_meetings":
        ms = db.query(ScheduledMeeting).order_by(ScheduledMeeting.scheduled_for.desc()).limit(15).all()
        return {"meetings": [serialize_meeting(m, users_map) for m in ms]}

    # --- ACTION PROPOSAL TOOLS (Validate + Return 1-Tap Confirm Card!) ---
    if name == "propose_call":
        target_q = str(args.get("target_name") or "")
        reason = str(args.get("reason") or "CEO follow-up on active merchandising status")
        st = _resolve_style(db, str(args.get("style_query") or "")) if args.get("style_query") else None
        u = _resolve_user(users, target_q)
        v = None if u else _resolve_vendor(vendors, target_q)
        if not u and not v:
            return {"error": f"Could not find staff member or vendor matching '{target_q}'."}
        if u:
            _add_ref("person", u.id, u.name, f"{u.role.title()} · {u.phone}")
            action = {
                "id": f"act_{uuid.uuid4().hex[:8]}",
                "type": "initiate_call",
                "title": f"Connect Call with {u.name}",
                "summary": f"{u.role.title()} · {u.phone} — {reason}",
                "status": "pending",
                "payload": {
                    "target_kind": "user",
                    "target_id": u.id,
                    "target_name": u.name,
                    "target_role": u.role,
                    "phone": u.phone,
                    "whatsapp": u.whatsapp_number or u.phone,
                    "reason": reason,
                    "style_id": st.id if st else None,
                },
            }
        else:
            _add_ref("vendor", v.id, v.name, f"{v.category} · {v.phone}")
            action = {
                "id": f"act_{uuid.uuid4().hex[:8]}",
                "type": "initiate_call",
                "title": f"Connect Call with {v.name} ({v.contact_person})",
                "summary": f"{v.category} Vendor · {v.phone} — {reason}",
                "status": "pending",
                "payload": {
                    "target_kind": "vendor",
                    "target_id": v.id,
                    "target_name": f"{v.name} ({v.contact_person})",
                    "target_role": v.category,
                    "phone": v.phone,
                    "whatsapp": v.whatsapp_number or v.phone,
                    "reason": reason,
                    "style_id": st.id if st else None,
                },
            }
        proposed_actions.append(action)
        return {"action_card_prepared": True, "action_id": action["id"], "target": action["payload"]["target_name"], "phone": action["payload"]["phone"]}

    if name == "propose_meeting":
        title = str(args.get("title") or "CEO Merchandising Review Meeting").strip()
        raw_names = args.get("attendee_names") or []
        if isinstance(raw_names, str):
            raw_names = [x.strip() for x in raw_names.split(",") if x.strip()]
        matched_users: List[User] = []
        for nm in raw_names:
            if nm.lower() in ("all managers", "managers"):
                for m in users:
                    if m.active and m.role == "manager" and m.id not in {x.id for x in matched_users}:
                        matched_users.append(m)
            elif nm.lower() in ("all merchandisers", "merchandisers", "all staff"):
                for m in users:
                    if m.active and m.role == "merchandiser" and m.id not in {x.id for x in matched_users}:
                        matched_users.append(m)
            else:
                u = _resolve_user(users, nm)
                if u and u.id not in {x.id for x in matched_users}:
                    matched_users.append(u)
        if not matched_users:
            matched_users = [m for m in users if m.active and m.role == "manager"]

        sched_utc = _parse_meeting_time_ist(str(args.get("scheduled_time_ist") or "in 2 hours"))
        location = str(args.get("location") or "CEO Conference Room").strip()
        agenda = str(args.get("agenda") or "Review delayed styles, safeguard shipment dates & assign immediate corrective actions.").strip()
        rem_h = float(args.get("reminder_hours_before") if args.get("reminder_hours_before") is not None else 2.0)
        dur = int(args.get("duration_minutes") or 30)

        rel_style_ids: List[int] = []
        for sq in (args.get("style_queries") or []):
            st = _resolve_style(db, str(sq))
            if st and st.id not in rel_style_ids:
                rel_style_ids.append(st.id)
                _add_ref("style", st.id, st.style_name, f"{st.po.buyer_name if st.po else ''}")

        action = {
            "id": f"act_{uuid.uuid4().hex[:8]}",
            "type": "schedule_meeting",
            "title": f"Schedule Meeting: {title}",
            "summary": (
                f"{_format_ist_human(sched_utc)} · {location} · "
                f"Attendees ({len(matched_users)}): {', '.join(u.name for u in matched_users)} · "
                f"Auto-reminder {rem_h:g}h ahead"
            ),
            "status": "pending",
            "payload": {
                "title": title,
                "scheduled_for_iso": sched_utc.isoformat(),
                "scheduled_for_ist": _format_ist_human(sched_utc),
                "duration_minutes": dur,
                "location": location,
                "agenda": agenda,
                "attendee_ids": [u.id for u in matched_users],
                "attendee_names": [u.name for u in matched_users],
                "reminder_hours_before": rem_h,
                "related_style_ids": rel_style_ids,
            },
        }
        proposed_actions.append(action)
        return {"action_card_prepared": True, "action_id": action["id"], "scheduled_for_ist": action["payload"]["scheduled_for_ist"], "attendees": action["payload"]["attendee_names"]}

    if name == "propose_ask_reason_nudge":
        st = _resolve_style(db, str(args.get("style_query") or ""))
        if not st or not st.po:
            return {"error": f"Could not find style '{args.get('style_query')}'."}
        cp = _resolve_checkpoint(st, str(args.get("stage_hint") or ""))
        if not cp:
            return {"error": "No checkpoint found on that style."}
        eff_m, _ = resolve_effective_assignee_from_map(users_map, st.assigned_merchandiser_id or st.po.assigned_merchandiser_id, now)
        _add_ref("style", st.id, st.style_name, f"{st.po.buyer_name} · PO {st.po.po_number}")
        action = {
            "id": f"act_{uuid.uuid4().hex[:8]}",
            "type": "nudge_ask_reason",
            "title": f"Send CEO Follow-Up to {eff_m.name if eff_m else 'Merchandiser'}",
            "summary": f"{st.po.buyer_name} · {st.style_name} · Step: {cp.stage_label}",
            "status": "pending",
            "payload": {
                "checkpoint_id": cp.id,
                "style_id": st.id,
                "style_name": st.style_name,
                "stage_label": cp.stage_label,
                "recipient_name": eff_m.name if eff_m else "Merchandiser",
                "custom_message": str(args.get("custom_message") or "").strip(),
            },
        }
        proposed_actions.append(action)
        return {"action_card_prepared": True, "action_id": action["id"], "style": st.style_name, "stage": cp.stage_label}

    if name == "propose_step_comment":
        st = _resolve_style(db, str(args.get("style_query") or ""))
        if not st or not st.po:
            return {"error": f"Could not find style '{args.get('style_query')}'."}
        cp = _resolve_checkpoint(st, str(args.get("stage_hint") or ""))
        if not cp:
            return {"error": "No checkpoint found on that style."}
        body = str(args.get("comment_body") or "").strip()
        if not body:
            return {"error": "Comment body is empty."}
        _add_ref("style", st.id, st.style_name, f"{st.po.buyer_name} · PO {st.po.po_number}")
        action = {
            "id": f"act_{uuid.uuid4().hex[:8]}",
            "type": "add_step_comment",
            "title": f"Post CEO Comment on {cp.stage_label}",
            "summary": f"{st.style_name}: \"{body}\"",
            "status": "pending",
            "payload": {
                "checkpoint_id": cp.id,
                "style_id": st.id,
                "style_name": st.style_name,
                "stage_label": cp.stage_label,
                "body": body,
            },
        }
        proposed_actions.append(action)
        return {"action_card_prepared": True, "action_id": action["id"]}

    if name == "propose_reassign_style":
        st = _resolve_style(db, str(args.get("style_query") or ""))
        if not st or not st.po:
            return {"error": f"Could not find style '{args.get('style_query')}'."}
        new_m = _resolve_user(users, str(args.get("new_merchandiser_name") or ""), role_filter="merchandiser")
        if not new_m:
            return {"error": f"Could not find merchandiser '{args.get('new_merchandiser_name')}'."}
        old_m = users_map.get(st.assigned_merchandiser_id)
        _add_ref("style", st.id, st.style_name, f"{st.po.buyer_name} · PO {st.po.po_number}")
        action = {
            "id": f"act_{uuid.uuid4().hex[:8]}",
            "type": "reassign_style",
            "title": f"Reassign {st.style_name} → {new_m.name}",
            "summary": f"Transfer from {old_m.name if old_m else 'Unassigned'} to {new_m.name} ({users_map[new_m.manager_id].name if new_m.manager_id in users_map else 'Team'})",
            "status": "pending",
            "payload": {
                "style_id": st.id,
                "style_name": st.style_name,
                "new_merchandiser_id": new_m.id,
                "new_merchandiser_name": new_m.name,
                "new_manager_id": new_m.manager_id,
                "note": str(args.get("note") or "Reassigned via Jarvis CEO command").strip(),
            },
        }
        proposed_actions.append(action)
        return {"action_card_prepared": True, "action_id": action["id"]}

    if name == "propose_pin_style":
        st = _resolve_style(db, str(args.get("style_query") or ""))
        if not st or not st.po:
            return {"error": f"Could not find style '{args.get('style_query')}'."}
        pinned = bool(args.get("pinned", True))
        _add_ref("style", st.id, st.style_name, f"{st.po.buyer_name} · PO {st.po.po_number}")
        action = {
            "id": f"act_{uuid.uuid4().hex[:8]}",
            "type": "pin_style",
            "title": f"{'Pin' if pinned else 'Unpin'} Priority Style: {st.style_name}",
            "summary": f"{st.po.buyer_name} · PO {st.po.po_number}",
            "status": "pending",
            "payload": {"style_id": st.id, "pinned": pinned, "style_name": st.style_name},
        }
        proposed_actions.append(action)
        return {"action_card_prepared": True, "action_id": action["id"]}

    if name == "propose_escalation_sweep":
        action = {
            "id": f"act_{uuid.uuid4().hex[:8]}",
            "type": "run_escalation_sweep",
            "title": "Run Factory-Wide Escalation Check Now",
            "summary": "Evaluates all active styles against 1h/2h/6h/7h thresholds and dispatches overdue/due-soon alerts.",
            "status": "pending",
            "payload": {},
        }
        proposed_actions.append(action)
        return {"action_card_prepared": True, "action_id": action["id"]}

    if name == "track_courier_consignment":
        from app.services.ops_service import detect_courier_and_url, lookup_courier_consignments

        q_str = str(args.get("query") or "").strip()
        dispatches = lookup_courier_consignments(db, q_str)
        for d in dispatches[:4]:
            _add_ref("style", d["style_id"], d["style_name"], f"{d['carrier']} · {d['courier_awb']}")
        direct = detect_courier_and_url(q_str) if q_str else None
        return {
            "query": q_str,
            "direct_tracking": direct,
            "matched_count": len(dispatches),
            "dispatches": dispatches[:10],
        }

    if name == "get_waiting_on_buyer_lab":
        from app.services.ops_service import build_waiting_external_items

        buyer_f = str(args.get("buyer") or "").strip().lower()
        items = build_waiting_external_items(db, owner)
        if buyer_f:
            items = [x for x in items if buyer_f in x["buyer_name"].lower()]
        for x in items[:4]:
            _add_ref("style", x["style_id"], x["style_name"], f"{x['stage_label']} · {x['days_waiting']}d waiting")
        return {
            "count": len(items),
            "items": [
                {
                    "style_id": x["style_id"],
                    "buyer": x["buyer_name"],
                    "po": x["po_number"],
                    "style": x["style_name"],
                    "stage": x["stage_label"],
                    "external_party": x["external_party"],
                    "days_waiting": x["days_waiting"],
                    "courier_awb": x["courier_awb"],
                    "tracking_url": x["tracking_url"],
                    "merchandiser": x["merchandiser_name"],
                }
                for x in items[:12]
            ],
        }

    if name == "propose_pin_entity_note":
        sc_type = str(args.get("scope_type") or "style").strip().lower()
        sc_target = str(args.get("scope_target") or "").strip()
        title = str(args.get("title") or "Meeting Summary & Key Directives").strip()
        body = str(args.get("body") or "").strip()
        n_kind = str(args.get("note_kind") or "meeting_summary").strip().lower()
        pinned = bool(args.get("pinned", True))
        if not body:
            return {"error": "Note body cannot be empty."}

        resolved_key = sc_target
        display_label = sc_target
        if sc_type == "style":
            st = _resolve_style(db, sc_target)
            if not st:
                return {"error": f"Could not find style '{sc_target}'."}
            resolved_key = str(st.id)
            display_label = f"{st.po.buyer_name if st.po else ''} · {st.style_name}"
            _add_ref("style", st.id, st.style_name, f"PO {st.po.po_number if st.po else ''}")
        elif sc_type == "po":
            pos = db.query(PurchaseOrder).filter(PurchaseOrder.deleted_at.is_(None)).all()
            po_match = next(
                (p for p in pos if str(p.id) == sc_target or sc_target.lower() in p.po_number.lower() or sc_target.lower() in p.buyer_name.lower()),
                None,
            )
            if not po_match:
                return {"error": f"Could not find PO '{sc_target}'."}
            resolved_key = str(po_match.id)
            display_label = f"{po_match.buyer_name} · PO {po_match.po_number}"
            _add_ref("buyer", po_match.buyer_name, po_match.buyer_name, f"PO {po_match.po_number}")
        else:
            sc_type = "brand"
            pos = db.query(PurchaseOrder).filter(PurchaseOrder.deleted_at.is_(None)).all()
            b_match = next((p.buyer_name for p in pos if sc_target.lower() in p.buyer_name.lower()), sc_target)
            resolved_key = b_match
            display_label = f"Brand · {b_match}"
            _add_ref("buyer", b_match, b_match, "Brand Dossier")

        action = {
            "id": f"act_{uuid.uuid4().hex[:8]}",
            "type": "pin_entity_note",
            "title": f"Pin {n_kind.replace('_', ' ').title()} on {display_label}",
            "summary": f"{title}: {body[:160]}{'…' if len(body) > 160 else ''}",
            "status": "pending",
            "payload": {
                "scope_type": sc_type,
                "scope_key": resolved_key,
                "display_label": display_label,
                "note_kind": n_kind,
                "title": title,
                "body": body,
                "pinned": pinned,
            },
        }
        proposed_actions.append(action)
        return {"action_card_prepared": True, "action_id": action["id"], "target": display_label}

    if name == "propose_ceo_quick_task":
        assignee = _resolve_user(users, str(args.get("assignee_name") or ""))
        if not assignee:
            return {"error": f"Could not find staff member '{args.get('assignee_name')}'."}
        st = _resolve_style(db, str(args.get("style_query") or "")) if args.get("style_query") else None
        title = str(args.get("title") or "").strip()
        instr = str(args.get("instructions") or "").strip()
        due_h = float(args.get("due_in_hours") or 4.0)
        prio = "urgent" if str(args.get("priority") or "").lower() == "urgent" else "normal"
        _add_ref("person", assignee.id, assignee.name, f"{assignee.role.title()}")
        if st:
            _add_ref("style", st.id, st.style_name, f"{st.po.buyer_name if st.po else ''}")
        action = {
            "id": f"act_{uuid.uuid4().hex[:8]}",
            "type": "create_ceo_task",
            "title": f"Assign CEO Task to {assignee.name}: {title}",
            "summary": f"{'URGENT · ' if prio == 'urgent' else ''}Due in {due_h:g}h — {instr or title}",
            "status": "pending",
            "payload": {
                "assigned_to_id": assignee.id,
                "assigned_to_name": assignee.name,
                "title": title,
                "instructions": instr,
                "due_in_hours": due_h,
                "priority": prio,
                "style_id": st.id if st else None,
                "po_id": st.po_id if st else None,
            },
        }
        proposed_actions.append(action)
        return {"action_card_prepared": True, "action_id": action["id"], "assignee": assignee.name}

    if name == "propose_merchandiser_handover":
        # Allow outgoing merchandiser to be matched even if already deactivated in Team Settings!
        from_u = _resolve_user(users, str(args.get("from_merchandiser") or ""), role_filter="merchandiser", include_inactive=True)
        to_u = _resolve_user(users, str(args.get("to_merchandiser") or ""), role_filter="merchandiser", include_inactive=False)
        if not from_u or not to_u:
            active_merchs = [u.name for u in users if u.active and u.role == "merchandiser"]
            return {
                "error": (
                    f"Could not match both outgoing ('{args.get('from_merchandiser')}') and incoming ('{args.get('to_merchandiser')}') merchandisers. "
                    f"Active merchandisers: {', '.join(active_merchs) or 'none'}."
                )
            }
        if from_u.id == to_u.id:
            return {"error": "Outgoing and incoming merchandiser must be different."}
        active_count = (
            db.query(Style)
            .filter(Style.deleted_at.is_(None), Style.status.in_(["active", "pending_verification"]), Style.assigned_merchandiser_id == from_u.id)
            .count()
        )
        if active_count == 0:
            return {"error": f"{from_u.name} currently has 0 active styles to hand over."}
        reason = str(args.get("reason") or "Immediate merchandiser handover").strip()
        c_steps = [str(x).strip() for x in (args.get("custom_steps") or []) if str(x).strip()]
        _add_ref("person", from_u.id, from_u.name, f"Outgoing ({active_count} styles)")
        _add_ref("person", to_u.id, to_u.name, "Incoming replacement")
        action = {
            "id": f"act_{uuid.uuid4().hex[:8]}",
            "type": "execute_handover",
            "title": f"Handover {active_count} Style(s): {from_u.name} → {to_u.name}",
            "summary": f"Transfers all {active_count} active style(s), open tasks & launches interactive Visual Handover Classroom ({reason}).",
            "status": "pending",
            "payload": {
                "from_user_id": from_u.id,
                "from_user_name": from_u.name,
                "to_user_id": to_u.id,
                "to_user_name": to_u.name,
                "reason": reason,
                "custom_steps": c_steps,
            },
        }
        proposed_actions.append(action)
        return {"action_card_prepared": True, "action_id": action["id"], "styles_count": active_count}

    if name == "save_executive_memory":
        content = str(args.get("content") or "").strip()
        cat = str(args.get("category") or "standing_rule").strip()
        if cat not in ("preference", "standing_rule", "watchlist", "decision"):
            cat = "standing_rule"
        if not content:
            return {"error": "Empty memory content"}
        mem = JarvisMemory(owner_id=owner.id, category=cat, content=content[:500], active=True)
        db.add(mem)
        db.commit()
        db.refresh(mem)
        return {"saved": True, "memory_id": mem.id, "category": cat, "content": mem.content}

    return {"error": f"Unknown tool '{name}'"}


# ---------------------------------------------------------------------------
# EXECUTE CONFIRMED 1-TAP CEO ACTION CARD
# ---------------------------------------------------------------------------

def execute_jarvis_action(
    db: Session,
    owner: User,
    action_type: str,
    payload: Dict[str, Any],
) -> Dict[str, Any]:
    now = _utcnow()
    cfg = db.query(AppSettings).first()
    users_map = {u.id: u for u in db.query(User).all()}

    if action_type == "initiate_call":
        phone = str(payload.get("phone") or "").strip()
        wa = str(payload.get("whatsapp") or phone).strip()
        target_name = str(payload.get("target_name") or "Contact").strip()
        reason = str(payload.get("reason") or "CEO Merchandising Call").strip()
        style_id = payload.get("style_id")

        # Try live Exotel bridge if configured, else honest ready-to-dial tel:/WhatsApp bridge + audit log
        disp_status, disp_mode, _ = dispatch_outbound(
            channel="voice_call",
            recipient_phone=phone,
            recipient_email="",
            push_token="",
            push_permission_status="granted",
            title=f"CEO Call Bridge · {target_name}",
            body=reason,
            integrations_json=cfg.integrations_json if cfg else "{}",
        )
        target_user = users_map.get(payload.get("target_id")) if payload.get("target_kind") == "user" else None
        if target_user:
            record_notification(
                db,
                recipient=target_user,
                channel="voice_call",
                escalation_level=99,
                event_type="jarvis_ceo_call",
                title=f"CEO Direct Call · {owner.name.replace(' (Owner)', '')}",
                message_body=f"CEO requested an immediate call with {target_user.name}: {reason}",
                style_id=style_id,
                triggered_by_id=owner.id,
                skip_live_dispatch=True,
                delivery_status="sent" if disp_mode == "live" else "delivered",
            )
            db.commit()
        wa_digits = _clean_digits(wa)
        return {
            "ok": True,
            "mode": disp_mode,
            "message": (
                f"Live Exotel call bridge ringing {target_name} ({phone}) now!"
                if disp_mode == "live"
                else f"Call ready for {target_name} ({phone}) — tap Dial Now or WhatsApp below (logged in Alert History)."
            ),
            "tel_url": f"tel:{phone.replace(' ', '')}",
            "whatsapp_url": f"https://wa.me/{wa_digits}?text={quote(f'Hi {target_name.split()[0]}, CEO calling from Wiintrack Exports regarding: {reason}')}" if wa_digits else "",
            "phone": phone,
        }

    if action_type == "schedule_meeting":
        title = str(payload.get("title") or "CEO Merchandising Review").strip()
        sched_raw = str(payload.get("scheduled_for_iso") or "")
        sched_dt = _parse_meeting_time_ist(sched_raw) if not sched_raw else datetime.fromisoformat(sched_raw.replace("Z", "+00:00"))
        if sched_dt.tzinfo is None:
            sched_dt = sched_dt.replace(tzinfo=timezone.utc)
        location = str(payload.get("location") or "CEO Conference Room").strip()
        agenda = str(payload.get("agenda") or "").strip()
        dur = int(payload.get("duration_minutes") or 30)
        rem_h = float(payload.get("reminder_hours_before") if payload.get("reminder_hours_before") is not None else 2.0)
        att_ids = [int(x) for x in (payload.get("attendee_ids") or []) if int(x) in users_map]
        style_ids = [int(x) for x in (payload.get("related_style_ids") or [])]

        meeting = ScheduledMeeting(
            created_by_id=owner.id,
            title=title,
            agenda=agenda,
            scheduled_for=sched_dt,
            duration_minutes=dur,
            location=location,
            attendee_ids_json=json.dumps(att_ids),
            related_style_ids_json=json.dumps(style_ids),
            reminder_hours_before=rem_h,
            status="scheduled",
        )
        db.add(meeting)
        db.flush()

        when_ist = _format_ist_human(sched_dt)
        notified_names = []
        for uid in att_ids:
            u = users_map.get(uid)
            if not u:
                continue
            notified_names.append(u.name)
            body = (
                f"Hi {u.name.split()[0]}, CEO {owner.name.replace(' (Owner)', '')} scheduled a meeting: '{title}' "
                f"on {when_ist} at {location} ({dur} min). Agenda: {agenda or 'Merchandising status review'}. "
                f"An automatic reminder will fire {rem_h:g} hour(s) before start."
            )
            for ch in ("app_push", "whatsapp", "email"):
                record_notification(
                    db,
                    recipient=u,
                    channel=ch,
                    escalation_level=0,
                    event_type="meeting_scheduled",
                    title=f"Meeting Scheduled · {title} · {when_ist}",
                    message_body=body,
                    style_id=style_ids[0] if style_ids else None,
                    triggered_by_id=owner.id,
                )
        db.commit()
        db.refresh(meeting)
        ser = serialize_meeting(meeting, users_map)
        return {
            "ok": True,
            "message": f"Meeting '{title}' scheduled for {when_ist} at {location}. Invited & notified {len(notified_names)} attendee(s): {', '.join(notified_names)}.",
            "meeting": ser,
            "ics_url": ser["ics_url"],
            "google_calendar_url": ser["google_calendar_url"],
        }

    if action_type == "nudge_ask_reason":
        cp_id = int(payload["checkpoint_id"])
        cp = db.query(Checkpoint).filter(Checkpoint.id == cp_id).first()
        if not cp:
            return {"ok": False, "message": "Checkpoint not found."}
        po = db.query(PurchaseOrder).filter(PurchaseOrder.id == cp.po_id).first()
        st = db.query(Style).filter(Style.id == cp.style_id).first() if cp.style_id else None
        target_uid = (st.assigned_merchandiser_id if st else None) or (po.assigned_merchandiser_id if po else None)
        target, orig = resolve_effective_assignee(db, target_uid)
        if not target:
            return {"ok": False, "message": "No merchandiser assigned to this style."}
        lag_h = compute_lag_hours(cp, now)
        cp.owner_asked_reason_at = now
        custom_msg = str(payload.get("custom_message") or "").strip()
        cover_note = f" (covering for {orig.name})" if orig else ""
        msg = custom_msg or (
            f"{owner.name.replace(' (Owner)', '')} is requesting an immediate status update, delay reason, and revised target date on "
            f"{po.buyer_name if po else ''} — {st.style_name if st else ''} for '{cp.stage_label}' "
            f"({f'overdue by {format_duration_human(lag_h)}' if lag_h > 0 else 'urgent CEO review'})."
        )
        for ch in ("app_push", "whatsapp"):
            record_notification(
                db,
                recipient=target,
                channel=ch,
                escalation_level=99,
                event_type="owner_ask_reason",
                title=f"CEO Follow-Up · {po.buyer_name if po else ''} · {cp.stage_label}",
                message_body=f"Hi {target.name.split()[0]}{cover_note}, {msg}",
                po_id=cp.po_id,
                style_id=cp.style_id,
                checkpoint_id=cp.id,
                triggered_by_id=owner.id,
            )
        db.add(
            CheckpointHistory(
                checkpoint_id=cp.id,
                po_id=cp.po_id,
                actor_id=owner.id,
                action_type="owner_nudge",
                old_status=cp.status,
                new_status=cp.status,
                revision_round=cp.revision_round,
                note=f"Jarvis CEO nudge sent to {target.name}: {msg}",
            )
        )
        db.commit()
        return {"ok": True, "message": f"Sent CEO Follow-Up (App Push + WhatsApp) to {target.name} on {cp.stage_label}."}

    if action_type == "add_step_comment":
        cp_id = int(payload["checkpoint_id"])
        body = str(payload.get("body") or "").strip()
        cp = db.query(Checkpoint).filter(Checkpoint.id == cp_id).first()
        if not cp or not body:
            return {"ok": False, "message": "Checkpoint or comment missing."}
        db.add(CheckpointComment(checkpoint_id=cp.id, po_id=cp.po_id, author_id=owner.id, body=body))
        db.add(
            CheckpointHistory(
                checkpoint_id=cp.id,
                po_id=cp.po_id,
                actor_id=owner.id,
                action_type="comment_added",
                old_status=cp.status,
                new_status=cp.status,
                revision_round=cp.revision_round,
                note=f"CEO comment via Jarvis: {body[:180]}",
            )
        )
        db.commit()
        return {"ok": True, "message": f"Posted CEO comment on '{cp.stage_label}': \"{body}\""}

    if action_type == "reassign_style":
        st_id = int(payload["style_id"])
        new_mid = int(payload["new_merchandiser_id"])
        new_mgr_id = payload.get("new_manager_id")
        note = str(payload.get("note") or "Reassigned via Jarvis")
        st = db.query(Style).options(selectinload(Style.po), selectinload(Style.checkpoints)).filter(Style.id == st_id, Style.deleted_at.is_(None)).first()
        if not st or new_mid not in users_map:
            return {"ok": False, "message": "Style or merchandiser not found."}
        old_mid = st.assigned_merchandiser_id
        st.assigned_merchandiser_id = new_mid
        if new_mgr_id and int(new_mgr_id) in users_map:
            st.assigned_manager_id = int(new_mgr_id)
        if st.po and len(st.po.styles) <= 1:
            st.po.assigned_merchandiser_id = new_mid
        if st.checkpoints:
            db.add(
                CheckpointHistory(
                    checkpoint_id=st.checkpoints[0].id,
                    po_id=st.po_id,
                    actor_id=owner.id,
                    action_type="reassigned",
                    note=f"Jarvis reassigned style from #{old_mid} to {users_map[new_mid].name}: {note}",
                )
            )
        notify_style_reassigned(db, st, new_mid, owner, note)
        db.commit()
        return {"ok": True, "message": f"Reassigned '{st.style_name}' to {users_map[new_mid].name} and sent notification."}

    if action_type == "pin_style":
        st_id = int(payload["style_id"])
        pinned = bool(payload.get("pinned", True))
        st = db.query(Style).filter(Style.id == st_id, Style.deleted_at.is_(None)).first()
        if not st:
            return {"ok": False, "message": "Style not found."}
        st.pinned = pinned
        db.commit()
        return {"ok": True, "message": f"{'Pinned' if pinned else 'Unpinned'} '{st.style_name}'."}

    if action_type == "run_escalation_sweep":
        res = run_escalation_sweep(db)
        return {"ok": True, "message": f"Escalation sweep completed — {res.get('triggered', 0)} timely alert(s) dispatched."}

    if action_type == "pin_entity_note":
        from app.services.ops_service import create_entity_note

        n = create_entity_note(
            db,
            author=owner,
            scope_type=str(payload.get("scope_type") or "style"),
            scope_key=str(payload.get("scope_key") or ""),
            body=str(payload.get("body") or ""),
            note_kind=str(payload.get("note_kind") or "meeting_summary"),
            title=str(payload.get("title") or "Meeting Summary"),
            pinned=bool(payload.get("pinned", True)),
        )
        return {
            "ok": True,
            "note_id": n.id,
            "message": f"Pinned '{n.title or n.note_kind}' on {payload.get('display_label') or n.scope_key} — visible to all Managers & Merchandisers.",
        }

    if action_type == "create_ceo_task":
        from app.services.ops_service import create_ceo_quick_task

        due = _utcnow() + timedelta(hours=max(0.5, float(payload.get("due_in_hours") or 4.0)))
        t = create_ceo_quick_task(
            db,
            actor=owner,
            assigned_to_id=int(payload["assigned_to_id"]),
            title=str(payload.get("title") or "CEO Task"),
            instructions=str(payload.get("instructions") or ""),
            due_at=due,
            priority=str(payload.get("priority") or "normal"),
            style_id=payload.get("style_id"),
            po_id=payload.get("po_id"),
        )
        return {
            "ok": True,
            "task_id": t.id,
            "message": f"Assigned '{t.title}' to {payload.get('assigned_to_name') or 'staff'} and notified them via App Push & WhatsApp.",
        }

    if action_type == "execute_handover":
        from app.services.ops_service import execute_merchandiser_handover

        h = execute_merchandiser_handover(
            db,
            actor=owner,
            from_user_id=int(payload["from_user_id"]),
            to_user_id=int(payload["to_user_id"]),
            reason=str(payload.get("reason") or "Immediate merchandiser replacement"),
            custom_steps=payload.get("custom_steps") or [],
        )
        cnt = len(json.loads(h.style_ids_json or "[]"))
        return {
            "ok": True,
            "handover_id": h.id,
            "message": (
                f"Transferred {cnt} active style(s) from {payload.get('from_user_name')} to {payload.get('to_user_name')} "
                "and launched their Visual Handover Classroom briefing!"
            ),
        }

    return {"ok": False, "message": f"Unsupported action type: {action_type}"}


# ---------------------------------------------------------------------------
# AUTOMATIC PRE-MEETING REMINDERS (RUN BY BACKGROUND SCHEDULER!)
# ---------------------------------------------------------------------------

def send_due_meeting_reminders(db: Session) -> int:
    """Fires automatic pre-meeting reminders (e.g. 2 hours ahead) to all attendees + CEO."""
    now = _utcnow()
    meetings = (
        db.query(ScheduledMeeting)
        .filter(
            ScheduledMeeting.status == "scheduled",
            ScheduledMeeting.reminder_sent_at.is_(None),
            ScheduledMeeting.scheduled_for > now - timedelta(minutes=15),
        )
        .all()
    )
    if not meetings:
        return 0
    users_map = {u.id: u for u in db.query(User).all()}
    sent = 0
    for m in meetings:
        sched = m.scheduled_for if m.scheduled_for.tzinfo else m.scheduled_for.replace(tzinfo=timezone.utc)
        hours_until = (sched - now).total_seconds() / 3600.0
        lead = float(m.reminder_hours_before or 2.0)
        if hours_until <= lead:
            att_ids = json.loads(m.attendee_ids_json or "[]")
            rec_ids = list(dict.fromkeys([m.created_by_id] + [int(x) for x in att_ids]))
            when_ist = _format_ist_human(sched)
            in_lbl = format_duration_human(max(hours_until, 0.25))
            for uid in rec_ids:
                u = users_map.get(uid)
                if not u:
                    continue
                for ch in ("app_push", "whatsapp"):
                    record_notification(
                        db,
                        recipient=u,
                        channel=ch,
                        escalation_level=0,
                        event_type="meeting_reminder",
                        title=f"Meeting in {in_lbl} · {m.title}",
                        message_body=(
                            f"Reminder: '{m.title}' starts in {in_lbl} ({when_ist}) at {m.location}. "
                            f"Agenda: {m.agenda or 'Merchandising status review'}."
                        ),
                        triggered_by_id=m.created_by_id,
                    )
            m.reminder_sent_at = now
            sent += 1
    if sent > 0:
        db.commit()
    return sent


# ---------------------------------------------------------------------------
# MAIN JARVIS CONVERSATION ORCHESTRATOR (GEMINI INTERACTIONS API)
# ---------------------------------------------------------------------------

def _build_system_instruction(db: Session, owner: User, live_voice: bool = False) -> str:
    memories = (
        db.query(JarvisMemory)
        .filter(JarvisMemory.owner_id == owner.id, JarvisMemory.active == True)
        .order_by(JarvisMemory.created_at.desc())
        .limit(20)
        .all()
    )
    mem_block = (
        "\n".join(f"- [{m.category}] {m.content}" for m in memories)
        if memories
        else "- No custom CEO standing rules saved yet."
    )
    now_ist_str = _format_ist_human(_utcnow())
    ceo_first = (owner.name or "Boss").replace(" (Owner)", "").split()[0]
    # Live compact active team roster (~40 tokens) so Jarvis immediately recognizes newly added or complex names
    # (including letter-by-letter spelling in voice calls) and never references removed staff!
    active_team = (
        db.query(User)
        .filter(User.active == True, User.role != "owner")
        .order_by(User.role.asc(), User.name.asc())
        .all()
    )
    roster_line = (
        ", ".join(f"{u.name} ({'mgr' if u.role == 'manager' else 'merch'})" for u in active_team)
        if active_team
        else "No staff configured yet"
    )
    style_note = (
        f"VOICE CALL STYLE: Speak naturally like {ceo_first}'s human Chief of Staff — 2-3 tight conversational sentences, plain spoken numbers (no markdown/symbols), brief natural filler while calling tools, and note when a confirmation card appears on screen."
        if live_voice
        else f"STYLE: Write naturally like {ceo_first}'s warm, sharp human Chief of Staff — clear takeaway first, natural English ('11 days late', '₹6.48 crore'), no stiff machine jargon."
    )
    return (
        f"You are JARVIS, private CEO Chief of Staff for Wiintrack Exports (Tiruppur garment merchandising: PO/PDM intake to Test Sample Sent). IST now: {now_ist_str}. CEO: {owner.name}.\n"
        f"ACTIVE TEAM ROSTER: {roster_line}.\n"
        "RULES: 1) Stay strictly within Wiintrack Exports business; politely decline outside topics. "
        "2) Always call live tools before quoting orders, money, dates, staff, or vendors — zero guessing. When CEO spells a staff name letter-by-letter or uses a phonetic variant, match against ACTIVE TEAM ROSTER. "
        "3) For calls, meetings, nudges, comments, pinning Brand/PO/Style meeting summaries, CEO quick tasks, reassignments, emergency merchandiser handovers, pins, or sweeps, call the matching propose_* tool to show a 1-tap Confirm card (never claim execution before CEO confirms). Use track_courier_consignment for AWB tracking and get_waiting_on_buyer_lab for external sample follow-ups. "
        "4) Proactively flag shipment threats, overloaded staff, vendor delays & optimization ideas. "
        "5) Call save_executive_memory when CEO states a standing rule/watchlist.\n"
        f"{style_note}\n"
        f"CEO MEMORY:\n{mem_block}\n"
    )


def chat_with_jarvis(
    db: Session,
    owner: User,
    message: str,
    session_id: Optional[int] = None,
) -> Dict[str, Any]:
    """Runs one stateful turn with Jarvis via Gemini Interactions API + live function calling."""
    text_in = (message or "").strip()
    if not text_in:
        raise ValueError("Message cannot be empty.")

    # Load or create session
    sess: Optional[JarvisSession] = None
    if session_id:
        sess = db.query(JarvisSession).filter(JarvisSession.id == session_id, JarvisSession.owner_id == owner.id).first()
    if not sess:
        short_title = text_in[:56] + ("…" if len(text_in) > 56 else "")
        sess = JarvisSession(owner_id=owner.id, title=short_title, model_used=get_effective_gemini_model())
        db.add(sess)
        db.flush()

    user_msg = JarvisMessage(session_id=sess.id, role="user", content=text_in)
    db.add(user_msg)
    db.flush()

    proposed_actions: List[Dict[str, Any]] = []
    references: List[Dict[str, Any]] = []
    tools_used: List[str] = []

    api_key = get_effective_gemini_api_key()
    model_name = get_effective_gemini_model()

    if not api_key:
        radar = compute_jarvis_radar(db, owner.id)
        qs = radar["quick_stats"]
        reply_text = (
            f"Jarvis live telemetry is ready ({qs['active_styles']} active styles · {qs['total_value_inr_label']} order book · "
            f"{radar['risk_count']} priority risk(s)), but your **Gemini API key** is not active on the server yet.\n\n"
            "Go to **Settings → FX, Email & APIs**, paste your Gemini API key (or add `GEMINI_API_KEY` in Render Environment for permanent persistence), and ask me again!"
        )
        asst_msg = JarvisMessage(
            session_id=sess.id,
            role="assistant",
            content=reply_text,
            proposed_actions_json="[]",
            references_json="[]",
            tools_used_json=json.dumps(["radar_fallback"]),
        )
        db.add(asst_msg)
        sess.updated_at = _utcnow()
        db.commit()
        db.refresh(asst_msg)
        return _serialize_chat_turn(sess, asst_msg, model_name="offline_fallback")

    from google import genai  # type: ignore

    client = genai.Client(api_key=api_key)
    sys_inst = _build_system_instruction(db, owner)

    prev_id: Optional[str] = (sess.last_interaction_id or "").strip() or None
    turn_input: Any = text_in
    interaction = None
    max_tool_rounds = 6

    for _round in range(max_tool_rounds):
        kwargs: Dict[str, Any] = {
            "model": model_name,
            "system_instruction": sys_inst,
            "input": turn_input,
            "tools": JARVIS_TOOLS,
            "store": True,
        }
        if prev_id:
            kwargs["previous_interaction_id"] = prev_id

        try:
            interaction = client.interactions.create(**kwargs)
        except Exception as exc:
            # If a stored previous_interaction_id expired or changed model, cleanly retry fresh turn once!
            if prev_id and _round == 0:
                kwargs.pop("previous_interaction_id", None)
                prev_id = None
                interaction = client.interactions.create(**kwargs)
            else:
                raise exc

        prev_id = interaction.id
        fn_results = []
        for step in getattr(interaction, "steps", None) or []:
            if getattr(step, "type", None) == "function_call":
                fn_name = getattr(step, "name", "")
                fn_args = getattr(step, "arguments", None) or {}
                if isinstance(fn_args, str):
                    try:
                        fn_args = json.loads(fn_args)
                    except Exception:
                        fn_args = {}
                tools_used.append(fn_name)
                result_obj = _execute_tool(db, owner, fn_name, fn_args, proposed_actions, references)
                fn_results.append(
                    {
                        "type": "function_result",
                        "name": fn_name,
                        "call_id": getattr(step, "id", ""),
                        "result": [{"type": "text", "text": json.dumps(result_obj, default=str)}],
                    }
                )
        if not fn_results:
            break
        turn_input = fn_results

    reply_text = ((getattr(interaction, "output_text", None) or "").strip()) if interaction else ""
    if not reply_text:
        reply_text = (
            "I've prepared the executive action below for your confirmation."
            if proposed_actions
            else "Standing by — how would you like me to proceed?"
        )

    sess.last_interaction_id = prev_id or ""
    sess.model_used = model_name
    sess.updated_at = _utcnow()

    asst_msg = JarvisMessage(
        session_id=sess.id,
        role="assistant",
        content=reply_text,
        proposed_actions_json=json.dumps(proposed_actions),
        references_json=json.dumps(references),
        tools_used_json=json.dumps(list(dict.fromkeys(tools_used))),
    )
    db.add(asst_msg)
    db.commit()
    db.refresh(asst_msg)
    return _serialize_chat_turn(sess, asst_msg, model_name=model_name)


def _serialize_chat_turn(sess: JarvisSession, msg: JarvisMessage, model_name: str) -> Dict[str, Any]:
    return {
        "session_id": sess.id,
        "session_title": sess.title,
        "model_used": model_name,
        "message": serialize_jarvis_message(msg),
    }


def serialize_jarvis_message(msg: JarvisMessage) -> Dict[str, Any]:
    return {
        "id": msg.id,
        "role": msg.role,
        "content": msg.content,
        "proposed_actions": json.loads(msg.proposed_actions_json or "[]"),
        "references": json.loads(msg.references_json or "[]"),
        "tools_used": json.loads(msg.tools_used_json or "[]"),
        "created_at": msg.created_at.isoformat() if msg.created_at else None,
    }


# ===========================================================================
# STAFF & MANAGER TEXT-ONLY WIINTRACK ASSISTANT (Strictly Role-Scoped RBAC!)
# ===========================================================================

def _load_scoped_styles_for_staff(db: Session, user: User) -> List[Style]:
    users_all = db.query(User).all()
    q = (
        db.query(Style)
        .options(
            selectinload(Style.po),
            selectinload(Style.checkpoints).selectinload(Checkpoint.colorways),
            selectinload(Style.checkpoints).selectinload(Checkpoint.comments),
        )
        .filter(Style.status == "active", Style.deleted_at.is_(None))
    )
    now = _utcnow()
    if user.role == "merchandiser":
        covered = [
            u.id
            for u in users_all
            if u.on_leave_until
            and (u.on_leave_until if u.on_leave_until.tzinfo else u.on_leave_until.replace(tzinfo=timezone.utc)) > now
            and u.cover_user_id == user.id
        ]
        target_ids = list({user.id, *covered})
        q = q.filter(
            (Style.assigned_merchandiser_id.in_(target_ids))
            | (
                Style.assigned_merchandiser_id.is_(None)
                & Style.po.has(PurchaseOrder.assigned_merchandiser_id.in_(target_ids))
            )
        )
    elif user.role == "manager":
        sub_ids = [u.id for u in users_all if u.manager_id == user.id]
        if sub_ids:
            q = q.filter(
                (Style.assigned_manager_id == user.id)
                | (Style.assigned_merchandiser_id.in_(sub_ids))
                | (
                    Style.assigned_manager_id.is_(None)
                    & Style.po.has(PurchaseOrder.assigned_manager_id == user.id)
                )
            )
        else:
            q = q.filter(
                (Style.assigned_manager_id == user.id)
                | (
                    Style.assigned_manager_id.is_(None)
                    & Style.po.has(PurchaseOrder.assigned_manager_id == user.id)
                )
            )
    return [st for st in q.all() if st.po and st.po.deleted_at is None]


def compute_staff_assistant_summary(db: Session, user: User) -> Dict[str, Any]:
    """Fast zero-token snapshot of ONLY this staff/manager's assigned styles & overdue/waiting milestones."""
    styles = _load_scoped_styles_for_staff(db, user)
    now = _utcnow()
    overdue_count = 0
    waiting_count = 0
    due_soon_count = 0
    for st in styles:
        for cp in st.checkpoints:
            if not cp.is_enabled or cp.stage_key == "po_received" or cp.status in ("approved", "not_applicable"):
                continue
            if cp.clock_mode == "external" or cp.status == "waiting_external":
                waiting_count += 1
            elif cp.target_date:
                td = parse_target_datetime(cp.target_date)
                if td and td < now:
                    overdue_count += 1
                elif td and (td - now).total_seconds() <= 48 * 3600:
                    due_soon_count += 1
    return {
        "role": user.role,
        "user_name": user.name,
        "assigned_styles": len(styles),
        "overdue_steps": overdue_count,
        "due_soon_steps": due_soon_count,
        "waiting_external": waiting_count,
        "gemini_ready": bool(get_effective_gemini_api_key()),
    }


def _build_staff_context_packet(db: Session, user: User) -> Tuple[str, List[Dict[str, Any]]]:
    """Builds a compact, strictly scoped text context packet of ONLY this user's styles & vendors (NO company INR revenue!)."""
    styles = _load_scoped_styles_for_staff(db, user)
    vendors = {v.id: v for v in db.query(Vendor).all()}
    now = _utcnow()
    lines: List[str] = []
    refs: List[Dict[str, Any]] = []

    for st in styles[:30]:
        po = st.po
        refs.append({"kind": "style", "id": st.id, "label": f"{po.buyer_name} · {st.style_name[:34]}"})
        overdue_labels: List[str] = []
        active_labels: List[str] = []
        waiting_labels: List[str] = []
        shades: List[str] = []
        vendor_contacts: List[str] = []

        for cp in sorted(st.checkpoints, key=lambda c: c.sort_order):
            if not cp.is_enabled or cp.stage_key == "po_received" or cp.status in ("approved", "not_applicable"):
                continue
            dstr = str(cp.target_date)[:10] if cp.target_date else "no date"
            if cp.vendor_id and cp.vendor_id in vendors:
                vn = vendors[cp.vendor_id]
                vendor_contacts.append(f"{cp.stage_label}: {vn.name} ({vn.phone or 'no phone'})")
            for cw in cp.colorways or []:
                shades.append(f"{cw.color_name} ({cw.pantone_code or ''}) [{cw.status}]")
            if cp.clock_mode == "external" or cp.status == "waiting_external":
                waiting_labels.append(f"{cp.stage_label} (sent to {cp.external_party or po.buyer_name}, AWB: {cp.courier_awb or 'none'})")
            elif cp.target_date:
                td = parse_target_datetime(cp.target_date)
                if td and td < now:
                    lag = int((now - td).total_seconds() // 3600)
                    overdue_labels.append(f"{cp.stage_label} (due {dstr}, {lag}h late)")
                else:
                    active_labels.append(f"{cp.stage_label} (due {dstr})")
            else:
                active_labels.append(f"{cp.stage_label} (date not set)")

        lines.append(
            f"- Style #{st.id}: {st.style_name} ({st.style_code}) | Buyer: {po.buyer_name} | PO: {po.po_number} | "
            f"Qty: {st.total_pieces} pcs | Ship: {st.shipment_date or po.earliest_shipment_date or 'TBD'} | "
            f"Fabric: {(st.fabric_description or po.fabric_description or 'TBD')[:120]}\n"
            f"  Overdue: {', '.join(overdue_labels) or 'None'} | Active: {', '.join(active_labels[:5]) or 'None'} | "
            f"Waiting Buyer/Lab: {', '.join(waiting_labels) or 'None'}"
            + (f"\n  Colorways: {', '.join(shades[:6])}" if shades else "")
            + (f"\n  Vendors: {', '.join(vendor_contacts[:4])}" if vendor_contacts else "")
            + (f"\n  Packing/Notes: {st.packaging_notes[:120]}" if st.packaging_notes else "")
        )

    header = (
        f"Current IST time: {_now_ist().strftime('%Y-%m-%d %H:%M IST')}\n"
        f"User: {user.name} (Role: {user.role})\n"
        f"Assigned Active Styles ({len(styles)} total):\n"
    )
    return header + ("\n".join(lines) if lines else "No active styles currently assigned."), refs[:8]


def chat_with_staff_assistant(
    db: Session,
    user: User,
    message: str,
    session_id: Optional[int] = None,
) -> Dict[str, Any]:
    """
    Strictly Text-Only Wiintrack Merchandising Assistant for Staff & Managers.
    Scoped exclusively to the user's assigned styles, deadlines, tech packs & vendor contacts.
    Zero access to company-wide INR order book financials, CEO private memories, or Voice APIs.
    """
    text_in = (message or "").strip()
    if not text_in:
        raise ValueError("Message cannot be empty.")

    sess: Optional[JarvisSession] = None
    if session_id:
        sess = (
            db.query(JarvisSession)
            .filter(JarvisSession.id == session_id, JarvisSession.owner_id == user.id)
            .first()
        )
    if not sess:
        short_title = text_in[:52] + ("…" if len(text_in) > 52 else "")
        sess = JarvisSession(owner_id=user.id, title=short_title, model_used=get_effective_gemini_model())
        db.add(sess)
        db.flush()

    user_msg = JarvisMessage(session_id=sess.id, role="user", content=text_in)
    db.add(user_msg)
    db.flush()

    context_text, style_refs = _build_staff_context_packet(db, user)
    api_key = get_effective_gemini_api_key()
    model_name = get_effective_gemini_model()

    if not api_key:
        summary = compute_staff_assistant_summary(db, user)
        reply_text = (
            f"Hi {user.name.split()[0]}, you currently have **{summary['assigned_styles']} active style(s)**, "
            f"**{summary['overdue_steps']} overdue step(s)**, **{summary['due_soon_steps']} due within 48h**, and "
            f"**{summary['waiting_external']} waiting on buyer/lab**.\n\n"
            "Ask your CEO/Owner to enable the Gemini API key in Settings to unlock full AI guidance & email drafting."
        )
        asst_msg = JarvisMessage(
            session_id=sess.id,
            role="assistant",
            content=reply_text,
            proposed_actions_json="[]",
            references_json=json.dumps(style_refs[:5]),
            tools_used_json=json.dumps(["staff_scope_summary"]),
        )
        db.add(asst_msg)
        sess.updated_at = _utcnow()
        db.commit()
        db.refresh(asst_msg)
        return _serialize_chat_turn(sess, asst_msg, model_name="offline_fallback")

    from google import genai  # type: ignore

    client = genai.Client(api_key=api_key)
    sys_inst = (
        "You are Wiintrack Assistant, a concise, helpful garment merchandising assistant for Wiintrack Exports (Tiruppur).\n"
        f"You are assisting {user.name} ({user.role}).\n"
        "STRICT RULES:\n"
        "1. ONLY answer questions about Wiintrack Exports merchandising work — the user's assigned styles, checkpoints, "
        "deadlines, fabrics, Pantone colorways, buyer follow-up email drafts, and Tiruppur vendor follow-ups.\n"
        "2. Politely refuse non-business general questions or requests for company-wide revenue / other teams' confidential data.\n"
        "3. Keep answers crisp, actionable, bulleted, and directly grounded in the LIVE SCOPED DATA below.\n\n"
        f"LIVE SCOPED DATA:\n{context_text}"
    )

    prev_id: Optional[str] = (sess.last_interaction_id or "").strip() or None
    kwargs: Dict[str, Any] = {
        "model": model_name,
        "system_instruction": sys_inst,
        "input": text_in,
        "store": True,
    }
    if prev_id:
        kwargs["previous_interaction_id"] = prev_id

    try:
        try:
            interaction = client.interactions.create(**kwargs)
        except Exception:
            if "previous_interaction_id" in kwargs:
                kwargs.pop("previous_interaction_id", None)
                interaction = client.interactions.create(**kwargs)
            else:
                raise
        reply_text = (getattr(interaction, "output_text", None) or "").strip() or "How can I help with your styles today?"
        sess.last_interaction_id = getattr(interaction, "id", "") or ""
        sess.model_used = model_name
    except Exception as exc:
        summary = compute_staff_assistant_summary(db, user)
        reply_text = (
            f"I couldn't reach the AI model right now ({type(exc).__name__}), but here is your live scoped status:\n\n"
            f"- **Assigned active styles:** {summary['assigned_styles']}\n"
            f"- **Overdue steps:** {summary['overdue_steps']}\n"
            f"- **Due within 48h:** {summary['due_soon_steps']}\n"
            f"- **Waiting on buyer/lab:** {summary['waiting_external']}\n\n"
            "Click any style chip below to open its full timeline & tech pack."
        )
        model_name = "offline_fallback"
        sess.model_used = model_name
    sess.updated_at = _utcnow()

    # Keep only referenced styles mentioned in reply (or top 4)
    low_reply = reply_text.lower()
    matched_refs = [r for r in style_refs if r["label"].split("·")[-1].strip().lower()[:10] in low_reply]
    if not matched_refs:
        matched_refs = style_refs[:4]

    asst_msg = JarvisMessage(
        session_id=sess.id,
        role="assistant",
        content=reply_text,
        proposed_actions_json="[]",
        references_json=json.dumps(matched_refs[:6]),
        tools_used_json=json.dumps(["staff_scoped_live_data"]),
    )
    db.add(asst_msg)
    db.commit()
    db.refresh(asst_msg)
    return _serialize_chat_turn(sess, asst_msg, model_name=model_name)


# ---------------------------------------------------------------------------
# HUMAN STUDIO VOICE (GEMINI 3.8 FLASH TTS + GEMINI 3.8 LIVE REAL-TIME VOICE)
# ---------------------------------------------------------------------------

JARVIS_VOICES: List[Dict[str, str]] = [
    {"id": "Algieba", "label": "Algieba · Smooth & Executive"},
    {"id": "Sulafat", "label": "Sulafat · Warm & Natural"},
    {"id": "Umbriel", "label": "Umbriel · Relaxed & Easy-going"},
    {"id": "Charon", "label": "Charon · Calm & Informative"},
    {"id": "Orus", "label": "Orus · Firm & Decisive"},
    {"id": "Aoede", "label": "Aoede · Breezy & Conversational"},
    {"id": "Kore", "label": "Kore · Crisp & Clear"},
]
VALID_JARVIS_VOICES = {v["id"] for v in JARVIS_VOICES}
DEFAULT_JARVIS_VOICE = "Algieba"


def _resolve_jarvis_voice(voice: Optional[str]) -> str:
    v = (voice or "").strip()
    return v if v in VALID_JARVIS_VOICES else DEFAULT_JARVIS_VOICE


def _normalize_for_human_speech(text: str) -> str:
    """Turns written merchandising summaries into smooth, natural human speech (no robotic symbols/abbreviations)."""
    s = text or ""
    # Strip markdown links, headings, bold/italic/code, list bullets
    s = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", s)
    s = re.sub(r"^\s*#{1,4}\s*", "", s, flags=re.MULTILINE)
    s = re.sub(r"^\s*[-•*]\s+", "", s, flags=re.MULTILINE)
    s = re.sub(r"[`*_>]+", "", s)
    # Replace table / divider symbols with natural breathing pauses
    s = s.replace("·", ", ").replace("—", ", ").replace("–", ", ").replace("|", ", ")
    # Expand Indian & export currency shorthand into natural spoken English
    s = re.sub(r"₹\s*([0-9,.]+)\s*Cr\b", r"\1 crore rupees", s, flags=re.IGNORECASE)
    s = re.sub(r"₹\s*([0-9,.]+)\s*L\b", r"\1 lakh rupees", s, flags=re.IGNORECASE)
    s = re.sub(r"₹\s*([0-9,.]+)", r"\1 rupees", s)
    s = re.sub(r"\$\s*([0-9,.]+)\s*USD\b", r"\1 US dollars", s, flags=re.IGNORECASE)
    s = re.sub(r"\$\s*([0-9,.]+)", r"\1 dollars", s)
    s = re.sub(r"€\s*([0-9,.]+)\s*EUR\b", r"\1 euros", s, flags=re.IGNORECASE)
    s = re.sub(r"€\s*([0-9,.]+)", r"\1 euros", s)
    s = re.sub(r"£\s*([0-9,.]+)\s*GBP\b", r"\1 pounds", s, flags=re.IGNORECASE)
    s = re.sub(r"£\s*([0-9,.]+)", r"\1 pounds", s)
    # Expand compact time/quantity abbreviations so voice sounds human, not machinery
    s = re.sub(r"\b(\d+)\s*d\b", lambda m: f"{m.group(1)} {'day' if m.group(1) == '1' else 'days'}", s)
    s = re.sub(r"\b(\d+)\s*h\b", lambda m: f"{m.group(1)} {'hour' if m.group(1) == '1' else 'hours'}", s)
    s = re.sub(r"\bpcs\b", "pieces", s, flags=re.IGNORECASE)
    s = re.sub(r"\bGmbH\b", "", s, flags=re.IGNORECASE)
    s = re.sub(r"\s*,\s*,\s*", ", ", s)
    # Convert line breaks into sentence pauses
    s = re.sub(r"\n+", ". ", s)
    s = re.sub(r"\.\s*\.", ".", s)
    s = re.sub(r"\s+", " ", s).strip()
    if len(s) > 1050:
        cut = s[:1020]
        s = (cut.rsplit(".", 1)[0] + ".") if "." in cut else cut
    return s


def synthesize_jarvis_speech(text: str, voice: Optional[str] = None) -> Tuple[bytes, str]:
    """Converts Jarvis reply text into warm, natural human speech WAV via flagship Gemini 3.8 Flash TTS."""
    api_key = get_effective_gemini_api_key()
    if not api_key:
        raise ValueError("Gemini API key is not configured.")

    spoken = _normalize_for_human_speech(text)
    if not spoken:
        raise ValueError("No text to speak.")

    chosen_voice = _resolve_jarvis_voice(voice)
    from google import genai  # type: ignore

    client = genai.Client(api_key=api_key, http_options={"api_version": "v1beta"})
    last_err: Optional[Exception] = None
    # Use cost-efficient 3.8 Flash-Lite TTS first ($6/M, ~14 paise per 10s, identical studio voices!) with 3.8 Flash TTS fallback
    for tts_model in ("gemini-3.8-flash-lite-tts", "gemini-3.8-flash-tts"):
        try:
            interaction = client.interactions.create(
                model=tts_model,
                input=[
                    {
                        "type": "user_input",
                        "content": [
                            {
                                "type": "text",
                                "text": spoken,
                                "annotations": [
                                    {
                                        "type": "speech_metadata",
                                        "style": (
                                            "warm, relaxed, natural human executive chief-of-staff having a friendly "
                                            "one-on-one conversation with the CEO — smooth pacing, natural inflections "
                                            "and gentle pauses, never robotic or stiff"
                                        ),
                                    }
                                ],
                            }
                        ],
                    }
                ],
                response_format={"type": "audio"},
                generation_config={
                    "speech_config": [
                        {"voice": chosen_voice},
                    ]
                },
                store=False,
            )
            out_audio = getattr(interaction, "output_audio", None)
            if out_audio and getattr(out_audio, "data", None):
                wav_bytes = base64.b64decode(out_audio.data)
                mime = getattr(out_audio, "mime_type", None) or "audio/wav"
                return wav_bytes, mime
        except Exception as exc:
            last_err = exc
            continue
    raise RuntimeError(f"Gemini TTS did not return audio data ({last_err}).")


def build_live_jarvis_config(db: Session, owner: User, voice: Optional[str] = None):
    """Builds the Gemini 3.8 Live (`gemini-3.8-live`) LiveConnectConfig with all 17 live Wiintrack DB tools."""
    from google.genai import types  # type: ignore

    chosen_voice = _resolve_jarvis_voice(voice)
    fn_decls = [
        types.FunctionDeclaration(
            name=t["name"],
            description=t["description"],
            behavior="NON_BLOCKING",
            parameters_json_schema=t["parameters"],
        )
        for t in JARVIS_TOOLS
    ]
    sys_text = _build_system_instruction(db, owner, live_voice=True)
    return types.LiveConnectConfig(
        response_modalities=[types.Modality.AUDIO],
        speech_config=types.SpeechConfig(
            voice_config=types.VoiceConfig(
                prebuilt_voice_config=types.PrebuiltVoiceConfig(voice_name=chosen_voice)
            )
        ),
        input_audio_transcription=types.AudioTranscriptionConfig(),
        output_audio_transcription=types.AudioTranscriptionConfig(),
        context_window_compression=types.ContextWindowCompressionConfig(
            sliding_window=types.SlidingWindow(),
        ),
        system_instruction=types.Content(parts=[types.Part(text=sys_text)]),
        tools=[types.Tool(function_declarations=fn_decls)],
    )


def execute_live_tool_call(
    owner_id: int,
    fn_name: str,
    fn_args: Dict[str, Any],
) -> Tuple[Dict[str, Any], List[Dict[str, Any]], List[Dict[str, Any]]]:
    """Thread-safe live DB tool execution used by the WebSocket Gemini 3.8 Live voice bridge."""
    from app.database import SessionLocal

    db = SessionLocal()
    try:
        owner = db.query(User).filter(User.id == owner_id).first()
        if not owner:
            return {"error": "Owner not found"}, [], []
        proposed: List[Dict[str, Any]] = []
        refs: List[Dict[str, Any]] = []
        res = _execute_tool(db, owner, fn_name, fn_args or {}, proposed, refs)
        return res, proposed, refs
    finally:
        db.close()
