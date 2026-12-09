from __future__ import annotations

import json
from typing import Dict, List, Optional
from urllib.parse import quote_plus

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session, selectinload

from app.database import get_db
from app.models import Checkpoint, CheckpointVendor, Style, User, Vendor
from app.schemas import VendorCreate, VendorUpdate
from app.services.auth import get_current_user, require_manager_or_owner

router = APIRouter(prefix="/api/vendors", tags=["vendors"])


def _maps_link(name: str, address: str, city: str, explicit_url: str = "") -> str:
    if explicit_url and explicit_url.strip():
        return explicit_url.strip()
    query = quote_plus(f"{name}, {address}, {city}".strip(", "))
    return f"https://www.google.com/maps/search/?api=1&query={query}"


def _serialize_vendor(v: Vendor, active_styles_by_vendor: Dict[int, List[dict]]):
    return {
        "id": v.id,
        "name": v.name,
        "category": v.category,
        "contact_person": v.contact_person,
        "phone": v.phone,
        "whatsapp_number": v.whatsapp_number,
        "address": v.address,
        "city": v.city,
        "google_maps_url": _maps_link(v.name, v.address, v.city, v.google_maps_url),
        "distance_km": round(float(v.distance_km or 0.0), 1),
        "avg_turnaround_days": round(float(v.avg_turnaround_days or 0.0), 1),
        "past_orders_count": v.past_orders_count,
        "past_orders": json.loads(v.past_orders_json or "[]"),
        "active_styles": active_styles_by_vendor.get(v.id, []),
        "notes": v.notes,
        "active": v.active,
    }


@router.get("")
def list_vendors(
    category: Optional[str] = None,
    q: Optional[str] = None,
    sort_by: str = "distance",
    sort_dir: str = "asc",
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    query = db.query(Vendor).filter(Vendor.active == True)
    if category and category != "All":
        query = query.filter(Vendor.category == category)
    vendors = query.all()

    # Batch-fetch active styles per vendor in 2 SQL queries (eliminates N+1!)
    vendor_style_ids: Dict[int, set[int]] = {}
    for vid, sid in db.query(Checkpoint.vendor_id, Checkpoint.style_id).filter(Checkpoint.vendor_id.is_not(None), Checkpoint.style_id.is_not(None)).all():
        vendor_style_ids.setdefault(vid, set()).add(sid)
    for vid, sid in (
        db.query(CheckpointVendor.vendor_id, Checkpoint.style_id)
        .join(Checkpoint, CheckpointVendor.checkpoint_id == Checkpoint.id)
        .filter(Checkpoint.style_id.is_not(None))
        .all()
    ):
        vendor_style_ids.setdefault(vid, set()).add(sid)

    all_sids = {sid for s in vendor_style_ids.values() for sid in s}
    styles_by_id: Dict[int, Style] = {}
    if all_sids:
        for st in db.query(Style).options(selectinload(Style.po)).filter(Style.id.in_(all_sids), Style.deleted_at.is_(None)).all():
            styles_by_id[st.id] = st

    active_styles_by_vendor: Dict[int, List[dict]] = {}
    for vid, sids in vendor_style_ids.items():
        active_styles_by_vendor[vid] = [
            {
                "style_id": st.id,
                "buyer_name": st.po.buyer_name if st.po else "",
                "style_name": st.style_name,
                "po_number": st.po.po_number if st.po else "",
            }
            for sid in sorted(sids)
            if (st := styles_by_id.get(sid)) is not None
        ]

    items = [_serialize_vendor(v, active_styles_by_vendor) for v in vendors]

    if q:
        ql = q.strip().lower()
        items = [
            x
            for x in items
            if ql in x["name"].lower()
            or ql in x["category"].lower()
            or ql in x["address"].lower()
            or ql in x["contact_person"].lower()
        ]

    rev = sort_dir.lower() == "desc"
    if sort_by == "distance":
        items.sort(key=lambda x: (x["distance_km"], x["name"].lower()), reverse=rev)
    elif sort_by == "orders":
        items.sort(key=lambda x: (x["past_orders_count"], -x["distance_km"]), reverse=not rev if sort_dir == "asc" else rev)
    elif sort_by == "turnaround":
        items.sort(key=lambda x: (x["avg_turnaround_days"], x["distance_km"]), reverse=rev)
    elif sort_by == "name":
        items.sort(key=lambda x: x["name"].lower(), reverse=rev)
    else:
        items.sort(key=lambda x: (x["distance_km"], x["name"].lower()))

    return {"vendors": items}


@router.post("")
def create_vendor(
    payload: VendorCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_manager_or_owner),
):
    v = Vendor(
        name=payload.name.strip(),
        category=payload.category.strip(),
        contact_person=payload.contact_person.strip(),
        phone=payload.phone.strip(),
        whatsapp_number=(payload.whatsapp_number or payload.phone).strip(),
        address=payload.address.strip(),
        city=payload.city.strip() or "Tiruppur, Tamil Nadu",
        google_maps_url=_maps_link(payload.name, payload.address, payload.city, payload.google_maps_url),
        distance_km=payload.distance_km,
        avg_turnaround_days=payload.avg_turnaround_days,
        notes=payload.notes.strip(),
        active=True,
    )
    db.add(v)
    db.commit()
    db.refresh(v)
    return _serialize_vendor(v, {})


@router.patch("/{vendor_id}")
def update_vendor(
    vendor_id: int,
    payload: VendorUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_manager_or_owner),
):
    v = db.query(Vendor).filter(Vendor.id == vendor_id).first()
    if not v:
        raise HTTPException(status_code=404, detail="Vendor not found")
    for k, val in payload.model_dump(exclude_unset=True).items():
        setattr(v, k, val)
    if not v.google_maps_url:
        v.google_maps_url = _maps_link(v.name, v.address, v.city)
    db.commit()
    db.refresh(v)
    return _serialize_vendor(v, {})
