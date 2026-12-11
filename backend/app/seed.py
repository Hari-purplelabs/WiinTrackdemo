r"""
Database Seeder for Wiinvel / Wintrack Exports.

Populates:
- 1 Owner + 3 Team Managers + 10 Merchandisers (with @wiintrackexports.com emails, hierarchy & historical performance)
- 11 realistic Tiruppur Outside Vendors (Knitting, Dyeing, Printing, Embroidery, Compacting, Washing, Trims & Labels, Testing Labs, Courier)
- Owner Settings initialized strictly to finalized defaults (1h Push / 2h WhatsApp / 6h Overdue WA+Email / 7h Voice Call)
- All 3 REAL POs from E:\Wintrack\sample_pos (KiK split into its 2 real article styles, Woolworth auto-repaired, LPP pending approval)
- Style thumbnails, checkpoint proof photos, vendor assignments, and immutable notification logs.
"""

from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from urllib.parse import quote_plus

from sqlalchemy.orm import Session

from app.config import SAMPLE_POS_DIR
from app.models import (
    AppSettings,
    CheckpointComment,
    CheckpointHistory,
    CheckpointPhoto,
    CheckpointVendor,
    ColorwayApproval,
    PurchaseOrder,
    Style,
    User,
    Vendor,
)
from app.services.auth import hash_password
from app.services.escalation_engine import parse_target_datetime, record_notification
from app.services.po_extractor import extract_po_document
from app.services.po_factory import compute_suggested_plan_dates, create_or_revise_po_from_extraction
from app.services.sheet_sync import export_excel_workbook
from app.services.storage import save_checkpoint_photo, save_tech_pack, save_uploaded_pdf
from app.services.tech_pack_parsers import extract_style_thumbnail_from_pdf_page, release_pdf_memory


def _generate_sample_proof_png(title: str, subtitle: str, bg_hex: tuple[int, int, int]) -> bytes:
    import fitz

    doc = fitz.open()
    page = doc.new_page(width=640, height=400)
    r, g, b = [c / 255.0 for c in bg_hex]
    page.draw_rect(fitz.Rect(0, 0, 640, 400), color=(r, g, b), fill=(r, g, b))
    page.draw_rect(fitz.Rect(24, 24, 616, 376), color=(0.98, 0.97, 0.95), width=2)
    page.draw_rect(fitz.Rect(48, 120, 260, 320), color=(0.95, 0.93, 0.91), fill=(0.98, 0.96, 0.94), width=2)
    page.insert_text((66, 218), "DC / SWATCH", fontsize=16, color=(0.76, 0.37, 0.24))
    page.insert_text((66, 245), "VERIFIED PHOTO", fontsize=12, color=(0.25, 0.22, 0.20))
    page.insert_text((48, 72), title, fontsize=22, color=(1, 1, 1))
    page.insert_text((48, 98), subtitle, fontsize=13, color=(0.9, 0.94, 0.95))
    page.insert_text((290, 162), "WIINTRACK EXPORTS · TIRUPPUR", fontsize=14, color=(1, 1, 1))
    page.insert_text((290, 196), "CHECKPOINT PROOF ARCHIVE", fontsize=12, color=(0.86, 0.94, 0.94))
    page.insert_text((290, 238), f"STAMP: {datetime.now(timezone.utc).strftime('%d %b %Y %H:%M UTC')}", fontsize=11, color=(0.96, 0.96, 0.96))
    pix = page.get_pixmap(dpi=100)
    png_bytes = pix.tobytes("png")
    doc.close()
    return png_bytes


def _make_hist(early: int, on_time: int, late: int, orders: int, styles: int) -> str:
    months = ["Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
    trend = []
    for idx, m in enumerate(months):
        trend.append(
            {
                "month": m,
                "early": max(1, (early // 6) + (idx % 2)),
                "on_time": max(2, (on_time // 6) + ((idx + 1) % 3)),
                "late": max(0, (late // 6) + (1 if idx == 4 and late > 3 else 0)),
            }
        )
    rate = round(((early + on_time) / max(early + on_time + late, 1)) * 100)
    return json.dumps(
        {
            "completed_early": early,
            "completed_on_time": on_time,
            "completed_late_past": late,
            "past_orders_count": orders,
            "past_styles_count": styles,
            "on_time_rate_pct": rate,
            "trend": trend,
        }
    )


def seed_database(db: Session) -> None:
    if db.query(User).count() > 0:
        return

    now = datetime.now(timezone.utc)

    # 1. Owner Settings
    default_integrations = {
        "email_provider": "imap",
        "imap_host": "imap.netcorecloud.com",
        "imap_port": 993,
        "smtp_host": "smtp.netcorecloud.com",
        "smtp_port": 465,
        "email_username": "po@wiintrackexports.com",
        "email_password": "",
        "email_domain_mx": "Netcore Cloud (cluster6.netcore.co.in)",
        "google_sheets_id": "",
        "google_service_account_json": "",
        "excel_auto_sync": True,
        "whatsapp_phone_number_id": "",
        "whatsapp_business_number": "+91 98422 00001",
        "voice_provider": "exotel",
        "storage_mode": "local",
        "r2_bucket": "wintrack-media",
        "gemini_model": "gemini-4-hydrogen",
    }
    db.add(
        AppSettings(
            id=1,
            company_name="Wiintrack Exports",
            company_domain="wiintrackexports.com",
            app_push_hours=1.0,
            whatsapp_reminder_hours=2.0,
            overdue_wa_email_hours=6.0,
            voice_call_hours=7.0,
            silent_risk_warning_hours=24.0,
            external_followup_hours=48.0,
            owner_instant_critical=True,
            owner_notify_on_completion=True,
            owner_digest_times="08:30,13:00,18:00",
            morning_brief_time="08:30",
            mandatory_photo_checkpoints=True,
            live_camera_only=False,
            custom_checkpoints_json="[]",
            vendor_categories_json=json.dumps(
                ["Knitting", "Dyeing", "Printing", "Embroidery", "Compacting/Finishing", "Washing", "Trims & Labels", "Testing Labs", "Courier"]
            ),
            integrations_json=json.dumps(default_integrations),
        )
    )

    # 2. Outside Vendors (Tiruppur partners across all 9 categories — with realistic distance_km from Periyapalayam-Uthukuli Rd & turnaround days)
    vendor_defs = [
        ("AquaSoft Garment Washers", "Washing", "Dinesh Kumar", "+91 98422 41601", "Uthukuli Road, Periyapalayam", 1.8, 1.5, 24, [{"buyer": "LPP SA", "po_number": "XH205", "style_name": "Soft Silicone Body", "date": "2026-08-18"}], "Enzyme & silicone soft wash for infants and kids wear."),
        ("Kongu Knit Fab Mills", "Knitting", "Palanisamy", "+91 98422 41201", "Avinashi Main Road, Rakkiyapalayam", 4.2, 3.0, 56, [{"buyer": "KiK", "po_number": "P296110", "style_name": "Waffle Knit Shorty", "date": "2026-09-19"}], "Specialized in baby waffle knit, 160gsm cotton/poly jersey, and interlock."),
        ("Classic Labels & Headercards", "Trims & Labels", "Meenakshi S", "+91 98422 41701", "PN Road, Pitchampalayam", 5.1, 2.0, 61, [{"buyer": "Woolworth", "po_number": "425910", "style_name": "Infinity Man Laminated HC", "date": "2026-10-15"}], "EU multi-language German sew-in care labels & glossy laminated headercards."),
        ("Bureau Veritas (BV) Tiruppur Lab", "Testing Labs", "Lab Desk — Tiruppur", "+91 421 247 8800", "Avinashi Road, Anupparpalayam", 6.4, 5.0, 47, [{"buyer": "Woolworth", "po_number": "425910", "style_name": "Full PP Chemical + Physical", "date": "2026-10-20"}], "Woolworth nominated lab; tests complete finished PP garment sets only."),
        ("Sri Murugan Dyeing & Bleaching", "Dyeing", "Senthilnathan", "+91 98422 41101", "Perumanallur Road, Near ETP Plant", 6.8, 2.0, 42, [{"buyer": "Woolworth", "po_number": "425910", "style_name": "Men Jersey Tee", "date": "2026-09-14"}, {"buyer": "KiK", "po_number": "P294812", "style_name": "Baby Romper Mint", "date": "2026-10-02"}], "Fast lab-dip turnarounds (48h) and Oeko-Tex certified reactive dyeing."),
        ("DHL Express — Tiruppur Hub", "Courier", "Dispatch Desk", "+91 421 220 4455", "Court Street, Tiruppur", 7.3, 1.0, 85, [{"buyer": "Woolworth", "po_number": "426602", "style_name": "Fit Sample M & L Air", "date": "2026-11-18"}], "Express air courier for Germany & Poland buyer fit/PP sample dispatch."),
        ("SGS India Testing — Tiruppur", "Testing Labs", "Textile Testing Desk", "+91 421 223 5100", "Kumaran Road, Tiruppur", 7.6, 4.5, 31, [{"buyer": "KiK", "po_number": "P296110", "style_name": "TEX_A1 Baby Physical", "date": "2026-10-08"}], "KiK nominated test institute for C4, TEX_A1 & Physical P tests."),
        ("Royal Stitch Embroidery Works", "Embroidery", "Manikandan", "+91 98422 41401", "Kangeyam Road, Nallur", 8.9, 2.5, 19, [{"buyer": "LPP SA", "po_number": "XH211", "style_name": "Chest Crest Body", "date": "2026-07-30"}], "Multi-head Tajima machines; clean soft backing for baby garments."),
        ("Tiruppur Compacting & Bio-Finish", "Compacting/Finishing", "Rajendran", "+91 98422 41501", "Dharapuram Road, KNP Colony", 9.5, 2.0, 38, [{"buyer": "Woolworth", "po_number": "424800", "style_name": "Mens Retro Boxer", "date": "2026-09-05"}], "Tubular & open-width compacting with <=3% shrinkage control."),
        ("Kaveri Eco Dyeing Unit", "Dyeing", "Balasubramanian", "+91 98422 41102", "Mangalam Road, Andipalayam", 11.2, 3.0, 29, [{"buyer": "LPP SA", "po_number": "XH190", "style_name": "Cream Cotton Onesie", "date": "2026-08-22"}], "Zero-liquid-discharge dyeing; strong on pastel & cream baby shades."),
        ("Spectrum Rotary & AOP Prints", "Printing", "Vignesh K", "+91 98422 41301", "Palladam Road, Veerapandi", 12.4, 3.5, 34, [{"buyer": "KiK", "po_number": "P297004", "style_name": "Teddy AOP Shorty", "date": "2026-10-12"}], "Water-based phthalate-free AOP rotary printing for EU babywear."),
    ]
    vendors: dict[str, Vendor] = {}
    for name, cat, contact, ph, addr, dist_km, turnaround_d, past_cnt, past_list, notes in vendor_defs:
        v = Vendor(
            name=name,
            category=cat,
            contact_person=contact,
            phone=ph,
            whatsapp_number=ph,
            address=addr,
            city="Tiruppur, Tamil Nadu",
            distance_km=dist_km,
            avg_turnaround_days=turnaround_d,
            google_maps_url=f"https://www.google.com/maps/search/?api=1&query={quote_plus(f'{name}, {addr}, Tiruppur, Tamil Nadu')}",
            past_orders_count=past_cnt,
            past_orders_json=json.dumps(past_list),
            notes=notes,
        )
        db.add(v)
        vendors[name] = v
    db.flush()

    # 3. Team: 1 Owner + 3 Managers + 10 Merchandisers (default password: wintrack2026)
    default_pw_hash = hash_password("wintrack2026")
    owner = User(
        name="Senthil Kumar (Owner)",
        email="owner@wiintrackexports.com",
        password_hash=default_pw_hash,
        phone="+91 98422 10000",
        whatsapp_number="+91 98422 10000",
        role="owner",
        platform="ios_pwa",
        push_permission_status="granted",
        last_heartbeat_at=now - timedelta(minutes=2),
    )
    db.add(owner)
    db.flush()

    managers_data = [
        ("Karthik Rajan", "karthik@wiintrackexports.com", "+91 98422 10001", "android_apk", _make_hist(22, 46, 6, 18, 34)),
        ("Priya Dharshini", "priya@wiintrackexports.com", "+91 98422 10002", "ios_pwa", _make_hist(28, 52, 3, 21, 39)),
        ("Muruganandam S", "murugan@wiintrackexports.com", "+91 98422 10003", "android_apk", _make_hist(19, 41, 4, 15, 28)),
    ]
    managers = []
    for name, mail, ph, plat, hjson in managers_data:
        m = User(
            name=name,
            email=mail,
            password_hash=default_pw_hash,
            phone=ph,
            whatsapp_number=ph,
            role="manager",
            manager_id=owner.id,
            platform=plat,
            push_permission_status="granted",
            last_heartbeat_at=now - timedelta(minutes=12),
            historical_metrics_json=hjson,
        )
        db.add(m)
        managers.append(m)
    db.flush()

    merchandisers_data = [
        ("Aravind N", "aravind@wiintrackexports.com", "+91 98422 20001", managers[0].id, "granted", False, 5, _make_hist(11, 22, 2, 7, 14)),
        ("Deepika V", "deepika@wiintrackexports.com", "+91 98422 20002", managers[0].id, "granted", False, 8, _make_hist(14, 24, 1, 8, 16)),
        ("Ravi Shankar", "ravi@wiintrackexports.com", "+91 98422 20003", managers[0].id, "denied", True, 310, _make_hist(5, 16, 7, 6, 12)),
        ("Nivetha K", "nivetha@wiintrackexports.com", "+91 98422 20004", managers[0].id, "granted", False, 15, _make_hist(9, 19, 2, 6, 11)),
        ("Suresh Babu", "suresh@wiintrackexports.com", "+91 98422 20005", managers[1].id, "granted", False, 20, _make_hist(8, 21, 3, 7, 13)),
        ("Kavitha M", "kavitha@wiintrackexports.com", "+91 98422 20006", managers[1].id, "granted", False, 11, _make_hist(15, 28, 1, 9, 18)),
        ("Prakash R", "prakash@wiintrackexports.com", "+91 98422 20007", managers[1].id, "granted", False, 40, _make_hist(7, 18, 3, 5, 10)),
        ("Divya Bharathi", "divya@wiintrackexports.com", "+91 98422 20008", managers[2].id, "granted", False, 18, _make_hist(12, 25, 2, 8, 15)),
        ("Vigneshwaran T", "vignesh@wiintrackexports.com", "+91 98422 20009", managers[2].id, "granted", False, 25, _make_hist(9, 20, 2, 6, 12)),
        ("Anitha P", "anitha@wiintrackexports.com", "+91 98422 20010", managers[2].id, "granted", False, 9, _make_hist(13, 23, 1, 7, 14)),
    ]
    merchs = []
    for name, mail, ph, mgr_id, push_st, batt_warn, mins_ago, hjson in merchandisers_data:
        u = User(
            name=name,
            email=mail,
            password_hash=default_pw_hash,
            phone=ph,
            whatsapp_number=ph,
            role="merchandiser",
            manager_id=mgr_id,
            platform="android_apk",
            push_permission_status=push_st,
            battery_saver_warning=batt_warn,
            last_heartbeat_at=now - timedelta(minutes=mins_ago),
            historical_metrics_json=hjson,
        )
        db.add(u)
        merchs.append(u)
    db.flush()

    # Leave Cover example: Suresh Babu on 2-day leave covered by Kavitha M
    merchs[4].on_leave_until = now + timedelta(days=2)
    merchs[4].cover_user_id = merchs[5].id
    db.flush()

    # 4. Ingest ALL 3 REAL POs
    # Woolworth (raw corrupted PDF -> auto-repaired!)
    ww_path = SAMPLE_POS_DIR / "Woolworth_42660200_original.pdf"
    ww_po = None
    if ww_path.exists():
        clean_pdf, extracted = extract_po_document(
            ww_path.read_bytes(),
            ww_path.name,
            "FW: WOOLWORTH Order 426602 / 00 — WOW Boxer 49,920 pcs",
            "Fit samples M & L required; Bureau Veritas testing mandatory on complete finished PP set.",
            use_gemini=False,
        )
        stored_path, _ = save_uploaded_pdf(clean_pdf, ww_path.name)
        ww_po, _ = create_or_revise_po_from_extraction(
            db,
            extracted,
            stored_path,
            status="active",
            assigned_manager_id=managers[0].id,
            assigned_merchandiser_id=merchs[2].id,  # Ravi Shankar
            clean_pdf_bytes=clean_pdf,
        )
        ww_po.verified_by_id = owner.id
        ww_po.verified_at = now - timedelta(days=2)

    # KiK P299136 -> split truthfully into its 2 real article styles from the PDF (24,000 Retail + 480 KiK24 Online = 24,480 pcs!)
    kik_path = SAMPLE_POS_DIR / "KiK_P299136.pdf"
    kik_po = None
    if kik_path.exists():
        clean_pdf, extracted = extract_po_document(
            kik_path.read_bytes(),
            kik_path.name,
            "KiK Order P299136 — BB Waffle Shorty AOP (DE / SK / PL)",
            "Attached KiK SAP PO P299136 for 24,480 pcs. PLM tech pack follows in same thread.",
            use_gemini=False,
        )
        stored_path, _ = save_uploaded_pdf(clean_pdf, kik_path.name)
        kik_styles = [
            {
                "style_code": "1243687901",
                "style_name": "Baby Waffle Shorty AOP (Retail Pack)",
                "garment_category": "Baby Romper",
                "fabric_description": "Waffle knit AOP, Mint Green (confirm exact GSM from KiK PLM sheet)",
                "colors": ["mint green"],
                "sizes": ["50", "56", "62", "68"],
                "total_pieces": 24000,
                "total_value": 23416.68,
                "shipment_date": "2027-01-22",
                "assigned_manager_id": managers[1].id,
                "assigned_merchandiser_id": merchs[5].id,  # Kavitha M
            },
            {
                "style_code": "1243687902",
                "style_name": "Baby Waffle Shorty AOP (KiK24 Online Polybag)",
                "garment_category": "Baby Romper",
                "fabric_description": "Waffle knit AOP, Mint Green — individual polybag packing for KiK24 Onlineshop",
                "colors": ["mint green"],
                "sizes": ["50", "56", "62", "68"],
                "total_pieces": 480,
                "total_value": 468.32,
                "shipment_date": "2027-01-22",
                "assigned_manager_id": managers[1].id,
                "assigned_merchandiser_id": merchs[6].id,  # Prakash R
            },
        ]
        kik_po, _ = create_or_revise_po_from_extraction(
            db,
            extracted,
            stored_path,
            status="active",
            assigned_manager_id=managers[1].id,
            assigned_merchandiser_id=merchs[5].id,
            clean_pdf_bytes=clean_pdf,
            extra_styles=kik_styles,
        )
        kik_po.verified_by_id = owner.id
        kik_po.verified_at = now - timedelta(days=3)

    # LPP SA / Sinsay XH302 -> starts in New POs (Pending Approval)
    lpp_path = SAMPLE_POS_DIR / "LPP_XH302_Sinsay.pdf"
    if lpp_path.exists():
        clean_pdf, extracted = extract_po_document(
            lpp_path.read_bytes(),
            lpp_path.name,
            "LPP Sinsay Formal Order XH302 — BODY B SI (11618949 & 11689363)",
            "5-day Sales Confirmation deadline and split ship dates Mar 12 & Mar 19.",
            use_gemini=False,
        )
        stored_path, _ = save_uploaded_pdf(clean_pdf, lpp_path.name)
        create_or_revise_po_from_extraction(
            db,
            extracted,
            stored_path,
            status="pending_verification",
            assigned_manager_id=managers[2].id,
            assigned_merchandiser_id=merchs[7].id,  # Divya Bharathi
            clean_pdf_bytes=clean_pdf,
        )

    db.flush()

    # 5. Enrich Woolworth Style with realistic checkpoints, Tiruppur vendors, proof photos & alerts
    if ww_po and ww_po.styles:
        ww_style = ww_po.styles[0]
        ww_style.pinned = True
        cps = {c.stage_key: c for c in ww_style.checkpoints}

        # Assign Tiruppur vendors across steps
        vendor_assign = {
            "yarn_buy": "Kongu Knit Fab Mills",
            "knitting_complete": "Kongu Knit Fab Mills",
            "dyeing_complete": "Sri Murugan Dyeing & Bleaching",
            "fabric_inhouse": "Tiruppur Compacting & Bio-Finish",
            "fit_sample": "DHL Express — Tiruppur Hub",
            "lab_dip": "Sri Murugan Dyeing & Bleaching",
            "strike_off": "Spectrum Rotary & AOP Prints",
            "trims_labels": "Classic Labels & Headercards",
            "pp_sample": "DHL Express — Tiruppur Hub",
            "ship_sample": "DHL Express — Tiruppur Hub",
            "testing_sample": "Bureau Veritas (BV) Tiruppur Lab",
            "nominated_lab_docs": "Bureau Veritas (BV) Tiruppur Lab",
        }
        for skey, vname in vendor_assign.items():
            if skey in cps and vname in vendors:
                cps[skey].vendor_id = vendors[vname].id

        # Completed steps cleanly -> Main Label & Trims is CURRENT & 4 days late!
        for key, label, bg, awb, ptype, remark, days_early in [
            ("fit_sample", "FIT SAMPLE M & L", (52, 46, 42), "DHL-774829102", "courier_slip", "Size M & L stitched fit garment approved by Woolworth Germany R1.", 3),
            ("lab_dip", "LAB DIP — 3 SHADES", (193, 95, 60), "DHL-774833190", "fabric_photo", "Light grey melange, anthra melange & black shade cards approved.", 1),
            ("strike_off", "WAISTBAND STRIKE OFF", (52, 46, 42), "SW-4266", "fabric_photo", "Jacquard contrast elastic waistband print strike-off approved.", 1),
            ("yarn_buy", "YARN MILL DC", (193, 95, 60), "DC-8821", "dc_photo", "60/40 cotton-poly 160gsm bulk yarn received at knitting mill.", 2),
            ("knitting_complete", "GREIGE KNITTING DC", (193, 95, 60), "DC-8840", "dc_photo", "160gsm bulk greige fabric knitted and checked.", 1),
            ("dyeing_complete", "BULK DYEING LOT", (193, 95, 60), "DC-8892", "fabric_photo", "Bulk dyed to approved Lab Dip shades + 3.5cm Jacquard waistband.", 1),
            ("fabric_inhouse", "FABRIC IN-HOUSE", (52, 46, 42), "GRN-4266", "dc_photo", "Bulk fabric delivered to factory store (GRN #4266).", 1),
        ]:
            cp = cps.get(key)
            if cp:
                cp.status = "approved"
                due_dt = parse_target_datetime(cp.target_date)
                done_ts = (due_dt - timedelta(days=days_early)) if due_dt else (now - timedelta(days=6 + days_early))
                cp.started_at = done_ts - timedelta(days=7)
                if cp.is_sample_stage:
                    cp.sent_at = done_ts - timedelta(days=5)
                cp.completed_at = done_ts
                cp.completed_by_id = merchs[2].id
                cp.courier_awb = awb
                cp.remarks = remark
                if cp.requires_photo:
                    png = _generate_sample_proof_png(label, f"Woolworth 426602/00 · {awb}", bg)
                    fp, url = save_checkpoint_photo(png, f"ww_{key}_proof.png", "image/png")
                    db.add(
                        CheckpointPhoto(
                            checkpoint_id=cp.id,
                            po_id=ww_po.id,
                            file_path=fp,
                            public_url=url,
                            original_filename=f"ww_{key}_proof.png",
                            mime_type="image/png",
                            file_size_bytes=len(png),
                            capture_source="live_camera",
                            photo_type=ptype,
                            caption=remark,
                            courier_awb=awb,
                            revision_round=1,
                            uploaded_by_id=merchs[2].id,
                            uploaded_at=cp.completed_at,
                        )
                    )
                db.add(
                    CheckpointHistory(
                        checkpoint_id=cp.id,
                        po_id=ww_po.id,
                        actor_id=merchs[2].id,
                        action_type="approved",
                        old_status="submitted",
                        new_status="approved",
                        note=remark,
                        created_at=cp.completed_at,
                    )
                )

        # Mark Woolworth Lab Dip colorways approved cleanly
        if "lab_dip" in cps:
            for cw in db.query(ColorwayApproval).filter(ColorwayApproval.checkpoint_id == cps["lab_dip"].id).all():
                cw.status = "approved"
                cw.notes = "Approved on Round 1 by Woolworth Germany"

        # Main Label & Trims is the CURRENT active step (4 days overdue — Nov 30 deadline!)
        trims = cps.get("trims_labels")
        if trims:
            trims.status = "in_progress"
            trims.started_at = now - timedelta(days=5)
            trims.remarks = "Waiting on glossy lamination batch of 55x125mm Infinity Man headercards from Classic Labels."
            record_notification(
                db,
                recipient=merchs[2],
                channel="app_push",
                escalation_level=1,
                event_type="stage_lagging",
                title="Overdue by 1 hour · WOOLWORTH GmbH · Main Label & Trims",
                message_body="WOW Boxer — Men Retro 1pc Pack (PO 426602 / 00): 'Main Label & Trims' missed its 30 Nov target by 1 hour. Please upload DC/process proof photo to finish, or log a delay reason.",
                po_id=ww_po.id,
                style_id=ww_style.id,
                checkpoint_id=trims.id,
                delivery_status="failed",
            )
            wa_log = record_notification(
                db,
                recipient=merchs[2],
                channel="whatsapp",
                escalation_level=2,
                event_type="stage_lagging",
                title="WhatsApp Reminder · Main Label & Trims (2 hours overdue)",
                message_body="Hi Ravi, 'Main Label & Trims' for WOOLWORTH GmbH — WOW Boxer (PO 426602 / 00) is now 2 hours past its 30 Nov target. Please upload proof or submit your delay reason and revised date in Wiintrack.",
                po_id=ww_po.id,
                style_id=ww_style.id,
                checkpoint_id=trims.id,
                delivery_status="read",
            )
            wa_log.read_at = now - timedelta(hours=5, minutes=40)
            record_notification(
                db,
                recipient=managers[0],
                channel="email",
                escalation_level=3,
                event_type="stage_lagging",
                title="Manager Escalation · WOOLWORTH GmbH · Main Label & Trims (4 days overdue)",
                message_body="Escalation for WOW Boxer — Men Retro 1pc Pack (PO 426602 / 00): 'Main Label & Trims' handled by Ravi Shankar is 4 days past its 30 Nov target (3% labeling debit risk). Manager review required.",
                po_id=ww_po.id,
                style_id=ww_style.id,
                checkpoint_id=trims.id,
                delivery_status="delivered",
            )
            record_notification(
                db,
                recipient=merchs[2],
                channel="voice_call",
                escalation_level=4,
                event_type="stage_lagging",
                title="Automated Call · WOOLWORTH GmbH · Main Label & Trims (4 days overdue)",
                message_body="Automated voice call to +91 98422 20003: Urgent update required for WOOLWORTH GmbH — WOW Boxer (PO 426602 / 00). 'Main Label & Trims' is 4 days overdue. Pressed 1 to confirm.",
                po_id=ww_po.id,
                style_id=ww_style.id,
                checkpoint_id=trims.id,
                delivery_status="answered",
                call_duration_seconds=34,
                keypad_confirmed=True,
            )
            record_notification(
                db,
                recipient=owner,
                channel="whatsapp",
                escalation_level=4,
                event_type="stage_lagging",
                title="Urgent Escalation · Ravi Shankar Called · WOOLWORTH GmbH (4 days overdue)",
                message_body="Automated call placed to Ravi Shankar (phone push alerts are turned off) for 'Main Label & Trims' on WOOLWORTH GmbH — WOW Boxer (PO 426602 / 00), now 4 days overdue. Call answered (34s, keypad 1 confirmed).",
                po_id=ww_po.id,
                style_id=ww_style.id,
                checkpoint_id=trims.id,
                delivery_status="delivered",
            )

        # Steps 8..10 (PP Sample, Lab Testing, Production Sample) stay cleanly Upcoming / Locked until Step 7 completes!
        if "pp_sample" in cps:
            cps["pp_sample"].target_date = (now + timedelta(days=4)).strftime("%Y-%m-%d")
        if "testing_sample" in cps:
            cps["testing_sample"].target_date = (now + timedelta(days=9)).strftime("%Y-%m-%d")

    # 6. Enrich KiK's two real styles
    if kik_po and len(kik_po.styles) >= 2:
        # Enrich KiK's two real styles with real merchandising metadata (WGR 964, Babies, Q2'27)
        s1 = kik_po.styles[0]
        s1.season = "Q2'27"
        s1.department = "Babies"
        s1.wgr = "964"
        s1.pdm_number = "P299136 / 1243687901"
        s1.fob_price = 0.98
        cps1 = {c.stage_key: c for c in s1.checkpoints}
        if "yarn_buy" in cps1:
            cps1["yarn_buy"].vendor_id = vendors["Kongu Knit Fab Mills"].id
            cps1["yarn_buy"].target_date = (now - timedelta(days=1)).strftime("%Y-%m-%d")
            cps1["yarn_buy"].status = "approved"
            cps1["yarn_buy"].completed_at = now - timedelta(days=2)
            cps1["yarn_buy"].completed_by_id = merchs[5].id
            cps1["yarn_buy"].remarks = "100% combed cotton waffle yarn received at knitting mill (Lot #WN-884)."
            png = _generate_sample_proof_png("YARN MILL DC", "KiK P299136 · Lot #WN-884", (193, 95, 60))
            fp, url = save_checkpoint_photo(png, "kik_yarn_dc.png", "image/png")
            db.add(
                CheckpointPhoto(
                    checkpoint_id=cps1["yarn_buy"].id,
                    po_id=kik_po.id,
                    file_path=fp,
                    public_url=url,
                    original_filename="kik_yarn_dc.png",
                    mime_type="image/png",
                    file_size_bytes=len(png),
                    capture_source="live_camera",
                    photo_type="dc_photo",
                    caption="Kongu Knit Fab Mills DC slip — Lot #WN-884",
                    revision_round=1,
                    uploaded_by_id=merchs[5].id,
                    uploaded_at=now - timedelta(days=2),
                )
            )
            record_notification(
                db,
                recipient=owner,
                channel="app_push",
                escalation_level=0,
                event_type="stage_completed",
                title="Stage Completed · KiK Textilien · Yarn Complete",
                message_body="Kavitha M completed 'Yarn Complete' for Baby Waffle Shorty AOP (Retail Pack) (PO P299136) — 1 day early · 1 proof photo attached.",
                po_id=kik_po.id,
                style_id=s1.id,
                checkpoint_id=cps1["yarn_buy"].id,
                triggered_by_id=merchs[5].id,
                delivery_status="read",
            )
        if "fit_sample" in cps1:
            cps1["fit_sample"].vendor_id = vendors["DHL Express — Tiruppur Hub"].id
            cps1["fit_sample"].status = "waiting_external"
            cps1["fit_sample"].clock_mode = "external"
            cps1["fit_sample"].external_party = "KiK Germany Tech Team"
            cps1["fit_sample"].sent_at = now - timedelta(days=3)
            cps1["fit_sample"].external_wait_since = now - timedelta(days=3)
            cps1["fit_sample"].remarks = "Stitched base-fabric fit sample (size 62) couriered via DHL."
        if "strike_off" in cps1:
            cps1["strike_off"].vendor_id = vendors["Spectrum Rotary & AOP Prints"].id
            cps1["strike_off"].target_date = (now + timedelta(hours=14)).strftime("%Y-%m-%dT%H:%M:%SZ")
            cps1["strike_off"].status = "in_progress"
            cps1["strike_off"].remarks = "Printing Teddykopf Baby AOP strike-off fabric swatch at Spectrum Prints."
        if "lab_dip" in cps1:
            cps1["lab_dip"].vendor_id = vendors["Sri Murugan Dyeing & Bleaching"].id
            cps1["lab_dip"].target_date = (now + timedelta(days=5)).strftime("%Y-%m-%d")
        if "testing_sample" in cps1:
            cps1["testing_sample"].vendor_id = vendors["SGS India Testing — Tiruppur"].id

        # Style 2: KiK24 Online Polybag (480 pcs) — Prakash R (On track / ahead!)
        s2 = kik_po.styles[1]
        s2.season = "Q2'27"
        s2.department = "Babies"
        s2.wgr = "964"
        s2.pdm_number = "P299136 / 1243687902"
        s2.fob_price = 0.98
        cps2 = {c.stage_key: c for c in s2.checkpoints}
        for k, vname, done in [
            ("fit_sample", "DHL Express — Tiruppur Hub", True),
            ("strike_off", "Spectrum Rotary & AOP Prints", True),
            ("yarn_buy", "Kongu Knit Fab Mills", True),
            ("knitting_complete", "Kongu Knit Fab Mills", True),
            ("lab_dip", "Kaveri Eco Dyeing Unit", False),
        ]:
            if k in cps2:
                cps2[k].vendor_id = vendors[vname].id
                if done:
                    cps2[k].status = "approved"
                    cps2[k].target_date = (now + timedelta(days=1)).strftime("%Y-%m-%d")
                    if cps2[k].is_sample_stage:
                        cps2[k].sent_at = now - timedelta(days=6)
                    cps2[k].completed_at = now - timedelta(days=1)
                    cps2[k].completed_by_id = merchs[6].id
                    cps2[k].remarks = "Completed ahead of schedule."
                    if cps2[k].requires_photo:
                        png = _generate_sample_proof_png(k.replace("_", " ").upper(), "KiK24 Online Polybag", (193, 95, 60))
                        fp, url = save_checkpoint_photo(png, f"kik24_{k}.png", "image/png")
                        db.add(
                            CheckpointPhoto(
                                checkpoint_id=cps2[k].id,
                                po_id=kik_po.id,
                                file_path=fp,
                                public_url=url,
                                original_filename=f"kik24_{k}.png",
                                mime_type="image/png",
                                file_size_bytes=len(png),
                                capture_source="live_camera",
                                photo_type="dc_photo",
                                caption=f"{vname} — proof attached",
                                uploaded_by_id=merchs[6].id,
                                uploaded_at=now - timedelta(days=1),
                            )
                        )
                else:
                    cps2[k].status = "in_progress"
                    cps2[k].target_date = (now + timedelta(days=5)).strftime("%Y-%m-%d")
                    cps2[k].remarks = "Mint green shade dip running at Kaveri Eco Dyeing."

    # 7. Rich Tiruppur Export House Demo Portfolio (Primark, Target USA, Decathlon UK, H&M, Next UK, C&A + 2 extra Pending POs)
    _seed_rich_tiruppur_portfolio(db, now, owner, managers, merchs, vendors)

    # 8. Real-World Merchandising Workflow Hygiene:
    # Every active running style MUST have complete chronological planned milestone dates set BEFORE Step 1+ runs!
    # Leave C&A Style 2 (CA-LN-89 · Women Modal Rib Lounge Set) cleanly at Step 0 Done -> Setup Planned Dates gate.
    _ensure_seeded_planned_dates(db, now, planning_gate_showcase_codes={"CA-LN-89"})

    # 9. Enrich seeded styles with real studio-framed garment artwork extracted directly from buyer Tech Packs!
    _attach_real_tech_pack_thumbnails(db)

    # 10. Seed realistic multi-role collaborative comments (CEO / Manager / Merchandiser) on key steps
    if ww_po and ww_po.styles:
        ww_cps = {c.stage_key: c for c in ww_po.styles[0].checkpoints}
        if "trims_labels" in ww_cps:
            tr = ww_cps["trims_labels"]
            db.add_all(
                [
                    CheckpointComment(
                        checkpoint_id=tr.id,
                        po_id=ww_po.id,
                        author_id=merchs[2].id,
                        body="Classic Labels confirmed glossy lamination batch for 55x125mm headercards will be ready by 5 PM today. Will upload DC photo right after pickup.",
                        created_at=now - timedelta(hours=18),
                    ),
                    CheckpointComment(
                        checkpoint_id=tr.id,
                        po_id=ww_po.id,
                        author_id=managers[0].id,
                        body="Please double-check the EAN barcode scan contrast on the glossy finish before approving the full lot — Woolworth charges a 3% labeling debit for scan failures.",
                        created_at=now - timedelta(hours=9),
                    ),
                    CheckpointComment(
                        checkpoint_id=tr.id,
                        po_id=ww_po.id,
                        author_id=owner.id,
                        body="Keep me posted once the DC photo is uploaded so PP Sample can kick off first thing tomorrow morning.",
                        created_at=now - timedelta(hours=3),
                    ),
                ]
            )
    if kik_po and kik_po.styles:
        k1_cps = {c.stage_key: c for c in kik_po.styles[0].checkpoints}
        if "strike_off" in k1_cps:
            so = k1_cps["strike_off"]
            db.add_all(
                [
                    CheckpointComment(
                        checkpoint_id=so.id,
                        po_id=kik_po.id,
                        author_id=merchs[5].id,
                        body="Spectrum Prints finished first swatch strike-off for Teddykopf AOP. Checking print handfeel after curing before DHL dispatch.",
                        created_at=now - timedelta(hours=7),
                    ),
                    CheckpointComment(
                        checkpoint_id=so.id,
                        po_id=kik_po.id,
                        author_id=managers[1].id,
                        body="Make sure we send the fabric swatch alongside the colour reference card so KiK Germany approves in Round 1.",
                        created_at=now - timedelta(hours=2),
                    ),
                ]
            )

    db.commit()
    export_excel_workbook(db)
    release_pdf_memory()


def _attach_real_tech_pack_thumbnails(db: Session) -> None:
    """
    Extracts studio-framed garment photos/CAD flats directly from real buyer Tech Packs in
    sample_pos/tech_packs/ and links them cleanly onto matching seeded styles so every style card
    displays an authentic, immediately recognizable garment flat instead of a generic placeholder.
    """
    tp_dir = SAMPLE_POS_DIR / "tech_packs"
    if not tp_dir.exists():
        return

    # Map style_code -> (pdf_filename, page_index, buyer_hint)
    style_tp_map: dict[str, tuple[str, int, str]] = {
        "1243687901": ("KiK_P299396_Minnie_PDM.pdf", 0, "KiK"),
        "1243687902": ("GoldenTouch_LittleLass_61p.pdf", 8, "Golden Touch"),
        "1248144": ("KiK_RfQ_1248749_PDM.pdf", 0, "KiK"),
        "1242964": ("GoldenTouch_LittleLass_61p.pdf", 24, "Golden Touch"),
        "1248728": ("Woolworth_43127800_Artwork.pdf", 0, "WOOLWORTH"),
        "NB-101": ("Sinsay_176OJ_TechPack.pdf", 0, "LPP SINSAY"),
        "NB-102": ("Woolworth_44392700_Artwork.pdf", 0, "WOOLWORTH"),
        "NB-103": ("GoldenTouch_LittleLass_61p.pdf", 0, "Golden Touch"),
        "KD-PJ-11": ("GoldenTouch_LittleLass_61p.pdf", 16, "Golden Touch"),
        "KD-GT-12": ("KiK_RfQ_1248749_PDM.pdf", 0, "KiK"),
        "TD-RM-13": ("GoldenTouch_LittleLass_61p.pdf", 32, "Golden Touch"),
        "TD-401": ("GoldenTouch_LittleLass_61p.pdf", 40, "Golden Touch"),
        "TD-402": ("GoldenTouch_LittleLass_61p.pdf", 48, "Golden Touch"),
    }

    # Group styles by PDF filename so each tech pack opens ONCE from disk and is freed immediately
    # (never caches all 18+ MB of raw PDFs in memory simultaneously — vital on 512 MB cloud containers!)
    import fitz

    by_file: dict[str, list[tuple[Style, int, str]]] = {}
    styles = db.query(Style).filter(Style.deleted_at.is_(None)).all()
    for st in styles:
        spec = style_tp_map.get(st.style_code)
        if not spec and st.po and "LPP" in (st.po.buyer_name or "").upper():
            spec = ("Sinsay_176OJ_TechPack.pdf", 0, "LPP SINSAY")
        if not spec and st.po and "WOOLWORTH" in (st.po.buyer_name or "").upper():
            spec = ("Woolworth_44392700_Artwork.pdf", 0, "WOOLWORTH")
        if not spec:
            continue
        fname, p_idx, hint = spec
        by_file.setdefault(fname, []).append((st, p_idx, hint))

    for fname, items in by_file.items():
        pdf_path = tp_dir / fname
        if not pdf_path.exists():
            continue

        raw_tp = pdf_path.read_bytes()
        _, saved_tp_url = save_tech_pack(raw_tp, fname, "application/pdf")
        del raw_tp

        thumb_cache: dict[int, str] = {}
        doc = None
        try:
            doc = fitz.open(str(pdf_path))
            for st, p_idx, hint in items:
                if p_idx not in thumb_cache:
                    res = extract_style_thumbnail_from_pdf_page(None, page_index=p_idx, buyer_hint=hint, doc=doc)
                    if res:
                        img_bytes, ext = res
                        _, saved_thumb_url = save_checkpoint_photo(
                            img_bytes, f"tp_garment_{st.style_code}_{p_idx}.{ext}", f"image/{ext}"
                        )
                        thumb_cache[p_idx] = saved_thumb_url
                if p_idx in thumb_cache:
                    st.thumbnail_url = thumb_cache[p_idx]
                    if not st.tech_pack_filename or (st.tech_pack_url or "").startswith("/media/tech_packs/"):
                        st.tech_pack_filename = fname
                        st.tech_pack_url = saved_tp_url
        except Exception:
            pass
        finally:
            if doc is not None:
                doc.close()
            release_pdf_memory()


def _ensure_seeded_planned_dates(
    db: Session,
    now: datetime,
    planning_gate_showcase_codes: set[str],
) -> None:
    """Fills complete chronological planned milestone dates on all running seeded styles without overwriting explicit demo dates."""
    active_styles = db.query(Style).filter(Style.status.in_(["active", "cleared_for_mass_prod"])).all()
    for st in active_styles:
        if not st.po or st.style_code in planning_gate_showcase_codes:
            continue
        enabled = [c for c in st.checkpoints if c.is_enabled and c.stage_key != "po_received"]
        ship_date = st.shipment_date or st.po.earliest_shipment_date
        # Use max(order_date, now + 2d) as anchor for unstarted future milestones so active on-track steps stay cleanly scheduled
        future_anchor = (now + timedelta(days=2)).strftime("%Y-%m-%d")
        future_suggestions = compute_suggested_plan_dates(
            order_date=future_anchor,
            shipment_date=ship_date,
            stage_keys=[c.stage_key for c in enabled],
            now=now,
        )
        for cp in enabled:
            if cp.status in ("not_applicable", "awaiting_details"):
                continue
            if cp.target_date:
                continue
            if cp.status == "approved":
                done_dt = cp.completed_at or (now - timedelta(days=2))
                cp.target_date = (done_dt + timedelta(days=1)).strftime("%Y-%m-%d")
            else:
                cp.target_date = future_suggestions.get(cp.stage_key) or (now + timedelta(days=7)).strftime("%Y-%m-%d")


def _seed_rich_tiruppur_portfolio(
    db: Session,
    now: datetime,
    owner: User,
    managers: list[User],
    merchs: list[User],
    vendors: dict[str, Vendor],
) -> None:
    """Seeds 6 additional active international buyers (13 active styles + 1 cleared) + 2 pending New POs across USD/EUR/GBP."""

    def iso_day(delta_days: int) -> str:
        return (now + timedelta(days=delta_days)).strftime("%Y-%m-%d")

    def iso_hours(delta_hours: int) -> str:
        return (now + timedelta(hours=delta_hours)).strftime("%Y-%m-%dT%H:%M:%SZ")

    def mark_done(cp, actor_id: int, vname: str | None, remark: str, days_early: int = 1):
        if not cp:
            return
        if vname and vname in vendors:
            cp.vendor_id = vendors[vname].id
        cp.status = "approved"
        cp.target_date = cp.target_date or iso_day(-3)
        due_dt = parse_target_datetime(cp.target_date) or now
        cp.completed_at = due_dt - timedelta(days=days_early)
        if cp.is_sample_stage:
            cp.sent_at = cp.completed_at - timedelta(days=6)
        cp.started_at = cp.completed_at - timedelta(days=8)
        cp.completed_by_id = actor_id
        cp.remarks = remark
        if cp.requires_photo:
            png = _generate_sample_proof_png(cp.stage_label.upper()[:22], remark[:36], (193, 95, 60))
            fp, url = save_checkpoint_photo(png, f"demo_{cp.id}_{cp.stage_key}.png", "image/png")
            db.add(
                CheckpointPhoto(
                    checkpoint_id=cp.id,
                    po_id=cp.po_id,
                    file_path=fp,
                    public_url=url,
                    original_filename=f"demo_{cp.stage_key}.png",
                    mime_type="image/png",
                    file_size_bytes=len(png),
                    capture_source="live_camera",
                    photo_type="dc_photo",
                    caption=remark,
                    uploaded_by_id=actor_id,
                    uploaded_at=cp.completed_at,
                )
            )

    # ---- BUYER 4: PRIMARK STORES LTD (EUR — 3 Baby Styles) ----
    pmk_extracted = {
        "buyer_name": "Primark Stores Ltd (Penneys)",
        "brand_name": "Primark Baby",
        "po_number": "PMK-2027-44109",
        "revision_number": "00",
        "order_date": iso_day(-16),
        "earliest_shipment_date": iso_day(62),
        "latest_shipment_date": iso_day(70),
        "currency": "EUR",
        "payment_terms": "60 days from B/L date",
        "port_of_loading": "FOB Tuticorin",
        "forwarder": "Maersk Logistics",
        "style_code": "NB-101",
        "style_name": "Newborn Organic Cotton Romper (+2 styles)",
        "season": "SS 2027",
        "fabric_description": "180 GSM 100% Organic Combed Cotton Interlock (GOTS)",
        "colors": ["Dusty Rose", "Sage", "Ecru", "Mustard", "Sky"],
        "sizes": ["0-3M", "3-6M", "6-12M", "6-18M"],
        "total_pieces": 26000,
        "total_value": 43700.0,
        "sub_pos": [
            {"sub_po_number": "PMK-44109-UK", "destination": "Felixstowe, UK", "shipment_date": iso_day(62), "incoterms": "FOB Tuticorin", "total_pieces": 16000, "net_value": 27200.0, "notes": "UK distribution hub"},
            {"sub_po_number": "PMK-44109-IE", "destination": "Dublin, Ireland", "shipment_date": iso_day(70), "incoterms": "FOB Tuticorin", "total_pieces": 10000, "net_value": 16500.0, "notes": "Penneys Ireland stores"},
        ],
        "sample_deadlines": {"po_received": iso_day(-16)},
        "triggered_optional_checkpoints": [{"key": "trims_labels", "label": "Care Labels & Trims", "reason": "Nickel-free baby snap buttons & GOTS hangtags"}],
        "testing_requirements": "Pull test on baby snaps (90N for 10s), GOTS organic certification & EN 14682 cord safety.",
        "penalty_warnings": [{"severity": "high", "title": "Baby Snap Pull-Test Failure = Shipment Hold", "clause": "Every color batch must pass 90N snap pull test at nominated lab."}],
        "all_math_passed": True,
        "extraction_engine": "universal_parser_v2",
        "source_filename": "Primark_PMK-2027-44109.pdf",
    }
    pmk_po, _ = create_or_revise_po_from_extraction(
        db,
        pmk_extracted,
        "demo://Primark_PMK-2027-44109.pdf",
        status="active",
        assigned_manager_id=managers[0].id,
        assigned_merchandiser_id=merchs[0].id,
        extra_styles=[
            {"style_code": "NB-101", "style_name": "Newborn Organic Cotton Romper", "garment_category": "Baby Romper", "fabric_description": "180 GSM 100% GOTS Organic Interlock", "colors": ["Dusty Rose", "Sage", "Ecru"], "sizes": ["0-3M", "3-6M", "6-12M"], "total_pieces": 12000, "total_value": 28800.0, "shipment_date": iso_day(62), "assigned_manager_id": managers[0].id, "assigned_merchandiser_id": merchs[0].id},  # Aravind N
            {"style_code": "NB-102", "style_name": "Baby Interlock Bib 3-Pack", "garment_category": "Baby", "fabric_description": "200 GSM Cotton Interlock + Soft Terry Backing", "colors": ["Sage", "Cream"], "sizes": ["One Size"], "total_pieces": 8000, "total_value": 9200.0, "shipment_date": iso_day(62), "assigned_manager_id": managers[0].id, "assigned_merchandiser_id": merchs[1].id},  # Deepika V
            {"style_code": "NB-103", "style_name": "Infant Knitted Beanie", "garment_category": "Baby", "fabric_description": "1x1 Organic Cotton Rib Knit", "colors": ["Dusty Rose", "Mustard", "Sky"], "sizes": ["0-6M", "6-18M"], "total_pieces": 6000, "total_value": 5700.0, "shipment_date": iso_day(70), "assigned_manager_id": managers[0].id, "assigned_merchandiser_id": merchs[0].id},  # Aravind N
        ],
    )
    pmk_po.verified_by_id = owner.id
    pmk_po.verified_at = now - timedelta(days=15)
    # Style 1 (Aravind N): All Phase 2 (Initial Sampling + Bulk Fabric) done -> Active at PP Sample due in 3 days!
    c1 = {c.stage_key: c for c in pmk_po.styles[0].checkpoints}
    for k, vn, rm in [
        ("fit_sample", "DHL Express — Tiruppur Hub", "Stitched base-fabric romper fit approved R1."),
        ("strike_off", "Spectrum Rotary & AOP Prints", "Soft water-based chest print swatch approved."),
        ("lab_dip", "Kaveri Eco Dyeing Unit", "Dusty Rose, Sage & Ecru pastel dips approved R1."),
        ("trims_labels", "Classic Labels & Headercards", "YKK nickel-free baby snaps & GOTS tags approved."),
        ("yarn_buy", "Kongu Knit Fab Mills", "Organic GOTS yarn lot #OR-211 received."),
        ("knitting_complete", "Kongu Knit Fab Mills", "180gsm organic interlock knitted."),
        ("dyeing_complete", "Kaveri Eco Dyeing Unit", "Bulk dyed to approved pastel lab dips."),
        ("fabric_inhouse", "Tiruppur Compacting & Bio-Finish", "Bulk fabric delivered in-house (shrinkage 2.4%)."),
    ]:
        mark_done(c1.get(k), merchs[0].id, vn, rm, days_early=2)
    if "pp_sample" in c1:
        c1["pp_sample"].vendor_id = vendors["DHL Express — Tiruppur Hub"].id
        c1["pp_sample"].target_date = iso_day(3)
        c1["pp_sample"].status = "in_progress"
        c1["pp_sample"].remarks = "PP garment in actual bulk fabric ready; packing for DHL Dublin dispatch."
    if "ship_sample" in c1:
        c1["ship_sample"].vendor_id = vendors["DHL Express — Tiruppur Hub"].id
        c1["ship_sample"].target_date = iso_day(11)
    if "testing_sample" in c1:
        c1["testing_sample"].vendor_id = vendors["SGS India Testing — Tiruppur"].id
        c1["testing_sample"].target_date = iso_day(11)

    # Style 2 (Deepika V): Due in 18 hours (Attention!) on Lab Dip + Trims
    c2 = {c.stage_key: c for c in pmk_po.styles[1].checkpoints}
    mark_done(c2.get("fit_sample"), merchs[1].id, "DHL Express — Tiruppur Hub", "Bib stitched fit approved.", days_early=1)
    mark_done(c2.get("yarn_buy"), merchs[1].id, "Kongu Knit Fab Mills", "Interlock + terry yarn received.", days_early=1)
    if "lab_dip" in c2:
        c2["lab_dip"].vendor_id = vendors["Kaveri Eco Dyeing Unit"].id
        c2["lab_dip"].target_date = iso_hours(18)
        c2["lab_dip"].status = "not_started"
        c2["lab_dip"].remarks = "Awaiting pastel cream shade card from Kaveri lab."
    if "trims_labels" in c2:
        c2["trims_labels"].vendor_id = vendors["Classic Labels & Headercards"].id
        c2["trims_labels"].target_date = iso_day(2)

    # Style 3 (Aravind N): Smoothly on track at Lab Dip & Knitting
    c3 = {c.stage_key: c for c in pmk_po.styles[2].checkpoints}
    mark_done(c3.get("fit_sample"), merchs[0].id, "DHL Express — Tiruppur Hub", "Beanie fit check passed.", days_early=2)
    mark_done(c3.get("yarn_buy"), merchs[0].id, "Kongu Knit Fab Mills", "Rib yarn received.", days_early=2)
    mark_done(c3.get("knitting_complete"), merchs[0].id, "Kongu Knit Fab Mills", "1x1 organic rib knitted.", days_early=1)
    if "lab_dip" in c3:
        c3["lab_dip"].vendor_id = vendors["Sri Murugan Dyeing & Bleaching"].id
        c3["lab_dip"].target_date = iso_day(4)
        c3["lab_dip"].status = "in_progress"

    # ---- BUYER 5: TARGET CORPORATION USA (USD — 2 Adult Heavy Fleece Styles, 3 US Ports, Multi-Vendor) ----
    tgt_extracted = {
        "buyer_name": "Target Corporation USA",
        "brand_name": "Goodfellow & Co / Wild Fable",
        "po_number": "TGT-8841200",
        "revision_number": "00",
        "order_date": iso_day(-12),
        "earliest_shipment_date": iso_day(88),
        "latest_shipment_date": iso_day(102),
        "currency": "USD",
        "payment_terms": "LC 45 days at sight",
        "port_of_loading": "FOB Chennai",
        "forwarder": "DHL Global Forwarding",
        "style_code": "M-HD-320",
        "style_name": "Men Heavyweight 320gsm Brushed Fleece Hoodie (+1 style)",
        "season": "FW 2027",
        "fabric_description": "320 GSM 80% Cotton / 20% Recycled Poly Brushed Fleece",
        "colors": ["Charcoal Heather", "Forest Pine", "Oatmeal", "Burgundy"],
        "sizes": ["S", "M", "L", "XL", "2XL", "3XL"],
        "total_pieces": 30000,
        "total_value": 196000.0,
        "sub_pos": [
            {"sub_po_number": "TGT-8841200-LA", "destination": "Los Angeles, USA", "shipment_date": iso_day(88), "incoterms": "FOB Chennai", "total_pieces": 12000, "net_value": 78400.0, "notes": "West Coast DC"},
            {"sub_po_number": "TGT-8841200-SAV", "destination": "Savannah, USA", "shipment_date": iso_day(95), "incoterms": "FOB Chennai", "total_pieces": 10000, "net_value": 65600.0, "notes": "Southeast DC"},
            {"sub_po_number": "TGT-8841200-NY", "destination": "New York, USA", "shipment_date": iso_day(102), "incoterms": "FOB Chennai", "total_pieces": 8000, "net_value": 52000.0, "notes": "Northeast DC"},
        ],
        "sample_deadlines": {"po_received": iso_day(-12)},
        "triggered_optional_checkpoints": [
            {"key": "embroidery_approval", "label": "Embroidery Strike-Off", "reason": "Chest 3D raised puff embroidery"},
            {"key": "washing_approval", "label": "Garment Washing Approval", "reason": "Enzyme + Silicon soft wash required"},
            {"key": "trims_labels", "label": "Care Labels & Trims", "reason": "YKK Antique Brass #5 Metal Zipper + metal eyelet drawcord"},
        ],
        "testing_requirements": "ASTM colorfastness, pilling grade >=4.0, CPSIA lead-free metal trims.",
        "penalty_warnings": [{"severity": "high", "title": "On-Time In-Full (OTIF) 5% Chargeback", "clause": "Target charges 5% OTIF deduction for late or short deliveries at US ports."}],
        "all_math_passed": True,
        "extraction_engine": "universal_parser_v2",
        "source_filename": "Target_USA_TGT-8841200.pdf",
    }
    tgt_po, _ = create_or_revise_po_from_extraction(
        db,
        tgt_extracted,
        "demo://Target_USA_TGT-8841200.pdf",
        status="active",
        assigned_manager_id=managers[0].id,
        assigned_merchandiser_id=merchs[3].id,
        extra_styles=[
            {"style_code": "M-HD-320", "style_name": "Men Heavyweight 320gsm Brushed Fleece Hoodie", "garment_category": "Adult Hoodie", "fabric_description": "320 GSM 80/20 Brushed Fleece + YKK Brass Zipper + Silicon Wash", "colors": ["Charcoal Heather", "Forest Pine", "Oatmeal", "Burgundy"], "sizes": ["S", "M", "L", "XL", "2XL", "3XL"], "total_pieces": 16000, "total_value": 112000.0, "shipment_date": iso_day(88), "assigned_manager_id": managers[0].id, "assigned_merchandiser_id": merchs[3].id},  # Nivetha K
            {"style_code": "W-JG-280", "style_name": "Women Relaxed French Terry Joggers", "garment_category": "Adult Pant", "fabric_description": "280 GSM 100% Cotton Loopback French Terry", "colors": ["Oatmeal", "Charcoal Heather", "Forest Pine"], "sizes": ["XS", "S", "M", "L", "XL"], "total_pieces": 14000, "total_value": 84000.0, "shipment_date": iso_day(95), "assigned_manager_id": managers[1].id, "assigned_merchandiser_id": merchs[4].id},  # Suresh Babu (ON LEAVE -> covered by Kavitha M!)
        ],
    )
    tgt_po.verified_by_id = owner.id
    tgt_po.verified_at = now - timedelta(days=11)
    tc1 = {c.stage_key: c for c in tgt_po.styles[0].checkpoints}
    mark_done(tc1.get("fit_sample"), merchs[3].id, "DHL Express — Tiruppur Hub", "Heavyweight hoodie stitched fit sample approved by Target.", days_early=2)
    mark_done(tc1.get("yarn_buy"), merchs[3].id, "Kongu Knit Fab Mills", "320gsm 3-thread fleece yarn received.", days_early=2)
    mark_done(tc1.get("knitting_complete"), merchs[3].id, "Kongu Knit Fab Mills", "320gsm brushed fleece knitted.", days_early=1)
    if "strike_off" in tc1:
        tc1["strike_off"].vendor_id = vendors["Spectrum Rotary & AOP Prints"].id
        tc1["strike_off"].target_date = iso_day(2)
        tc1["strike_off"].status = "in_progress"
        tc1["strike_off"].remarks = "Running sleeve puff print fabric swatch + chest 3D embroidery simultaneously."
        db.add(CheckpointVendor(checkpoint_id=tc1["strike_off"].id, vendor_id=vendors["Spectrum Rotary & AOP Prints"].id, process_label="Sleeve Screen Print", dc_number="DC-5410"))
        db.add(CheckpointVendor(checkpoint_id=tc1["strike_off"].id, vendor_id=vendors["Royal Stitch Embroidery Works"].id, process_label="Chest 3D Embroidery", dc_number="DC-5411"))
    if "washing_approval" in tc1:
        tc1["washing_approval"].vendor_id = vendors["AquaSoft Garment Washers"].id
        tc1["washing_approval"].target_date = iso_day(5)
    if "lab_dip" in tc1:
        tc1["lab_dip"].vendor_id = vendors["Sri Murugan Dyeing & Bleaching"].id
        tc1["lab_dip"].target_date = iso_day(1)
        tc1["lab_dip"].status = "in_progress"

    tc2 = {c.stage_key: c for c in tgt_po.styles[1].checkpoints}
    mark_done(tc2.get("yarn_buy"), merchs[5].id, "Kongu Knit Fab Mills", "French terry knitted (covered by Kavitha M while Suresh on leave).", days_early=1)
    if "lab_dip" in tc2:
        tc2["lab_dip"].vendor_id = vendors["Sri Murugan Dyeing & Bleaching"].id
        tc2["lab_dip"].target_date = iso_day(4)
        tc2["lab_dip"].status = "in_progress"

    # ---- BUYER 6: DECATHLON UK LTD (GBP — 2 Activewear Styles, 4-Color Partial Rejection Showcase!) ----
    dec_extracted = {
        "buyer_name": "Decathlon UK Ltd",
        "brand_name": "Domyos / Kalenji",
        "po_number": "DEC-2027-77412",
        "revision_number": "00",
        "order_date": iso_day(-18),
        "earliest_shipment_date": iso_day(55),
        "latest_shipment_date": iso_day(60),
        "currency": "GBP",
        "payment_terms": "60 days open account",
        "port_of_loading": "FOB Tuticorin",
        "forwarder": "Bolloré Logistics",
        "style_code": "W-LEG-240",
        "style_name": "Women High-Waist Activewear Leggings (+1 style)",
        "season": "SS 2027",
        "fabric_description": "240 GSM 78% Nylon / 22% Elastane Squat-Proof Interlock",
        "colors": ["Jet Black", "Olive Night", "Terracotta", "Midnight Navy"],
        "sizes": ["XS", "S", "M", "L", "XL"],
        "total_pieces": 30000,
        "total_value": 111600.0,
        "sub_pos": [
            {"sub_po_number": "DEC-77412-UK", "destination": "Northampton, UK", "shipment_date": iso_day(55), "incoterms": "FOB Tuticorin", "total_pieces": 30000, "net_value": 111600.0, "notes": "Decathlon UK central warehouse"}
        ],
        "sample_deadlines": {"po_received": iso_day(-18)},
        "triggered_optional_checkpoints": [{"key": "fit_sample", "label": "Fit Sample", "reason": "4-way stretch squat-proof fit check"}],
        "testing_requirements": "Decathlon Toxicologie + 4-way stretch recovery + sweat colorfastness Grade 4.5.",
        "penalty_warnings": [{"severity": "medium", "title": "Shade Delta-E <= 0.8 Tolerance", "clause": "Spectrophotometer Delta-E must stay under 0.8 across all 4 colorways."}],
        "all_math_passed": True,
        "extraction_engine": "universal_parser_v2",
        "source_filename": "Decathlon_UK_DEC-2027-77412.pdf",
    }
    dec_po, _ = create_or_revise_po_from_extraction(
        db,
        dec_extracted,
        "demo://Decathlon_UK_DEC-2027-77412.pdf",
        status="active",
        assigned_manager_id=managers[2].id,
        assigned_merchandiser_id=merchs[7].id,
        extra_styles=[
            {"style_code": "W-LEG-240", "style_name": "Women High-Waist Activewear Leggings", "garment_category": "Adult Leggings", "fabric_description": "240 GSM 78% Nylon / 22% Elastane", "colors": ["Jet Black", "Olive Night", "Terracotta", "Midnight Navy"], "sizes": ["XS", "S", "M", "L", "XL"], "total_pieces": 12000, "total_value": 57600.0, "shipment_date": iso_day(55), "assigned_manager_id": managers[2].id, "assigned_merchandiser_id": merchs[7].id},  # Divya Bharathi
            {"style_code": "M-RUN-150", "style_name": "Men Dry-Fit Breathable Running Tee", "garment_category": "Adult Tee", "fabric_description": "150 GSM 100% Recycled Poly Micro-Mesh", "colors": ["Cobalt", "Slate Grey", "Black"], "sizes": ["S", "M", "L", "XL", "2XL"], "total_pieces": 18000, "total_value": 54000.0, "shipment_date": iso_day(60), "assigned_manager_id": managers[2].id, "assigned_merchandiser_id": merchs[8].id},  # Vigneshwaran T
        ],
    )
    dec_po.verified_by_id = owner.id
    dec_po.verified_at = now - timedelta(days=17)
    dc1 = {c.stage_key: c for c in dec_po.styles[0].checkpoints}
    mark_done(dc1.get("fit_sample"), merchs[7].id, "DHL Express — Tiruppur Hub", "4-way stretch squat-proof fit garment approved.", days_early=2)
    mark_done(dc1.get("strike_off"), merchs[7].id, "Spectrum Rotary & AOP Prints", "Reflective heat-transfer print swatch approved.", days_early=1)
    mark_done(dc1.get("yarn_buy"), merchs[7].id, "Kongu Knit Fab Mills", "Nylon-elastane yarn received.", days_early=2)
    mark_done(dc1.get("knitting_complete"), merchs[7].id, "Kongu Knit Fab Mills", "240gsm squat-proof interlock knitted.", days_early=1)
    if "lab_dip" in dc1:
        dc1["lab_dip"].vendor_id = vendors["Sri Murugan Dyeing & Bleaching"].id
        dc1["lab_dip"].status = "rejected"
        dc1["lab_dip"].sent_at = now - timedelta(days=5)
        dc1["lab_dip"].revision_round = 2
        dc1["lab_dip"].target_date = iso_day(1)
        dc1["lab_dip"].remarks = "3 shades approved; ONLY Terracotta rejected for Delta-E 1.3 -> re-dipping Round 2."
        for cw in db.query(ColorwayApproval).filter(ColorwayApproval.checkpoint_id == dc1["lab_dip"].id).all():
            if "Terracotta" in cw.color_name:
                cw.status = "rejected"
                cw.round_number = 2
                cw.notes = "Slightly too bright under D65 — deepen tone by 8%."
            else:
                cw.status = "approved"
                cw.notes = "Approved Round 1 (Delta-E < 0.6)"

    dc2 = {c.stage_key: c for c in dec_po.styles[1].checkpoints}
    for k, vn, rm in [
        ("fit_sample", "DHL Express — Tiruppur Hub", "Running tee stitched fit approved."),
        ("strike_off", "Spectrum Rotary & AOP Prints", "Reflective heat-transfer swatch approved."),
        ("lab_dip", "Sri Murugan Dyeing & Bleaching", "Cobalt, Slate & Black dips approved."),
        ("trims_labels", "Classic Labels & Headercards", "Heat-seal neck & care labels approved."),
        ("yarn_buy", "Kongu Knit Fab Mills", "Recycled poly micro-mesh yarn received."),
        ("knitting_complete", "Kongu Knit Fab Mills", "150gsm micro-mesh knitted."),
        ("dyeing_complete", "Sri Murugan Dyeing & Bleaching", "Bulk micro-mesh dyed."),
        ("fabric_inhouse", "Tiruppur Compacting & Bio-Finish", "Bulk fabric delivered in-house; wicking verified."),
        ("pp_sample", "DHL Express — Tiruppur Hub", "PP garments approved by Decathlon France."),
        ("ship_sample", "DHL Express — Tiruppur Hub", "Shipment reference samples approved."),
    ]:
        mark_done(dc2.get(k), merchs[8].id, vn, rm, days_early=2)
    if "testing_sample" in dc2:
        dc2["testing_sample"].vendor_id = vendors["SGS India Testing — Tiruppur"].id
        dc2["testing_sample"].clock_mode = "external"
        dc2["testing_sample"].external_party = "SGS India Testing — Tiruppur"
        dc2["testing_sample"].status = "waiting_external"
        dc2["testing_sample"].sent_at = now - timedelta(hours=30)
        dc2["testing_sample"].external_wait_since = now - timedelta(hours=30)
        dc2["testing_sample"].target_date = iso_day(4)
        dc2["testing_sample"].remarks = "Test Sample SENT to SGS lab — Merchandising handoff ready for Mass Production!"

    # ---- BUYER 7: H&M HENNES & MAURITZ (EUR — 3 Kids Styles: 1 Waiting External, 1 Late, 1 Cleared for Bulk!) ----
    hm_extracted = {
        "buyer_name": "H&M Hennes & Mauritz",
        "brand_name": "H&M Kids",
        "po_number": "HM-2027-60941",
        "revision_number": "00",
        "order_date": iso_day(-24),
        "earliest_shipment_date": iso_day(48),
        "latest_shipment_date": iso_day(58),
        "currency": "EUR",
        "payment_terms": "60 days via H&M Portal",
        "port_of_loading": "FOB Tuticorin",
        "forwarder": "Kuehne + Nagel",
        "style_code": "KD-PJ-11",
        "style_name": "Kids Organic Pyjama Set (+2 styles)",
        "season": "SS 2027",
        "fabric_description": "160 GSM 100% Organic Cotton Single Jersey",
        "colors": ["Butter Yellow", "Cloud Blue", "Mint"],
        "sizes": ["2-4Y", "4-6Y", "6-8Y", "8-10Y"],
        "total_pieces": 46500,
        "total_value": 121400.0,
        "sub_pos": [
            {"sub_po_number": "HM-60941-EU", "destination": "Hamburg, Germany", "shipment_date": iso_day(48), "incoterms": "FOB Tuticorin", "total_pieces": 46500, "net_value": 121400.0, "notes": "EU central allocation"}
        ],
        "sample_deadlines": {"po_received": iso_day(-24)},
        "triggered_optional_checkpoints": [],
        "testing_requirements": "H&M Chemical Restrictions (MRSL), kids sleepwear flammability.",
        "penalty_warnings": [{"severity": "high", "title": "Kids Sleepwear Fit & Flammability Check", "clause": "Snug-fit measurements must stay within +/-0.5cm tolerance."}],
        "all_math_passed": True,
        "extraction_engine": "universal_parser_v2",
        "source_filename": "HM_Kids_HM-2027-60941.pdf",
    }
    hm_po, _ = create_or_revise_po_from_extraction(
        db,
        hm_extracted,
        "demo://HM_Kids_HM-2027-60941.pdf",
        status="active",
        assigned_manager_id=managers[2].id,
        assigned_merchandiser_id=merchs[9].id,
        extra_styles=[
            {"style_code": "KD-PJ-11", "style_name": "Kids Organic Cotton Pyjama Set", "garment_category": "Kids Pyjama", "fabric_description": "160 GSM Organic Single Jersey", "colors": ["Butter Yellow", "Cloud Blue"], "sizes": ["2-4Y", "4-6Y", "6-8Y"], "total_pieces": 22000, "total_value": 61600.0, "shipment_date": iso_day(48), "assigned_manager_id": managers[2].id, "assigned_merchandiser_id": merchs[9].id},  # Anitha P (Waiting Buyer)
            {"style_code": "KD-GT-12", "style_name": "Boys Graphic Jersey Tee (2-Pack)", "garment_category": "Kids Tee", "fabric_description": "170 GSM Combed Cotton Jersey", "colors": ["Navy", "Heather Grey", "Brick"], "sizes": ["4-6Y", "6-8Y", "8-10Y"], "total_pieces": 15000, "total_value": 36000.0, "shipment_date": iso_day(52), "assigned_manager_id": managers[1].id, "assigned_merchandiser_id": merchs[6].id},  # Prakash R (2d late on Strike Off!)
            {"style_code": "TD-RM-13", "style_name": "Toddler Hooded Waffle Romper", "garment_category": "Baby Romper", "fabric_description": "210 GSM Organic Cotton Waffle", "colors": ["Sage", "Oatmeal"], "sizes": ["1-2Y", "2-3Y"], "total_pieces": 9500, "total_value": 23800.0, "shipment_date": iso_day(58), "assigned_manager_id": managers[0].id, "assigned_merchandiser_id": merchs[0].id},  # Aravind N (CLEARED!)
        ],
    )
    hm_po.verified_by_id = owner.id
    hm_po.verified_at = now - timedelta(days=23)
    # Style 1 (Anitha P): Waiting on H&M Stockholm buyer approval for PP Sample
    hc1 = {c.stage_key: c for c in hm_po.styles[0].checkpoints}
    for k, vn in [
        ("fit_sample", "DHL Express — Tiruppur Hub"),
        ("strike_off", "Spectrum Rotary & AOP Prints"),
        ("lab_dip", "Kaveri Eco Dyeing Unit"),
        ("trims_labels", "Classic Labels & Headercards"),
        ("yarn_buy", "Kongu Knit Fab Mills"),
        ("knitting_complete", "Kongu Knit Fab Mills"),
        ("dyeing_complete", "Kaveri Eco Dyeing Unit"),
        ("fabric_inhouse", "Tiruppur Compacting & Bio-Finish"),
    ]:
        mark_done(hc1.get(k), merchs[9].id, vn, "Approved cleanly on Round 1.", days_early=2)
    if "pp_sample" in hc1:
        hc1["pp_sample"].vendor_id = vendors["DHL Express — Tiruppur Hub"].id
        hc1["pp_sample"].status = "waiting_external"
        hc1["pp_sample"].clock_mode = "external"
        hc1["pp_sample"].external_party = "H&M Stockholm Buying Office"
        hc1["pp_sample"].sent_at = now - timedelta(hours=36)
        hc1["pp_sample"].external_wait_since = now - timedelta(hours=36)
        hc1["pp_sample"].target_date = iso_day(3)
        hc1["pp_sample"].remarks = "PP garment delivered via DHL; awaiting H&M technical designer approval."

    # Style 2 (Prakash R): 2 days late on Strike Off with delay reason logged
    hc2 = {c.stage_key: c for c in hm_po.styles[1].checkpoints}
    mark_done(hc2.get("fit_sample"), merchs[6].id, "DHL Express — Tiruppur Hub", "Graphic tee fit sample approved.", days_early=1)
    mark_done(hc2.get("yarn_buy"), merchs[6].id, "Kongu Knit Fab Mills", "Jersey yarn received.", days_early=1)
    mark_done(hc2.get("lab_dip"), merchs[6].id, "Sri Murugan Dyeing & Bleaching", "Navy, Grey & Brick approved.", days_early=1)
    if "strike_off" in hc2:
        hc2["strike_off"].vendor_id = vendors["Spectrum Rotary & AOP Prints"].id
        hc2["strike_off"].status = "in_progress"
        hc2["strike_off"].target_date = iso_day(-2)
        hc2["strike_off"].delay_reason_category = "Printing / Embroidery Backlog"
        hc2["strike_off"].delay_reason_note = "Rotary screen #3 needed re-engraving for sharp white pigment over navy."
        hc2["strike_off"].revised_eta = iso_day(1)
        hc2["strike_off"].remarks = "Re-run print fabric strike-off curing this evening at Spectrum Prints."

    # Style 3 (Aravind N): Cleared for Mass Production!
    hm_po.styles[2].status = "cleared_for_mass_prod"
    for cp in hm_po.styles[2].checkpoints:
        if cp.is_enabled and cp.stage_key != "po_received":
            mark_done(cp, merchs[0].id, None, "Merchandising complete — handed off to Mass Production.", days_early=2)

    # ---- BUYER 8: NEXT RETAIL UK (GBP — 2 Toddler Styles) ----
    nxt_extracted = {
        "buyer_name": "Next Retail UK Ltd",
        "brand_name": "Next Baby & Toddler",
        "po_number": "NXT-2027-33019",
        "revision_number": "00",
        "order_date": iso_day(-10),
        "earliest_shipment_date": iso_day(74),
        "latest_shipment_date": iso_day(74),
        "currency": "GBP",
        "payment_terms": "60 days from FCR",
        "port_of_loading": "FOB Tuticorin",
        "forwarder": "DHL Global Forwarding",
        "style_code": "TD-401",
        "style_name": "Toddler Organic Cotton Dungaree (+1 style)",
        "season": "SS 2027",
        "fabric_description": "260 GSM Cotton Twill + 180 GSM Rib Jersey",
        "colors": ["Indigo", "Mustard", "Cream", "Olive"],
        "sizes": ["1-2Y", "2-3Y", "3-4Y"],
        "total_pieces": 17500,
        "total_value": 52500.0,
        "sub_pos": [{"sub_po_number": "NXT-33019-UK", "destination": "Southampton, UK", "shipment_date": iso_day(74), "incoterms": "FOB Tuticorin", "total_pieces": 17500, "net_value": 52500.0, "notes": "Next UK Elmsall DC"}],
        "sample_deadlines": {"po_received": iso_day(-10)},
        "triggered_optional_checkpoints": [{"key": "fit_sample", "label": "Fit Sample", "reason": "Toddler strap length & crotch snap fit check"}],
        "testing_requirements": "Next TM12 washing & dimensional stability.",
        "penalty_warnings": [],
        "all_math_passed": True,
        "extraction_engine": "universal_parser_v2",
        "source_filename": "Next_UK_Toddler_NXT-2027-33019.xlsx",
    }
    nxt_po, _ = create_or_revise_po_from_extraction(
        db,
        nxt_extracted,
        "demo://Next_UK_Toddler_NXT-2027-33019.xlsx",
        status="active",
        assigned_manager_id=managers[0].id,
        assigned_merchandiser_id=merchs[1].id,
        extra_styles=[
            {"style_code": "TD-401", "style_name": "Toddler Organic Cotton Dungaree", "garment_category": "Baby", "fabric_description": "260 GSM Soft Peached Twill", "colors": ["Indigo", "Mustard"], "sizes": ["1-2Y", "2-3Y", "3-4Y"], "total_pieces": 7500, "total_value": 31500.0, "shipment_date": iso_day(74), "assigned_manager_id": managers[0].id, "assigned_merchandiser_id": merchs[1].id},  # Deepika V
            {"style_code": "TD-402", "style_name": "Toddler Ribbed Henley Tee", "garment_category": "Kids Tee", "fabric_description": "190 GSM 2x2 Cotton Rib", "colors": ["Cream", "Olive"], "sizes": ["1-2Y", "2-3Y", "3-4Y"], "total_pieces": 10000, "total_value": 21000.0, "shipment_date": iso_day(74), "assigned_manager_id": managers[2].id, "assigned_merchandiser_id": merchs[8].id},  # Vigneshwaran T
        ],
    )
    nxt_po.verified_by_id = owner.id
    nxt_po.verified_at = now - timedelta(days=9)
    nc1 = {c.stage_key: c for c in nxt_po.styles[0].checkpoints}
    mark_done(nc1.get("yarn_buy"), merchs[1].id, "Kongu Knit Fab Mills", "Peached twill base yarn sourced.", days_early=1)
    mark_done(nc1.get("knitting_complete"), merchs[1].id, "Kongu Knit Fab Mills", "Peached twill base ready.", days_early=1)
    if "fit_sample" in nc1:
        nc1["fit_sample"].vendor_id = vendors["DHL Express — Tiruppur Hub"].id
        nc1["fit_sample"].target_date = iso_day(2)
        nc1["fit_sample"].status = "in_progress"
        nc1["fit_sample"].remarks = "Finalizing 2-3Y stitched fit sample (base fabric) for Leicester office."
    nc2 = {c.stage_key: c for c in nxt_po.styles[1].checkpoints}
    mark_done(nc2.get("yarn_buy"), merchs[8].id, "Kongu Knit Fab Mills", "2x2 rib yarn received.", days_early=1)
    if "lab_dip" in nc2:
        nc2["lab_dip"].vendor_id = vendors["Kaveri Eco Dyeing Unit"].id
        nc2["lab_dip"].target_date = iso_day(5)
        nc2["lab_dip"].status = "in_progress"

    # ---- BUYER 10: Q2'27 LICENSE MERCHANDISING TRACKER SHOWCASE (Real Tiruppur License Orders — K-POP, Skybrands Paw Patrol, Fashion UK Disney Stitch) ----
    lic_extracted = {
        "buyer_name": "KiK Q2'27 License Program",
        "brand_name": "Licensed Kids & Babies",
        "po_number": "Q2-27-LIC-BATCH",
        "revision_number": "00",
        "order_date": iso_day(-14),
        "earliest_shipment_date": iso_day(55),
        "latest_shipment_date": iso_day(82),
        "currency": "USD",
        "payment_terms": "60 days from Handover",
        "port_of_loading": "FOB Tuticorin",
        "forwarder": "DHL Global Forwarding",
        "style_code": "P301041",
        "style_name": "Girls GK Oversized T-Shirt (Acid Wash / Metallic Print) (+2 license styles)",
        "season": "Q2'27",
        "fabric_description": "M1: 180 GSM 100% Cotton Single Jersey + M2: 1x1 Rib 95% Cotton 5% Elastane",
        "colors": ["19-4205 TCX (Acid Wash)", "11-0605 TCX", "White"],
        "sizes": ["74-92", "128-158/164"],
        "total_pieces": 52740,
        "total_value": 64647.0,
        "sub_pos": [
            {"sub_po_number": "P301041-1248144", "destination": "Germany (WGR 862)", "shipment_date": iso_day(55), "incoterms": "FOB Tuticorin", "total_pieces": 10620, "net_value": 14337.0, "notes": "K-POP Acid Wash Metallic"},
            {"sub_po_number": "P299404-1242964", "destination": "Germany (WGR 875)", "shipment_date": iso_day(68), "incoterms": "FOB Tuticorin", "total_pieces": 30720, "net_value": 39936.0, "notes": "Skybrands Paw Patrol Set"},
            {"sub_po_number": "P300081-1248728", "destination": "Germany (WGR 862)", "shipment_date": iso_day(82), "incoterms": "FOB Tuticorin", "total_pieces": 11400, "net_value": 10374.0, "notes": "Fashion UK Disney Stitch White"},
        ],
        "sample_deadlines": {"po_received": iso_day(-14)},
        "triggered_optional_checkpoints": [
            {"key": "washing_approval", "label": "Garment Wash Approval", "reason": "Garment acid wash & silicone wash specified on K-POP & Paw Patrol styles."},
        ],
        "testing_requirements": "KiK Q2'27 License testing (BV / SGS) — wash fastness, metallic print rub fastness & kids safety.",
        "penalty_warnings": [],
        "all_math_passed": True,
        "extraction_engine": "excel_merch_tracker_v1",
        "source_filename": "Q2_27_License_Merchandising_Tracker.xlsx",
    }
    lic_po, _ = create_or_revise_po_from_extraction(
        db,
        lic_extracted,
        "demo://Q2_27_License_Merchandising_Tracker.xlsx",
        status="active",
        assigned_manager_id=managers[1].id,
        assigned_merchandiser_id=merchs[5].id,
        extra_styles=[
            {
                "style_code": "1248144",
                "pdm_number": "P301041 / 1248144",
                "style_name": "Girls GK Oversized T-Shirt (Acid Wash & Metallic Print)",
                "garment_category": "Kids Tee",
                "season": "Q2'27",
                "department": "Kids",
                "wgr": "862",
                "licensor": "NON-LICENSE",
                "license_name": "K POP",
                "fob_price": 1.35,
                "fabric_description": "M1: Single Jersey 180gsm 100% Cotton | M2: 1x1 Rib 95% Cotton 5% Elastane (neck piping)",
                "colors": ["19-4205 TCX (Garment Acid Wash)"],
                "sizes": ["128-158/164"],
                "total_pieces": 10620,
                "total_value": 14337.0,
                "shipment_date": iso_day(55),
                "assigned_manager_id": managers[1].id,
                "assigned_merchandiser_id": merchs[5].id,  # Kavitha M
                "inputs_readiness": {
                    "po": {"status": "recd", "note": ""},
                    "pdm": {"status": "recd", "note": ""},
                    "artwork": {"status": "recd", "note": ""},
                    "main_label": {"status": "recd", "note": ""},
                    "trims_details": {"status": "recd", "note": ""},
                },
            },
            {
                "style_code": "1242964",
                "pdm_number": "P299404 / 1242964",
                "style_name": "Boy Short Sleeve Shirt + Short Pant (Paw Patrol)",
                "garment_category": "Baby Romper",
                "season": "Q2'27",
                "department": "Babies",
                "wgr": "875",
                "licensor": "Skybrands",
                "license_name": "Paw Patrol",
                "fob_price": 1.30,
                "fabric_description": "M1: Single Jersey 160gsm 100% Cotton (28s, silicone washed) | M2: Baby Terry 180gsm 100% Cotton Slub",
                "colors": ["11-0605 TCX", "18-1222 TCX"],
                "sizes": ["74-92"],
                "total_pieces": 30720,
                "total_value": 39936.0,
                "shipment_date": iso_day(68),
                "assigned_manager_id": managers[2].id,
                "assigned_merchandiser_id": merchs[7].id,  # Divya Bharathi
                "inputs_readiness": {
                    "po": {"status": "recd", "note": ""},
                    "pdm": {"status": "recd", "note": ""},
                    "artwork": {"status": "pending", "note": "WeTransfer file expired — requested to Sachin"},
                    "main_label": {"status": "pending", "note": "Awaiting licensor neck label"},
                    "trims_details": {"status": "recd", "note": ""},
                },
            },
            {
                "style_code": "1248728",
                "pdm_number": "P300081 / 1248728",
                "style_name": "Girls GK T-Shirt with Front Print (Disney Stitch)",
                "garment_category": "Kids Tee",
                "season": "Q2'27",
                "department": "Kids",
                "wgr": "862",
                "licensor": "Fashion UK",
                "license_name": "DISNEY STITCH",
                "fob_price": 0.91,
                "fabric_description": "Single Jersey 180gsm 100% Cotton (solid) with s/j round neck piping",
                "colors": ["White"],
                "sizes": ["128-158/164"],
                "total_pieces": 11400,
                "total_value": 10374.0,
                "shipment_date": iso_day(82),
                "assigned_manager_id": managers[0].id,
                "assigned_merchandiser_id": merchs[1].id,  # Deepika V
                "inputs_readiness": {
                    "po": {"status": "pending", "note": "Working on PDM — final buyer PO pending"},
                    "pdm": {"status": "recd", "note": ""},
                    "artwork": {"status": "recd", "note": ""},
                    "main_label": {"status": "recd", "note": ""},
                    "trims_details": {"status": "recd", "note": ""},
                },
            },
        ],
    )
    lic_po.verified_by_id = owner.id
    lic_po.verified_at = now - timedelta(days=13)
    # Style A (K-POP Acid Wash): Fit & Lab Dip Sent+Approved; Strike Off Sent waiting buyer; Bulk Fabric In-House!
    lc1 = {c.stage_key: c for c in lic_po.styles[0].checkpoints}
    for k, vn, rm in [
        ("fit_sample", "DHL Express — Tiruppur Hub", "Oversized fit garment approved (Sent 9d ago · Approved 2d ago)."),
        ("lab_dip", "Sri Murugan Dyeing & Bleaching", "19-4205 TCX acid-wash shade approved."),
        ("trims_labels", "Classic Labels & Headercards", "K-POP necktape & care label details approved."),
        ("washing_approval", "AquaSoft Garment Washers", "Garment acid wash handfeel & shade standard approved."),
        ("yarn_buy", "Kongu Knit Fab Mills", "180gsm 100% cotton yarn complete."),
        ("knitting_complete", "Kongu Knit Fab Mills", "Single jersey + 1x1 elastane rib knitted."),
        ("dyeing_complete", "Sri Murugan Dyeing & Bleaching", "Bulk fabric dyed to 19-4205 TCX."),
        ("fabric_inhouse", "Tiruppur Compacting & Bio-Finish", "Bulk fabric in-house at factory store."),
    ]:
        mark_done(lc1.get(k), merchs[5].id, vn, rm, days_early=1)
    if "strike_off" in lc1:
        lc1["strike_off"].vendor_id = vendors["Spectrum Rotary & AOP Prints"].id
        lc1["strike_off"].status = "waiting_external"
        lc1["strike_off"].clock_mode = "external"
        lc1["strike_off"].external_party = "KiK Germany Buying Office"
        lc1["strike_off"].sent_at = now - timedelta(days=2)
        lc1["strike_off"].external_wait_since = now - timedelta(days=2)
        lc1["strike_off"].remarks = "Metallic print fabric strike-off swatch couriered; awaiting buyer approval."
    if "pp_sample" in lc1:
        lc1["pp_sample"].target_date = iso_day(6)
    if "ship_sample" in lc1:
        lc1["ship_sample"].target_date = iso_day(18)
    if "testing_sample" in lc1:
        lc1["testing_sample"].target_date = iso_day(18)

    # Style B (Paw Patrol): Fit Sample active (starts even while Artwork is expired/pending!); Strike Off & Lab Dips = A/W DETAILS!
    lc2 = {c.stage_key: c for c in lic_po.styles[1].checkpoints}
    if "fit_sample" in lc2:
        lc2["fit_sample"].vendor_id = vendors["DHL Express — Tiruppur Hub"].id
        lc2["fit_sample"].target_date = iso_day(2)
        lc2["fit_sample"].status = "in_progress"
        lc2["fit_sample"].remarks = "Stitching base-fabric fit garment (size 86) — does not wait for artwork."
    for aw_k in ("strike_off", "lab_dip"):
        if aw_k in lc2:
            lc2[aw_k].status = "awaiting_details"
            lc2[aw_k].clock_mode = "external"
            lc2[aw_k].external_party = "Skybrands / Sachin (A/W Artwork)"
            lc2[aw_k].remarks = "A/W DETAILS — WeTransfer artwork link expired, re-requested from Sachin."

    # Style C (Disney Stitch White): Lab Dips = N/A (White!), Fit & Strike Off active!
    lc3 = {c.stage_key: c for c in lic_po.styles[2].checkpoints}
    if "lab_dip" in lc3:
        lc3["lab_dip"].status = "not_applicable"
        lc3["lab_dip"].remarks = "N/A — Solid White garment (no lab dip required)."
    if "fit_sample" in lc3:
        lc3["fit_sample"].vendor_id = vendors["DHL Express — Tiruppur Hub"].id
        lc3["fit_sample"].target_date = iso_day(3)
        lc3["fit_sample"].status = "in_progress"
    if "strike_off" in lc3:
        lc3["strike_off"].vendor_id = vendors["Spectrum Rotary & AOP Prints"].id
        lc3["strike_off"].target_date = iso_day(3)
        lc3["strike_off"].status = "in_progress"
        lc3["strike_off"].remarks = "Disney Stitch front print strike-off on 180gsm white jersey swatch."

    # ---- BUYER 9: C&A BUYING KG (EUR — 2 Kids & Women Styles, 1 Late on Lab Dip) ----
    ca_extracted = {
        "buyer_name": "C&A Buying KG",
        "brand_name": "C&A Clockhouse / Kids",
        "po_number": "CA-2027-88104",
        "revision_number": "00",
        "order_date": iso_day(-14),
        "earliest_shipment_date": iso_day(66),
        "latest_shipment_date": iso_day(66),
        "currency": "EUR",
        "payment_terms": "60 days from invoice",
        "port_of_loading": "FOB Tuticorin",
        "forwarder": "DB Schenker",
        "style_code": "CA-JK-88",
        "style_name": "Kids Quilted Bomber Jacket (+1 style)",
        "season": "FW 2027",
        "fabric_description": "100% Recycled Poly Quilted Shell + 160 GSM Cotton Jersey Lining",
        "colors": ["Forest Green", "Blush", "Black"],
        "sizes": ["2-4Y", "4-6Y", "6-8Y"],
        "total_pieces": 20800,
        "total_value": 92400.0,
        "sub_pos": [{"sub_po_number": "CA-88104-DE", "destination": "Düsseldorf, Germany", "shipment_date": iso_day(66), "incoterms": "FOB Tuticorin", "total_pieces": 20800, "net_value": 92400.0, "notes": "C&A Germany hub"}],
        "sample_deadlines": {"po_received": iso_day(-14)},
        "triggered_optional_checkpoints": [],
        "testing_requirements": "C&A Restricted Substances List + quilting seam slippage.",
        "penalty_warnings": [],
        "all_math_passed": True,
        "extraction_engine": "universal_parser_v2",
        "source_filename": "CA_Buying_CA-2027-88104.pdf",
    }
    ca_po, _ = create_or_revise_po_from_extraction(
        db,
        ca_extracted,
        "demo://CA_Buying_CA-2027-88104.pdf",
        status="active",
        assigned_manager_id=managers[0].id,
        assigned_merchandiser_id=merchs[2].id,
        extra_styles=[
            {"style_code": "CA-JK-88", "style_name": "Kids Quilted Bomber Jacket", "garment_category": "Kids Jacket", "fabric_description": "Recycled Poly Shell + Cotton Jersey Lining", "colors": ["Forest Green", "Blush"], "sizes": ["2-4Y", "4-6Y", "6-8Y"], "total_pieces": 9600, "total_value": 57600.0, "shipment_date": iso_day(66), "assigned_manager_id": managers[0].id, "assigned_merchandiser_id": merchs[2].id},  # Ravi Shankar (18h late!)
            {"style_code": "CA-LN-89", "style_name": "Women Modal Rib Lounge Set", "garment_category": "Adult Tee", "fabric_description": "200 GSM 95% Modal / 5% Elastane", "colors": ["Blush", "Black"], "sizes": ["S", "M", "L", "XL"], "total_pieces": 11200, "total_value": 34800.0, "shipment_date": iso_day(72), "assigned_manager_id": managers[2].id, "assigned_merchandiser_id": merchs[9].id},  # Anitha P
        ],
    )
    ca_po.verified_by_id = owner.id
    ca_po.verified_at = now - timedelta(days=13)
    cac1 = {c.stage_key: c for c in ca_po.styles[0].checkpoints}
    mark_done(cac1.get("yarn_buy"), merchs[2].id, "Kongu Knit Fab Mills", "Jersey lining yarn knitted.", days_early=1)
    if "lab_dip" in cac1:
        cac1["lab_dip"].vendor_id = vendors["Sri Murugan Dyeing & Bleaching"].id
        cac1["lab_dip"].target_date = iso_hours(-18)
        cac1["lab_dip"].status = "in_progress"
        cac1["lab_dip"].remarks = "Matching Forest Green lining shade to outer quilted shell."
    # Style 2 (CA-LN-89 · Women Modal Rib Lounge Set) intentionally stays at Step 0 Done -> Waiting on "Setup Planned Milestone Dates"
    # so users see the real-world merchandising gate before Step 1 unlocks!
    ca_po.styles[1].tech_pack_notes = "PO & Tech Pack extracted cleanly. Confirm planned milestone dates to unlock Step 1."

    # ---- EXTRA PENDING NEW PO #2: CARREFOUR FRANCE (EUR — 2 Kids Styles waiting in New POs) ----
    crf_extracted = {
        "buyer_name": "Carrefour France SAS",
        "brand_name": "TEX Kids",
        "po_number": "CRF-2027-51208",
        "revision_number": "00",
        "order_date": iso_day(-1),
        "earliest_shipment_date": iso_day(92),
        "latest_shipment_date": iso_day(92),
        "currency": "EUR",
        "payment_terms": "60 days net after B/L",
        "port_of_loading": "FOB Tuticorin",
        "forwarder": "CMA CGM",
        "style_code": "TEX-PL-01",
        "style_name": "Kids Striped Piqué Polo (+1 style)",
        "season": "SS 2027",
        "fabric_description": "200 GSM 100% Combed Cotton Honeycomb Piqué",
        "colors": ["Marine Stripe", "Coral", "White"],
        "sizes": ["4Y", "6Y", "8Y", "10Y", "12Y"],
        "total_pieces": 21000,
        "total_value": 58800.0,
        "styles": [
            {"style_code": "TEX-PL-01", "style_name": "Kids Striped Piqué Polo", "colors": ["Marine Stripe", "Coral"], "sizes": ["4Y", "6Y", "8Y", "10Y"], "total_pieces": 12000, "total_value": 33600.0, "shipment_date": iso_day(92)},
            {"style_code": "TEX-SH-02", "style_name": "Boys Cotton Twill Chino Shorts", "colors": ["Marine", "Sand"], "sizes": ["4Y", "6Y", "8Y", "10Y"], "total_pieces": 9000, "total_value": 25200.0, "shipment_date": iso_day(92)},
        ],
        "sub_pos": [
            {"sub_po_number": "CRF-51208-LEH", "destination": "Le Havre, France", "shipment_date": iso_day(92), "incoterms": "FOB Tuticorin", "total_pieces": 21000, "net_value": 58800.0, "notes": "Carrefour France hypermarket DC"}
        ],
        "sample_deadlines": {
            "po_received": iso_day(-1),
            "fit_sample": iso_day(14),
            "lab_dip": iso_day(12),
            "pp_sample": iso_day(45),
        },
        "triggered_optional_checkpoints": [
            {"key": "fit_sample", "label": "Fit Sample", "reason": "Carrefour PO specifies Fit Sample due in 14 days."},
            {"key": "trims_labels", "label": "Care Labels & Trims", "reason": "French Triman recycling symbol required on hangtags."},
        ],
        "testing_requirements": "Oeko-Tex Standard 100 Class II + French Triman labeling verification.",
        "penalty_warnings": [
            {"severity": "high", "title": "French Triman Sorting Logo Mandatory on All Packaging", "clause": "Missing French Info-Tri / Triman print triggers customs hold at Le Havre."},
        ],
        "math_checks": [
            {"name": "Total Pieces Match", "passed": True, "detail": "Sub-PO sum (21,000 pcs) vs PO total (21,000 pcs)"},
            {"name": "Invoice Value Reconciliation", "passed": True, "detail": "Sub-PO sum (58,800.00) vs PO total (58,800.00) EUR"},
            {"name": "Promise / Shipment Date Present", "passed": True, "detail": f"Earliest ship date: {iso_day(92)}"},
        ],
        "all_math_passed": True,
        "extraction_engine": "universal_parser_v2",
        "source_filename": "Carrefour_FR_CRF-2027-51208.pdf",
    }
    create_or_revise_po_from_extraction(
        db,
        crf_extracted,
        "demo://Carrefour_FR_CRF-2027-51208.pdf",
        status="pending_verification",
        assigned_manager_id=managers[1].id,
        assigned_merchandiser_id=merchs[5].id,
    )

    # ---- EXTRA PENDING NEW PO #3: MARKS & SPENCER UK (GBP — Adult Supima Tee waiting in New POs) ----
    mns_extracted = {
        "buyer_name": "Marks & Spencer PLC",
        "brand_name": "M&S Collection",
        "po_number": "MNS-2027-90415",
        "revision_number": "00",
        "order_date": iso_day(0),
        "earliest_shipment_date": iso_day(85),
        "latest_shipment_date": iso_day(85),
        "currency": "GBP",
        "payment_terms": "60 days via M&S Supplier Portal",
        "port_of_loading": "FOB Tuticorin",
        "forwarder": "Maersk UK",
        "style_code": "T41-8820",
        "style_name": "Women Pure Supima Cotton Crew Neck Tee",
        "season": "SS 2027",
        "fabric_description": "165 GSM 100% Supima Combed Cotton Single Jersey (Bio-Polished)",
        "colors": ["Soft White", "Midnight Navy", "Terracotta Clay", "Sage Mist"],
        "sizes": ["6", "8", "10", "12", "14", "16", "18"],
        "total_pieces": 14500,
        "total_value": 69600.0,
        "sub_pos": [
            {"sub_po_number": "MNS-90415-UK", "destination": "Castle Donington, UK", "shipment_date": iso_day(85), "incoterms": "FOB Tuticorin", "total_pieces": 14500, "net_value": 69600.0, "notes": "M&S National Distribution Centre"}
        ],
        "sample_deadlines": {
            "po_received": iso_day(0),
            "lab_dip": iso_day(10),
            "pp_sample": iso_day(38),
            "testing_sample": iso_day(48),
        },
        "triggered_optional_checkpoints": [
            {"key": "washing_approval", "label": "Garment Washing Approval", "reason": "Bio-polish + enzyme soft handfeel required by M&S."},
            {"key": "nominated_lab_docs", "label": "Compliance & Lab Docs", "reason": "M&S ECP (Environmental & Chemical Policy) + Bureau Veritas report."},
        ],
        "testing_requirements": "M&S C4A spirality (<3%), P19 pilling, and Bureau Veritas ECP compliance.",
        "penalty_warnings": [
            {"severity": "critical", "title": "4% Late Delivery Debit + Air-Freight Liability", "clause": "Delay >7 days past FCR triggers automatic 4% invoice deduction or supplier-paid air freight."},
            {"severity": "high", "title": "Spirality & Torque Must Stay Under 3.0% After 5 Washes", "clause": "Bio-polished single jersey must pass M&S C4A wash stability at BV Tiruppur."},
        ],
        "math_checks": [
            {"name": "Total Pieces Match", "passed": True, "detail": "Sub-PO sum (14,500 pcs) vs PO total (14,500 pcs)"},
            {"name": "Invoice Value Reconciliation", "passed": True, "detail": "Sub-PO sum (69,600.00) vs PO total (69,600.00) GBP"},
            {"name": "Promise / Shipment Date Present", "passed": True, "detail": f"Earliest ship date: {iso_day(85)}"},
        ],
        "all_math_passed": True,
        "extraction_engine": "universal_parser_v2",
        "source_filename": "Marks_Spencer_MNS-2027-90415.pdf",
    }
    create_or_revise_po_from_extraction(
        db,
        mns_extracted,
        "demo://Marks_Spencer_MNS-2027-90415.pdf",
        status="pending_verification",
        assigned_manager_id=managers[0].id,
        assigned_merchandiser_id=merchs[3].id,
    )


def migrate_missing_local_media_to_cloud(db: Session) -> dict:
    """
    One-time idempotent backfill: when Cloudflare R2 / S3 cloud storage is active on a database
    that was previously seeded in local-disk mode, automatically uploads missing garment thumbnails,
    seeded tech packs, proof photos, and sample PO PDFs into R2 and updates DB URLs to `/media/r2/...`.
    Runs as a <5ms no-op once all rows point to cloud storage.
    """
    from pathlib import Path
    from app.services.po_factory import generate_style_thumbnail_png
    from app.services.storage import is_cloud_storage_active

    if not is_cloud_storage_active():
        return {"skipped": True}

    stale_styles = (
        db.query(Style)
        .filter(Style.deleted_at.is_(None), Style.thumbnail_url.like("/media/photos/%"))
        .all()
    )
    stale_photos = (
        db.query(CheckpointPhoto)
        .filter(CheckpointPhoto.public_url.like("/media/photos/%"))
        .all()
    )
    stale_pos = (
        db.query(PurchaseOrder)
        .filter(
            PurchaseOrder.deleted_at.is_(None),
            PurchaseOrder.stored_pdf_path != "",
            ~PurchaseOrder.stored_pdf_path.like("r2://%"),
            ~PurchaseOrder.stored_pdf_path.like("demo://%"),
        )
        .all()
    )
    stale_pos = [p for p in stale_pos if not Path(p.stored_pdf_path or "").is_file()]

    if not stale_styles and not stale_photos and not stale_pos:
        return {"migrated": 0}

    migrated_styles = 0
    migrated_photos = 0
    migrated_pos = 0

    # 1. Re-extract real buyer tech-pack garment sketches straight into R2
    if stale_styles:
        _attach_real_tech_pack_thumbnails(db)
        for st in stale_styles:
            if (st.thumbnail_url or "").startswith("/media/photos/"):
                buyer = st.po.buyer_name if st.po else "Wiintrack"
                st.thumbnail_url = generate_style_thumbnail_png(st.style_name, buyer, st.garment_category or "")
            migrated_styles += 1

    # 2. Re-upload seeded proof PNGs straight into R2
    for ph in stale_photos:
        cp = ph.checkpoint
        title = (cp.stage_label if cp else "VERIFIED PROOF").upper()[:22]
        sub = (ph.caption or (cp.remarks if cp else "") or "Wiintrack Merchandising Proof")[:36]
        png = _generate_sample_proof_png(title, sub, (193, 95, 60))
        fp, url = save_checkpoint_photo(png, ph.original_filename or f"proof_{ph.id}.png", "image/png")
        ph.file_path = fp
        ph.public_url = url
        ph.file_size_bytes = len(png)
        migrated_photos += 1

    # 3. Re-upload real sample PO PDFs from sample_pos/ into R2 so PDF viewer & Vision OCR work from cloud
    for po in stale_pos:
        fname = (po.source_filename or "").strip()
        cand = SAMPLE_POS_DIR / fname if fname else None
        if cand and cand.is_file():
            stored_path, _ = save_uploaded_pdf(cand.read_bytes(), fname)
            po.stored_pdf_path = stored_path
            migrated_pos += 1

    db.commit()
    release_pdf_memory()
    return {"styles": migrated_styles, "photos": migrated_photos, "pos": migrated_pos}
