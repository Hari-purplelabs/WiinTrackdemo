from __future__ import annotations

import os
import shutil
import tempfile
from pathlib import Path

TMP_TEST_DIR = Path(tempfile.mkdtemp(prefix="wintrack_unit_"))
os.environ["DATABASE_URL"] = f"sqlite:///{(TMP_TEST_DIR / 'unit.db').as_posix()}"

from fastapi.testclient import TestClient  # noqa: E402

from app.config import SAMPLE_POS_DIR  # noqa: E402
from app.main import app  # noqa: E402
from app.services.po_extractor import extract_po_document  # noqa: E402


def _login_headers(client: TestClient, email: str = "owner@wiintrackexports.com", password: str = "wintrack2026") -> dict[str, str]:
    res = client.post("/api/auth/login", json={"email": email, "password": password})
    assert res.status_code == 200, res.text
    token = res.json()["access_token"]
    return {"Authorization": f"Bearer {token}"}


def test_real_po_extraction_and_auto_repair():
    kik_bytes = (SAMPLE_POS_DIR / "KiK_P299136.pdf").read_bytes()
    _, kik = extract_po_document(kik_bytes, "KiK_P299136.pdf", use_gemini=False)
    assert kik["buyer_name"] == "KiK Textilien und Non-Food GmbH"
    assert kik["total_pieces"] == 24480
    assert kik["total_value"] == 23885.00
    assert kik["all_math_passed"] is True
    assert kik["sample_deadlines"]["lab_dip"] is None

    lpp_bytes = (SAMPLE_POS_DIR / "LPP_XH302_Sinsay.pdf").read_bytes()
    _, lpp = extract_po_document(lpp_bytes, "LPP_XH302_Sinsay.pdf", use_gemini=False)
    assert lpp["buyer_name"] == "LPP SA"
    assert lpp["total_pieces"] == 17940
    assert lpp["total_value"] == 28524.60
    assert lpp["all_math_passed"] is True

    ww_raw = (SAMPLE_POS_DIR / "Woolworth_42660200_original.pdf").read_bytes()
    _, ww = extract_po_document(ww_raw, "Woolworth_42660200_original.pdf", use_gemini=False)
    assert ww["pdf_repair"]["was_repaired"] is True
    assert ww["pdf_repair"]["repaired_valid"] is True
    assert ww["total_pieces"] == 49920
    assert ww["total_value"] == 21216.00
    assert ww["all_math_passed"] is True


def test_auth_rbac_dag_styles_vendors_and_analytics():
    with TestClient(app) as client:
        assert client.get("/api/health").status_code == 200
        # Unauthenticated calls MUST fail with 401!
        assert client.get("/api/styles").status_code == 401
        assert client.patch("/api/settings", json={"app_push_hours": 999}).status_code == 401

        owner_h = _login_headers(client, "owner@wiintrackexports.com")
        merch_h = _login_headers(client, "ravi@wiintrackexports.com")
        priya_h = _login_headers(client, "priya@wiintrackexports.com")
        kavitha_h = _login_headers(client, "kavitha@wiintrackexports.com")
        divya_h = _login_headers(client, "divya@wiintrackexports.com")
        anitha_h = _login_headers(client, "anitha@wiintrackexports.com")
        murugan_h = _login_headers(client, "murugan@wiintrackexports.com")

        # Merchandiser MUST NOT modify Owner settings or deactivate colleagues (403 Forbidden!)
        assert client.patch("/api/settings", json={"app_push_hours": 999}, headers=merch_h).status_code == 403

        # Styles list (priority sorted & paginated — rich Tiruppur portfolio!)
        styles_res = client.get("/api/styles?sort_by=priority&status=active", headers=owner_h).json()
        assert styles_res["total"] >= 15
        first = styles_res["styles"][0]
        assert "WOOLWORTH" in first["buyer_name"]
        assert first["thumbnail_url"].startswith("/media/photos/")

        # Full style detail with DAG tracks, colorways & vendors
        detail = client.get(f"/api/styles/{first['id']}", headers=owner_h).json()
        assert len(detail["checkpoints"]) >= 8
        assert any(c["vendor"] is not None for c in detail["checkpoints"])
        lab_dip_ww = next(c for c in detail["checkpoints"] if c["stage_key"] == "lab_dip")
        assert len(lab_dip_ww["colorways"]) == 3

        # Vendors directory sortable by distance / orders / turnaround
        vendors_dist = client.get("/api/vendors?sort_by=distance", headers=owner_h).json()["vendors"]
        assert len(vendors_dist) == 11
        assert vendors_dist[0]["distance_km"] <= vendors_dist[-1]["distance_km"]
        vendors_orders = client.get("/api/vendors?sort_by=orders", headers=owner_h).json()["vendors"]
        assert vendors_orders[0]["past_orders_count"] >= vendors_orders[-1]["past_orders_count"]

        # Dashboard Analytics with honest multi-currency, deadlines, bottlenecks & scheduler status
        analytics = client.get("/api/dashboard/analytics", headers=owner_h).json()
        assert analytics["summary"]["active_styles"] >= 15
        assert set(analytics["summary"]["totals_by_currency"].keys()) >= {"USD", "EUR", "GBP"}
        assert analytics["summary"]["total_value_inr"] > 0
        assert len(analytics["upcoming_deadlines"]) >= 5
        assert len(analytics["stage_bottlenecks"]) >= 3
        assert analytics["scheduler"]["running"] is True

        # Order Book sorting
        book = client.get("/api/orders/book?sort_by=pieces&sort_dir=desc", headers=owner_h).json()
        assert book["orders"][0]["total_pieces"] >= 46500

        # Person Performance & Staff Workspace (Ravi Shankar)
        team = client.get("/api/team", headers=owner_h).json()["users"]
        ravi = next(u for u in team if "Ravi" in u["name"])
        assert client.patch(f"/api/team/{ravi['id']}", json={"active": False}, headers=merch_h).status_code == 403
        perf = client.get(f"/api/team/{ravi['id']}/performance", headers=owner_h).json()
        assert perf["summary"]["currently_overdue"] >= 1
        staff_ws = client.get(f"/api/dashboard/staff/{ravi['id']}", headers=owner_h).json()
        assert len(staff_ws["behind_tasks"]) >= 1
        # Verify Staff Workspace Item #2 (my_buyers_pos with tech pack details) & Item #3 (progress timeline on task cards)
        assert len(staff_ws["my_buyers_pos"]) >= 1
        assert "timeline_steps" in staff_ws["behind_tasks"][0]
        assert len(staff_ws["behind_tasks"][0]["timeline_steps"]) >= 6
        assert "completed_steps" in staff_ws["behind_tasks"][0]

        # Verify Item #7: Stage Bottleneck Filter (GET /api/styles?stage_key=lab_dip)
        lab_dip_filtered = client.get("/api/styles?stage_key=lab_dip&status=active", headers=owner_h).json()
        assert lab_dip_filtered["total"] >= 1
        for st_ld in lab_dip_filtered["styles"]:
            assert any(cp["stage_key"] == "lab_dip" and cp["step_state"] == "current" for cp in st_ld["timeline_steps"])

        # Verify Item #8: Dedicated Vendor Record & Track-Record Endpoint
        murugan_dye = next(v for v in vendors_dist if "Sri Murugan Dyeing" in v["name"])
        v_det_res = client.get(f"/api/vendors/{murugan_dye['id']}/detail", headers=owner_h)
        assert v_det_res.status_code == 200, v_det_res.text
        v_det = v_det_res.json()
        assert v_det["vendor"]["name"] == murugan_dye["name"]
        assert 0 <= v_det["record"]["on_time_rate_pct"] <= 100
        assert v_det["record"]["impression_label"]
        assert isinstance(v_det["active_jobs"], list) and isinstance(v_det["completed_history"], list)
        assert any(vw.get("vendor_id") for vw in analytics.get("vendor_workload", []))

        # Verify Item #9: Strict 3-Tier Role Hierarchy — Manager Priya Dharshini ONLY sees her own team & styles!
        priya_styles = client.get("/api/styles?status=active", headers=priya_h).json()
        assert 0 < priya_styles["total"] < styles_res["total"]
        priya_team = client.get("/api/team", headers=priya_h).json()["users"]
        assert 0 < len(priya_team) < len(team)
        assert all(u["name"] in {"Priya Dharshini", "Suresh Babu", "Kavitha M", "Prakash R"} for u in priya_team)
        priya_analytics = client.get("/api/dashboard/analytics", headers=priya_h).json()
        assert priya_analytics["summary"]["active_styles"] == priya_styles["total"]
        assert priya_analytics["summary"]["pending_pos"] == 0
        assert priya_analytics["scope"]["role"] == "manager"
        assert "Priya" in priya_analytics["scope"]["title"]
        priya_pending = client.get("/api/orders?status=pending_verification", headers=priya_h).json()["orders"]
        assert priya_pending == []
        priya_book = client.get("/api/orders/book", headers=priya_h).json()["orders"]
        assert 0 < len(priya_book) < len(book["orders"])
        # Priya MUST get 403 Forbidden trying to inspect Ravi Shankar (under Karthik) or Woolworth style!
        assert client.get(f"/api/team/{ravi['id']}/performance", headers=priya_h).status_code == 403
        assert client.get(f"/api/dashboard/staff/{ravi['id']}", headers=priya_h).status_code == 403
        assert client.get(f"/api/styles/{first['id']}", headers=priya_h).status_code == 403
        # Priya MUST get 403 Forbidden trying to upload a new PO (Owner/CEO intake only!)
        assert (
            client.post(
                "/api/orders/upload",
                files={"file": ("blocked.pdf", b"%PDF-1.4", "application/pdf")},
                headers=priya_h,
            ).status_code
            == 403
        )

        # DAG check: Real Tiruppur Merchandising flow — Fit Sample, Strike Off, Lab Dips & Yarn run in parallel on Day 1,
        # while PP Sample stays strictly locked (409) until Phase 2 completes!
        kik_style = next(s for s in styles_res["styles"] if "KiK Textilien" in s["buyer_name"] and s["total_pieces"] == 24000)
        kik_detail = client.get(f"/api/styles/{kik_style['id']}", headers=owner_h).json()
        strike_off = next(c for c in kik_detail["checkpoints"] if c["stage_key"] == "strike_off")
        lab_dip = next(c for c in kik_detail["checkpoints"] if c["stage_key"] == "lab_dip")
        pp_future = next(c for c in kik_detail["checkpoints"] if c["stage_key"] == "pp_sample")
        assert strike_off["step_state"] == "current"
        assert lab_dip["step_state"] == "current"  # Parallel Tiruppur track unlocked!
        assert pp_future["step_state"] == "locked"  # Converging downstream gate strictly locked!
        assert client.patch(f"/api/checkpoints/{pp_future['id']}", json={"status": "approved"}, headers=owner_h).status_code == 409
        assert client.patch(f"/api/checkpoints/{strike_off['id']}", json={"status": "approved"}, headers=owner_h).status_code == 422

        # Two-step Sample Sent -> Approved & Smart Date Sanity Guard (catches year typos & post-Handover dates!)
        # KiK Retail Pack is assigned to Kavitha M (under Priya Dharshini) — Ravi (Karthik's team) gets 403!
        assert client.patch(f"/api/checkpoints/{strike_off['id']}", json={"status": "waiting_external"}, headers=merch_h).status_code == 403
        sent_res = client.patch(f"/api/checkpoints/{strike_off['id']}", json={"status": "waiting_external", "courier_awb": "DHL-9921"}, headers=kavitha_h)
        assert sent_res.status_code == 200
        assert sent_res.json()["sent_at"] is not None
        assert "Sent" in sent_res.json()["timing_label"]
        # Verify marking a Sample Sent logs an ACCURATE 'Sample Sent' alert (NOT falsely 'Completed')!
        recent_logs = client.get("/api/notifications?limit=15", headers=owner_h).json()["logs"]
        sent_log = next((l for l in recent_logs if l["checkpoint_id"] == strike_off["id"] and l["event_type"] == "sample_sent"), None)
        assert sent_log is not None
        assert "Sample Sent" in sent_log["title"] and "Completed" not in sent_log["title"]
        assert "DHL-9921" in sent_log["message_body"]

        # Verify Gemini models catalog (Gemini 4 Hydrogen, Gemini 4 Neon, Gemini 3.8 Flash, Gemini 3.5 Flash-Lite — NO Argon)
        # + CEO toggleable style_risk_row_tints setting!
        cfg_get = client.get("/api/settings", headers=owner_h).json()
        model_ids = [m["id"] for m in cfg_get.get("gemini_models", [])]
        assert model_ids == ["gemini-4-hydrogen", "gemini-4-neon", "gemini-3.8-flash", "gemini-3.5-flash-lite"]
        assert cfg_get["integrations"].get("style_risk_row_tints") is False
        cfg_patched = client.patch(
            "/api/settings",
            json={"integrations": {"style_risk_row_tints": True, "gemini_model": "gemini-3.8-flash"}},
            headers=owner_h,
        ).json()
        assert cfg_patched["integrations"]["style_risk_row_tints"] is True
        assert cfg_patched["integrations"]["gemini_model"] == "gemini-3.8-flash"

        # Verify Manager Priya gets 403 trying to send Ask Reason on Karthik's style checkpoint!
        ww_cp_id = detail["checkpoints"][1]["id"]
        assert client.post(f"/api/notifications/ask-reason/{ww_cp_id}", json={}, headers=priya_h).status_code == 403

        # ------------------------------------------------------------------
        # JARVIS CEO-ONLY EXECUTIVE AI ASSISTANT TESTS
        # ------------------------------------------------------------------
        # 1. Strictly CEO-only RBAC: Manager Priya & Merchandiser Ravi MUST get 403 Forbidden!
        for non_ceo_h in (priya_h, merch_h):
            assert client.get("/api/jarvis/radar", headers=non_ceo_h).status_code == 403
            assert client.post("/api/jarvis/chat", json={"message": "Give me a brief"}, headers=non_ceo_h).status_code == 403
            assert client.get("/api/jarvis/meetings", headers=non_ceo_h).status_code == 403
            assert client.get("/api/jarvis/memories", headers=non_ceo_h).status_code == 403
            assert client.post(
                "/api/jarvis/actions/execute",
                json={"action_type": "run_escalation_sweep", "payload": {}},
                headers=non_ceo_h,
            ).status_code == 403

        # 2. Owner Zero-Token Proactive Radar flags shipment threats & delayed styles!
        radar_res = client.get("/api/jarvis/radar", headers=owner_h)
        assert radar_res.status_code == 200, radar_res.text
        radar = radar_res.json()
        assert radar["risk_count"] >= 1
        assert len(radar["shipment_threats"]) >= 1
        assert radar["quick_stats"]["active_styles"] >= 5

        # 3. Owner Chat works gracefully even without live Gemini key + persists sessions
        chat_res = client.post("/api/jarvis/chat", json={"message": "Give me a 30-second brief"}, headers=owner_h)
        assert chat_res.status_code == 200, chat_res.text
        chat_data = chat_res.json()
        sess_id = chat_data["session_id"]
        assert chat_data["message"]["role"] == "assistant"
        assert len(chat_data["message"]["content"]) > 20
        sess_list = client.get("/api/jarvis/sessions", headers=owner_h).json()["sessions"]
        assert any(s["id"] == sess_id for s in sess_list)
        sess_detail = client.get(f"/api/jarvis/sessions/{sess_id}", headers=owner_h).json()
        assert len(sess_detail["messages"]) == 2
        assert client.delete(f"/api/jarvis/sessions/{sess_id}", headers=owner_h).status_code == 200

        # 4. Long-Term Executive Memory CRUD
        mem_create = client.post(
            "/api/jarvis/memories",
            json={"category": "standing_rule", "content": "Always escalate Woolworth delays >24h directly to Karthik"},
            headers=owner_h,
        )
        assert mem_create.status_code == 200, mem_create.text
        mem_id = mem_create.json()["id"]
        mems = client.get("/api/jarvis/memories", headers=owner_h).json()["memories"]
        assert any(m["id"] == mem_id for m in mems)
        assert client.delete(f"/api/jarvis/memories/{mem_id}", headers=owner_h).status_code == 200

        # 5. Execute 1-Tap Meeting Scheduling -> Notifications + .ics Calendar + Auto 2h Reminder + Cancel
        from datetime import datetime, timedelta, timezone
        from app.database import SessionLocal as _TestSessionLocal
        from app.services.jarvis_engine import send_due_meeting_reminders

        priya_u = next(u for u in team if "Priya" in u["name"])
        soon_iso = (datetime.now(timezone.utc) + timedelta(minutes=90)).isoformat()
        mtg_exec = client.post(
            "/api/jarvis/actions/execute",
            json={
                "action_type": "schedule_meeting",
                "payload": {
                    "title": "Urgent Woolworth & H&M Shipment Review",
                    "scheduled_for_iso": soon_iso,
                    "location": "CEO Conference Room",
                    "agenda": "Unblock Woolworth Trims & H&M Strike-Off",
                    "duration_minutes": 30,
                    "reminder_hours_before": 2.0,
                    "attendee_ids": [priya_u["id"], ravi["id"]],
                    "related_style_ids": [first["id"]],
                },
            },
            headers=owner_h,
        )
        assert mtg_exec.status_code == 200, mtg_exec.text
        mtg_body = mtg_exec.json()
        assert mtg_body["ok"] is True
        mtg_id = mtg_body["meeting"]["id"]
        assert "calendar.google.com" in mtg_body["google_calendar_url"]

        # Verify downloadable .ics calendar file
        ics_res = client.get(f"/api/jarvis/meetings/{mtg_id}/ics")
        assert ics_res.status_code == 200
        assert "BEGIN:VCALENDAR" in ics_res.text and "CEO Conference Room" in ics_res.text

        # Verify scheduled meeting alert sent to attendees
        logs_after_mtg = client.get("/api/notifications?limit=30", headers=owner_h).json()["logs"]
        assert any(l["event_type"] == "meeting_scheduled" and l["recipient_id"] == priya_u["id"] for l in logs_after_mtg)

        # Verify automatic pre-meeting reminder fires cleanly when within 2 hours!
        _db = _TestSessionLocal()
        try:
            rem_sent = send_due_meeting_reminders(_db)
            assert rem_sent >= 1
        finally:
            _db.close()
        logs_after_rem = client.get("/api/notifications?limit=30", headers=owner_h).json()["logs"]
        assert any(l["event_type"] == "meeting_reminder" and l["recipient_id"] == ravi["id"] for l in logs_after_rem)

        # Cancel meeting & verify cancellation alert
        cancel_res = client.post(f"/api/jarvis/meetings/{mtg_id}/cancel", headers=owner_h)
        assert cancel_res.status_code == 200 and cancel_res.json()["cancelled"] is True

        # 6. Execute 1-Tap Call Bridge & CEO Step Comment via Jarvis
        call_exec = client.post(
            "/api/jarvis/actions/execute",
            json={
                "action_type": "initiate_call",
                "payload": {
                    "target_kind": "user",
                    "target_id": ravi["id"],
                    "target_name": ravi["name"],
                    "phone": ravi["phone"],
                    "whatsapp": ravi["whatsapp_number"],
                    "reason": "Woolworth Main Label & Trims 11d overdue",
                    "style_id": first["id"],
                },
            },
            headers=owner_h,
        )
        assert call_exec.status_code == 200 and call_exec.json()["ok"] is True
        assert call_exec.json()["tel_url"].startswith("tel:")
        assert "wa.me/" in call_exec.json()["whatsapp_url"]

        comment_exec = client.post(
            "/api/jarvis/actions/execute",
            json={
                "action_type": "add_step_comment",
                "payload": {"checkpoint_id": ww_cp_id, "body": "CEO Jarvis Check: Escalate trims supplier today."},
            },
            headers=owner_h,
        )
        assert comment_exec.status_code == 200 and comment_exec.json()["ok"] is True

        # 7. Studio Human Voices Catalog, Natural Speech Normalizer & Live Voice WebSocket RBAC/Handshake!
        from starlette.websockets import WebSocketDisconnect as _WsDisconnect
        from app.services.jarvis_engine import (
            _normalize_for_human_speech,
            build_live_jarvis_config,
            execute_live_tool_call,
        )

        voices_res = client.get("/api/jarvis/voices", headers=owner_h)
        assert voices_res.status_code == 200
        assert voices_res.json()["default"] == "Algieba"
        assert len(voices_res.json()["voices"]) >= 5
        assert client.get("/api/jarvis/voices", headers=priya_h).status_code == 403

        spoken_test = _normalize_for_human_speech("**Woolworth** · ₹6.48 Cr — 11d late · 49,920 pcs")
        assert "crore rupees" in spoken_test and "11 days" in spoken_test and "pieces" in spoken_test
        assert "**" not in spoken_test and "·" not in spoken_test

        # Validate LiveConnectConfig Pydantic schema & live async tool executor
        owner_u = next(u for u in team if u["role"] == "owner")
        _db2 = _TestSessionLocal()
        try:
            from app.models import User as _UserModel
            db_owner = _db2.query(_UserModel).filter(_UserModel.id == owner_u["id"]).first()
            live_cfg = build_live_jarvis_config(_db2, db_owner, voice="Sulafat")
            assert len(live_cfg.tools[0].function_declarations) >= 15
        finally:
            _db2.close()

        live_sum, _, _ = execute_live_tool_call(owner_u["id"], "get_factory_summary", {})
        assert live_sum["active_styles"] >= 5
        live_mtg_res, live_mtg_acts, _ = execute_live_tool_call(
            owner_u["id"],
            "propose_meeting",
            {"title": "Live Voice Urgent Review", "attendee_names": ["Priya", "Ravi"], "scheduled_time_ist": "in 2 hours"},
        )
        assert live_mtg_res["action_card_prepared"] is True
        assert len(live_mtg_acts) == 1 and live_mtg_acts[0]["type"] == "schedule_meeting"

        # WebSocket RBAC: Manager Priya MUST be rejected (4403), CEO gets clean no_api_key JSON in offline test!
        priya_tok = priya_h["Authorization"].replace("Bearer ", "")
        owner_tok = owner_h["Authorization"].replace("Bearer ", "")
        rejected_priya = False
        try:
            with client.websocket_connect(f"/api/jarvis/live?token={priya_tok}") as ws_p:
                ws_p.receive_json()
        except Exception:
            rejected_priya = True
        assert rejected_priya is True

        with client.websocket_connect(f"/api/jarvis/live?token={owner_tok}&voice=Algieba") as ws_ceo:
            first_msg = ws_ceo.receive_json()
            assert first_msg["type"] == "error" and first_msg["code"] == "no_api_key"

        # Verify Escalation Sweep generates human-readable durations (never raw '.0h' / '94.3h') and timely Due Soon alerts!
        sweep_res = client.post("/api/notifications/run-sweep", headers=owner_h)
        assert sweep_res.status_code == 200
        all_logs = client.get("/api/notifications?limit=60", headers=owner_h).json()["logs"]
        for lg in all_logs:
            assert "SILENT RISK:" not in lg["message_body"]
            assert "URGENT CALL TRIGGERED:" not in lg["title"]
            assert "NONE YET — Ask Reason!" not in lg["message_body"]
            assert ".0h" not in lg["title"] and ".0h" not in lg["message_body"]
            assert "in Wintrack." not in lg["message_body"]
        # Post-Handover date rejected cleanly (422)
        assert client.patch(f"/api/checkpoints/{lab_dip['id']}", json={"target_date": "2028-09-01"}, headers=owner_h).status_code == 422
        # New-Year rollover typo before PO date rejected cleanly (422)
        lic_style = next(s for s in styles_res["styles"] if "Paw Patrol" in s["style_name"])
        lic_det = client.get(f"/api/styles/{lic_style['id']}", headers=owner_h).json()
        lic_fit = next(c for c in lic_det["checkpoints"] if c["stage_key"] == "fit_sample")
        assert client.patch(f"/api/checkpoints/{lic_fit['id']}", json={"target_date": "2025-01-05"}, headers=owner_h).status_code == 422
        # Merchandiser assigned to Paw Patrol (Divya Bharathi) can update 5 Pre-Start Buyer Inputs (PO / PDM / Artwork / Main Label / Trims)
        inp_res = client.patch(
            f"/api/styles/{lic_style['id']}/inputs",
            json={"artwork": {"status": "recd", "note": "Fresh WeTransfer received from Sachin"}},
            headers=divya_h,
        )
        assert inp_res.status_code == 200
        assert inp_res.json()["inputs_readiness"]["artwork"]["status"] == "recd"

        # White garment with Lab Dip = N/A unblocks cleanly & Test Sample Sent sets merchandising_handoff_ready!
        stitch_style = next(s for s in styles_res["styles"] if "Disney Stitch" in s["style_name"])
        stitch_det = client.get(f"/api/styles/{stitch_style['id']}", headers=owner_h).json()
        stitch_ld = next(c for c in stitch_det["checkpoints"] if c["stage_key"] == "lab_dip")
        assert stitch_ld["status"] == "not_applicable"
        assert stitch_ld["timing_label"] == "N/A"
        dec_run = next(s for s in styles_res["styles"] if "Running Tee" in s["style_name"])
        assert dec_run["merchandising_handoff_ready"] is True

        # Mandatory Step 0.5 Gate: Setup Planned Milestone Dates BEFORE Step 1 unlocks (C&A Style 2)
        ca_plan_style = next(s for s in styles_res["styles"] if s["style_code"] == "CA-LN-89")
        assert ca_plan_style["planning_complete"] is False
        assert ca_plan_style["current_step_label"] == "Setup Planned Dates"
        assert ca_plan_style["schedule_summary"] == "Setup planned dates"
        ca_det = client.get(f"/api/styles/{ca_plan_style['id']}", headers=owner_h).json()
        ca_fit = next(c for c in ca_det["checkpoints"] if c["stage_key"] == "fit_sample")
        assert ca_fit["step_state"] == "locked"
        # Attempting to start/send Step 1 before planned dates are confirmed MUST fail with 409 Conflict!
        assert client.patch(f"/api/checkpoints/{ca_fit['id']}", json={"status": "in_progress"}, headers=owner_h).status_code == 409
        assert client.patch(f"/api/checkpoints/{ca_fit['id']}", json={"status": "waiting_external"}, headers=owner_h).status_code == 409
        # Fetch editable suggestions (does NOT auto-save) and then confirm via POST /plan-dates -> Step 1 unlocks!
        sugg = client.get(f"/api/styles/{ca_plan_style['id']}/suggest-dates", headers=owner_h)
        assert sugg.status_code == 200
        suggested_dates = sugg.json()["suggested_dates"]
        assert "fit_sample" in suggested_dates and "testing_sample" in suggested_dates
        plan_res = client.post(
            f"/api/styles/{ca_plan_style['id']}/plan-dates",
            json={"dates": suggested_dates, "note": "Confirmed chronological merchandising schedule"},
            headers=owner_h,
        )
        assert plan_res.status_code == 200, plan_res.text
        ca_unlocked = plan_res.json()
        assert ca_unlocked["planning_complete"] is True
        ca_fit_after = next(c for c in ca_unlocked["checkpoints"] if c["stage_key"] == "fit_sample")
        assert ca_fit_after["step_state"] == "current"
        assert ca_fit_after["target_date"] == suggested_dates["fit_sample"]

        # Open Collaborative Comments on ANY step (CEO/Owner, assigned Manager Muruganandam S, and assigned Merchandiser Anitha P!)
        # Another manager (Priya Dharshini) MUST be blocked (403) from commenting on or viewing CA-LN-89!
        assert client.get(f"/api/styles/{ca_plan_style['id']}", headers=priya_h).status_code == 403
        assert client.post(f"/api/checkpoints/{ca_fit_after['id']}/comments", json={"body": "Should be blocked"}, headers=priya_h).status_code == 403
        c1 = client.post(f"/api/checkpoints/{ca_fit_after['id']}/comments", json={"body": "Starting fit garment stitching today."}, headers=anitha_h)
        c2 = client.post(f"/api/checkpoints/{ca_fit_after['id']}/comments", json={"body": "Confirm rib elasticity before DHL dispatch."}, headers=murugan_h)
        c3 = client.post(f"/api/checkpoints/{ca_fit_after['id']}/comments", json={"body": "Keep me updated once dispatched."}, headers=owner_h)
        assert c1.status_code == 200 and c2.status_code == 200 and c3.status_code == 200
        assert c1.json()["author_role_label"] == "Merchandiser"
        assert c2.json()["author_role_label"] == "Manager"
        assert c3.json()["author_role_label"] == "CEO / Owner"
        ca_refreshed = client.get(f"/api/styles/{ca_plan_style['id']}", headers=anitha_h).json()
        fit_comments = next(c for c in ca_refreshed["checkpoints"] if c["id"] == ca_fit_after["id"])["comments"]
        assert len(fit_comments) == 3 and {cm["author_role_label"] for cm in fit_comments} == {"Merchandiser", "Manager", "CEO / Owner"}

        # Custom Merchandising Stage insertion on a pending New PO (e.g. inserted after Dyeing Complete -> next step!)
        pending_pos = client.get("/api/orders?status=pending_verification", headers=owner_h).json()["orders"]
        assert len(pending_pos) >= 1
        pend_po = pending_pos[0]
        cs_res = client.post(
            f"/api/orders/{pend_po['id']}/custom-stage",
            json={
                "stage_label": "Buyer Seal Sample",
                "after_stage_key": "dyeing_complete",
                "target_date": "2027-01-18",
                "requires_photo": True,
                "is_sample_stage": True,
            },
            headers=owner_h,
        )
        assert cs_res.status_code == 200, cs_res.text
        cs_key = cs_res.json()["stage_key"]
        cs_cps = cs_res.json()["order"]["checkpoints"]
        dye_cp = next(c for c in cs_cps if c["stage_key"] == "dyeing_complete")
        custom_cp = next(c for c in cs_cps if c["stage_key"] == cs_key)
        assert custom_cp["sort_order"] == dye_cp["sort_order"] + 1
        assert custom_cp["target_date"] == "2027-01-18"
        assert "dyeing_complete" in custom_cp["depends_on"]

        # --- Real-World Multi-Buyer Tech Packs, Artwork Packs, RfQ & Smart Linking E2E ---
        uploaded_dir = Path(r"C:\Users\sudha\.gemini\antigravity\brain\8a2e5e47-a7cf-430c-bcaa-9c6958abed7a\.user_uploaded")
        if (uploaded_dir / "media_1796797040239_11d0aa2a.pdf").exists():
            # 1. KiK Confirmed PDM (Minnie Mouse 2-pc set + Page 4 Buyer Schedule + Photo Sample)
            r_kik_pdm = client.post(
                "/api/orders/upload",
                files={"file": ("KiK_Minnie_PDM.pdf", (uploaded_dir / "media_1796797040239_11d0aa2a.pdf").read_bytes(), "application/pdf")},
                headers=owner_h,
            )
            assert r_kik_pdm.status_code == 200, r_kik_pdm.text
            kik_p = r_kik_pdm.json()
            assert kik_p["document_type"] == "confirmed_pdm"
            assert kik_p["is_rfq"] is False
            ord_k = kik_p["order"]
            assert ord_k["po_number"] == "P299396"
            assert ord_k["total_pieces"] == 17220
            assert ord_k["total_value"] == 33751.20
            assert ord_k["all_math_passed"] is True
            assert len(ord_k["size_spec_chart"]) >= 20
            k_style = client.get(f"/api/styles/{ord_k['style_ids'][0]}", headers=owner_h).json()
            assert k_style["fob_price"] == 1.96
            assert k_style["sample_size"] == "74, 86"
            assert k_style["photo_size"] == "74"
            assert k_style["licensor"] == "Disney"
            assert len(k_style["components"]) == 2
            photo_cp = next(c for c in k_style["checkpoints"] if c["stage_key"] == "photo_sample")
            assert photo_cp["is_enabled"] is True
            assert photo_cp["target_date"] == "2026-11-27"
            fit_cp = next(c for c in k_style["checkpoints"] if c["stage_key"] == "fit_sample")
            assert fit_cp["target_date"] == "2026-09-09"

            # 2. KiK RfQ Inquiry PDM — excluded from Confirmed Order Book value!
            analytics_before_rfq = client.get("/api/dashboard/analytics", headers=owner_h).json()
            r_kik_rfq = client.post(
                "/api/orders/upload",
                files={"file": ("KiK_RfQ_1248749.pdf", (uploaded_dir / "media_1796797040239_ff7da195.pdf").read_bytes(), "application/pdf")},
                headers=owner_h,
            )
            assert r_kik_rfq.status_code == 200, r_kik_rfq.text
            rfq_res = r_kik_rfq.json()
            assert rfq_res["document_type"] == "rfq_inquiry"
            assert rfq_res["is_rfq"] is True
            assert rfq_res["order"]["total_pieces"] == 10400
            assert rfq_res["order"]["all_math_passed"] is True
            assert len(rfq_res["order"]["size_spec_chart"]) >= 25
            rfq_st = client.get(f"/api/styles/{rfq_res['order']['style_ids'][0]}", headers=owner_h).json()
            assert len(rfq_st["components"]) == 2
            assert any(c["code"] == "EN-14682" for c in rfq_st["compliance_checklist"])
            analytics_after_rfq = client.get("/api/dashboard/analytics", headers=owner_h).json()
            assert analytics_after_rfq["summary"]["rfq_inquiries_count"] == analytics_before_rfq["summary"]["rfq_inquiries_count"] + 1
            assert analytics_after_rfq["summary"]["total_value_inr"] == analytics_before_rfq["summary"]["total_value_inr"]

            # 3. Woolworth Artwork Pack (Real White 43127800 -> Lab Dips auto-N/A + 3 TCX Strike-Offs)
            r_ww1 = client.post(
                "/api/orders/upload",
                files={"file": ("Woolworth_43127800_art.pdf", (uploaded_dir / "media_1796797040239_df794e8a.pdf").read_bytes(), "application/pdf")},
                headers=owner_h,
            )
            assert r_ww1.status_code == 200, r_ww1.text
            ww1_st = client.get(f"/api/styles/{r_ww1.json()['order']['style_ids'][0]}", headers=owner_h).json()
            assert len(ww1_st["artwork_specs"]) == 3
            ww1_ld = next(c for c in ww1_st["checkpoints"] if c["stage_key"] == "lab_dip")
            ww1_so = next(c for c in ww1_st["checkpoints"] if c["stage_key"] == "strike_off")
            assert ww1_ld["status"] == "not_applicable"
            assert len(ww1_so["colorways"]) == 3
            assert {c["pantone_code"] for c in ww1_so["colorways"]} == {"16-1620 TCX", "17-1418 TCX", "19-3937 TCX"}

            # 4. Woolworth Artwork Pack (44392700 — 3 dyed TCX body colors + loop appliqué embroidery + ligature fix + smart auto-link!)
            r_ww2 = client.post(
                "/api/orders/upload",
                files={"file": ("Woolworth_44392700_art.pdf", (uploaded_dir / "media_1796797040240_36d6c1c8.pdf").read_bytes(), "application/pdf")},
                headers=owner_h,
            )
            assert r_ww2.status_code == 200, r_ww2.text
            ww2_po_id = r_ww2.json()["order"]["id"]
            ww2_st = client.get(f"/api/styles/{r_ww2.json()['order']['style_ids'][0]}", headers=owner_h).json()
            ww2_ld = next(c for c in ww2_st["checkpoints"] if c["stage_key"] == "lab_dip")
            ww2_emb = next(c for c in ww2_st["checkpoints"] if c["stage_key"] == "embroidery_approval")
            assert ww2_emb["is_enabled"] is True
            assert len(ww2_ld["colorways"]) == 3
            assert any("blue finch" in c["color_name"].lower() and c["pantone_code"] == "13-4016 TCX" for c in ww2_ld["colorways"])
            assert any(
                "flushing pink" in pc["color_name"].lower()
                for spec in ww2_st["artwork_specs"]
                for pc in spec.get("print_colors", [])
            )
            # Re-uploading artwork for same order-no links into existing PO cleanly without duplicating!
            r_ww2_re = client.post(
                "/api/orders/upload",
                files={"file": ("Woolworth_44392700_art_v2.pdf", (uploaded_dir / "media_1796797040240_36d6c1c8.pdf").read_bytes(), "application/pdf")},
                headers=owner_h,
            )
            assert r_ww2_re.status_code == 200
            assert r_ww2_re.json()["linked_existing_order"] is True
            assert r_ww2_re.json()["order"]["id"] == ww2_po_id

            # 5. Golden Touch / WavePLM 61-page Multi-Style Bundle -> splits into 19 styles (6 Full + 13 Sketch-Only)!
            r_gt = client.post(
                "/api/orders/upload",
                files={"file": ("GoldenTouch_LittleLass_61p.pdf", (uploaded_dir / "media_1796797040247_dbb1f011.pdf").read_bytes(), "application/pdf")},
                headers=owner_h,
            )
            assert r_gt.status_code == 200, r_gt.text
            gt_res = r_gt.json()
            assert gt_res["document_type"] == "tech_pack"
            assert gt_res["styles_extracted"] == 19
            assert len(gt_res["order"]["style_ids"]) == 19
            assert any(v["page_number"] == 8 for v in gt_res["visual_pages_detected"])
            # Check WQ0Z049Y (index 4) revision comment & WQ0Z051Y (index 6) sketch-only A/W Details!
            gt_49 = client.get(f"/api/styles/{gt_res['order']['style_ids'][4]}", headers=owner_h).json()
            assert gt_49["style_code"] == "WQ0Z049Y"
            assert any("Colorways were updated" in c for c in gt_49["revision_comments"])
            gt_51 = client.get(f"/api/styles/{gt_res['order']['style_ids'][6]}", headers=owner_h).json()
            assert gt_51["style_code"] == "WQ0Z051Y"
            assert gt_51["spec_status"] == "sketch_only"
            assert next(c for c in gt_51["checkpoints"] if c["stage_key"] == "fit_sample")["status"] == "awaiting_details"

            # 6. LPP / Sinsay Tech Pack (176OJ BODY B SI) -> routed to tech pack parser, NOT commercial LPP PO!
            r_sin = client.post(
                "/api/orders/upload",
                files={"file": ("Sinsay_176OJ_TP.pdf", (uploaded_dir / "media_1796797071397_83d832a9.pdf").read_bytes(), "application/pdf")},
                headers=owner_h,
            )
            assert r_sin.status_code == 200, r_sin.text
            sin_res = r_sin.json()
            assert sin_res["document_type"] == "tech_pack"
            assert sin_res["order"]["extraction_engine"] == "deterministic_lpp_sinsay_techpack_v1"
            assert len(sin_res["order"]["size_spec_chart"]) == 17
            # 176OJ is a 2-Pack -> splits cleanly into 2 separate tracked styles (02x Solid Print + 01x AOP)!
            assert len(sin_res["order"]["style_ids"]) == 2
            sin_st_0 = client.get(f"/api/styles/{sin_res['order']['style_ids'][0]}", headers=owner_h).json()
            sin_st_1 = client.get(f"/api/styles/{sin_res['order']['style_ids'][1]}", headers=owner_h).json()
            assert sin_st_0["style_code"] == "176OJ-02X"
            assert sin_st_1["style_code"] == "176OJ-01X"
            assert sin_st_0["sample_size"] == "68"
            assert sin_st_0["licensor"] == "Disney"
            assert len(sin_st_0["trims_bom"]) >= 10
            sin_ld_0 = next(c for c in sin_st_0["checkpoints"] if c["stage_key"] == "lab_dip")
            sin_ld_1 = next(c for c in sin_st_1["checkpoints"] if c["stage_key"] == "lab_dip")
            assert {c["pantone_code"] for c in sin_ld_0["colorways"]} == {"13-0003 TCX"}
            assert {c["pantone_code"] for c in sin_ld_1["colorways"]} == {"11-0607 TCX"}

            # 7. Attach Sinsay Tech Pack directly onto an existing style via POST /api/styles/{id}/tech-pack (Kavitha M owns KiK Retail Pack)
            tp_attach = client.post(
                f"/api/styles/{kik_style['id']}/tech-pack",
                files={"file": ("Sinsay_176OJ_TP.pdf", (uploaded_dir / "media_1796797071397_83d832a9.pdf").read_bytes(), "application/pdf")},
                headers=kavitha_h,
            )
            assert tp_attach.status_code == 200, tp_attach.text
            assert tp_attach.json()["extracted"]["sample_size"] == "68"
            enriched_kik = client.get(f"/api/styles/{kik_style['id']}", headers=owner_h).json()
            assert enriched_kik["sample_size"] == "68"
            assert len(enriched_kik["trims_bom"]) >= 10


def test_workspace_ops_and_jarvis_controls():
    with TestClient(app) as client:
        owner_h = _login_headers(client, "owner@wiintrackexports.com")
        priya_h = _login_headers(client, "priya@wiintrackexports.com")
        ravi_h = _login_headers(client, "ravi@wiintrackexports.com")
        kavitha_h = _login_headers(client, "kavitha@wiintrackexports.com")

        team = client.get("/api/team", headers=owner_h).json()["users"]
        ravi = next(u for u in team if "Ravi" in u["name"])
        kavitha = next(u for u in team if "Kavitha" in u["name"])

        styles = client.get("/api/styles?sort_by=priority&status=active", headers=owner_h).json()["styles"]
        ww_style = next(s for s in styles if "WOOLWORTH" in s["buyer_name"])
        ww_detail = client.get(f"/api/styles/{ww_style['id']}", headers=owner_h).json()

        # 1. 4-Level Notes + Inherited Pinned Brand & PO Meeting Summaries on Style!
        n_brand = client.post(
            "/api/ops/notes",
            json={
                "scope_type": "brand",
                "scope_key": ww_style["buyer_name"],
                "note_kind": "directive",
                "title": "Woolworth Shade Tolerance Rule",
                "body": "Always check under D65 and TL84 lightbox before couriering.",
                "pinned": True,
            },
            headers=owner_h,
        )
        assert n_brand.status_code == 200, n_brand.text

        n_po = client.post(
            "/api/ops/notes",
            json={
                "scope_type": "po",
                "scope_key": str(ww_style["po_id"]),
                "note_kind": "meeting_summary",
                "title": "CEO Review Meeting Notes",
                "body": "Air freight penalty applies if handover slips past 25 Jan.",
                "pinned": True,
            },
            headers=owner_h,
        )
        assert n_po.status_code == 200, n_po.text

        n_style_comment = client.post(
            "/api/ops/notes",
            json={
                "scope_type": "style",
                "scope_key": str(ww_style["id"]),
                "note_kind": "comment",
                "body": "Yarn cone lot verified at knitting floor.",
                "pinned": False,
            },
            headers=ravi_h,
        )
        assert n_style_comment.status_code == 200, n_style_comment.text

        # Merchandiser cannot delete CEO's pinned brand note (403)
        assert client.delete(f"/api/ops/notes/{n_brand.json()['id']}", headers=ravi_h).status_code == 403

        style_notes = client.get(
            f"/api/ops/notes?scope_type=style&scope_key={ww_style['id']}&include_inherited=true",
            headers=ravi_h,
        )
        assert style_notes.status_code == 200, style_notes.text
        bundle = style_notes.json()
        pinned_titles = {p["title"] for p in bundle["pinned_directives"]}
        assert "Woolworth Shade Tolerance Rule" in pinned_titles
        assert "CEO Review Meeting Notes" in pinned_titles
        assert any("Brand" in p["inherited_from"] for p in bundle["pinned_directives"])
        assert any("PO" in p["inherited_from"] for p in bundle["pinned_directives"])
        assert any("Yarn cone lot verified" in c["body"] for c in bundle["comments"])

        # 2. CEO Quick-Task Delegation -> Staff sees -> Marks Done -> CEO notified!
        qt = client.post(
            "/api/ops/tasks",
            json={
                "assigned_to_id": ravi["id"],
                "title": "Confirm BV Test Lab slot today",
                "instructions": "Call Bureau Veritas Tiruppur and confirm Friday morning slot.",
                "priority": "urgent",
                "due_in_hours": 4,
                "style_id": ww_style["id"],
            },
            headers=owner_h,
        )
        assert qt.status_code == 200, qt.text
        qt_id = qt.json()["id"]

        ravi_tasks = client.get("/api/ops/tasks", headers=ravi_h).json()["tasks"]
        assert any(t["id"] == qt_id for t in ravi_tasks)

        qt_done = client.patch(
            f"/api/ops/tasks/{qt_id}",
            json={"status": "done", "completion_note": "BV slot booked for 10:30 AM Friday."},
            headers=ravi_h,
        )
        assert qt_done.status_code == 200, qt_done.text
        assert qt_done.json()["status"] == "done"
        owner_notifs = client.get("/api/notifications", headers=owner_h).json()["logs"]
        assert any(n["event_type"] == "ceo_quick_task_done" for n in owner_notifs)

        # 3. Courier AWB Consignment Tracking + Waiting on Buyer/Lab Aging View
        target_cp = ww_detail["checkpoints"][1]
        trk_upd = client.post(
            f"/api/ops/checkpoints/{target_cp['id']}/tracking-update",
            json={"courier_awb": "DHL-99214488", "tracking_note": "Cleared Leipzig hub"},
            headers=ravi_h,
        )
        assert trk_upd.status_code == 200, trk_upd.text
        assert trk_upd.json()["courier"]["carrier"] == "DHL Express"

        trk_search = client.get("/api/ops/track-courier?q=DHL-99214488", headers=owner_h)
        assert trk_search.status_code == 200, trk_search.text
        trk_data = trk_search.json()
        assert trk_data["direct_lookup"]["carrier"] == "DHL Express"
        assert any(m["checkpoint_id"] == target_cp["id"] for m in trk_data["matched_dispatches"])

        waiting_res = client.get("/api/ops/waiting-external", headers=owner_h)
        assert waiting_res.status_code == 200, waiting_res.text
        w_items = waiting_res.json()["items"]
        if w_items:
            assert "whatsapp_draft" in w_items[0]
            assert "mailto_url" in w_items[0]

        # 4. Emergency Merchandiser Handover + Interactive Visual Classroom Sign-Off
        ho_res = client.post(
            "/api/ops/handovers",
            json={
                "from_user_id": ravi["id"],
                "to_user_id": kavitha["id"],
                "reason": "Sudden resignation before Woolworth shipment",
                "custom_steps": ["Call Sri Murugan Dyeing before 11 AM", "Confirm Woolworth Main Label trims"],
            },
            headers=owner_h,
        )
        assert ho_res.status_code == 200, ho_res.text
        ho = ho_res.json()
        assert ho["total_styles"] >= 1
        assert ho["status"] == "in_progress"
        assert len(ho["briefings"]) == ho["total_styles"]
        assert any("Call Sri Murugan Dyeing" in step for step in ho["briefings"][0]["first_24h_checklist"])

        # Incoming merchandiser Kavitha sees handover and signs off every style card
        kav_hos = client.get("/api/ops/handovers", headers=kavitha_h).json()["handovers"]
        assert any(h["id"] == ho["id"] for h in kav_hos)
        last_ack = None
        for sid in ho["style_ids"]:
            ack_r = client.post(f"/api/ops/handovers/{ho['id']}/acknowledge/{sid}", headers=kavitha_h)
            assert ack_r.status_code == 200, ack_r.text
            last_ack = ack_r.json()
        assert last_ack is not None and last_ack["status"] == "completed"
        owner_notifs_after_ho = client.get("/api/notifications", headers=owner_h).json()["logs"]
        assert any(n["event_type"] == "handover_completed" for n in owner_notifs_after_ho)

        # 5. Inline Vendor Category + Password Controls
        vc_res = client.post("/api/ops/vendor-categories", json={"category": "Mercerizing"}, headers=priya_h)
        assert vc_res.status_code == 200, vc_res.text
        assert "Mercerizing" in vc_res.json()["vendor_categories"]

        pw_res = client.post(
            "/api/ops/change-password",
            json={"current_password": "wintrack2026", "new_password": "newpass2026"},
            headers=ravi_h,
        )
        assert pw_res.status_code == 200, pw_res.text
        ravi_new_h = _login_headers(client, "ravi@wiintrackexports.com", "newpass2026")
        assert client.get("/api/auth/me", headers=ravi_new_h).status_code == 200

        # Manager Priya CANNOT reset staff password (403); CEO CAN
        assert client.post(
            f"/api/ops/reset-password/{ravi['id']}",
            json={"new_password": "wintrack2026"},
            headers=priya_h,
        ).status_code == 403
        assert client.post(
            f"/api/ops/reset-password/{ravi['id']}",
            json={"new_password": "wintrack2026"},
            headers=owner_h,
        ).status_code == 200

        # 6. Jarvis In-App Control Action Executors (CEO-only!)
        assert client.post(
            "/api/jarvis/actions/execute",
            json={"action_type": "pin_entity_note", "payload": {"scope_type": "brand", "scope_key": "KiK", "body": "Test"}},
            headers=priya_h,
        ).status_code == 403

        j_pin = client.post(
            "/api/jarvis/actions/execute",
            json={
                "action_type": "pin_entity_note",
                "payload": {
                    "scope_type": "brand",
                    "scope_key": ww_style["buyer_name"],
                    "note_kind": "meeting_summary",
                    "title": "Jarvis Pinned Board Note",
                    "body": "Double-check woven main label GSM on next dispatch.",
                    "pinned": True,
                },
            },
            headers=owner_h,
        )
        assert j_pin.status_code == 200 and j_pin.json()["ok"] is True

        j_task = client.post(
            "/api/jarvis/actions/execute",
            json={
                "action_type": "create_ceo_task",
                "payload": {
                    "assigned_to_id": kavitha["id"],
                    "title": "Jarvis delegated lab follow-up",
                    "instructions": "Chase SGS Tiruppur for wet crocking report.",
                    "priority": "urgent",
                    "due_in_hours": 3,
                },
            },
            headers=owner_h,
        )
        assert j_task.status_code == 200 and j_task.json()["ok"] is True

        # 6b. Chat-tagged Style Read Access + Staff/Manager Text-Only Assistant RBAC
        all_active = client.get("/api/styles?status=active&page_size=100", headers=owner_h).json()["styles"]
        kavitha_styles = [s for s in all_active if s["assigned_merchandiser_id"] == kavitha["id"]]
        assert len(kavitha_styles) >= 2
        tagged_st = kavitha_styles[0]
        untagged_st = kavitha_styles[1]
        # Before tagging, Ravi gets 403 on both of Kavitha's styles
        assert client.get(f"/api/styles/{tagged_st['id']}", headers=ravi_h).status_code == 403
        assert client.get(f"/api/styles/{untagged_st['id']}", headers=ravi_h).status_code == 403
        # Owner DMs Ravi and tags `tagged_st` asking "Report on this"
        dm_ch = client.post("/api/comms/dm", json={"target_user_id": ravi["id"]}, headers=owner_h).json()
        send_res = client.post(
            f"/api/comms/channels/{dm_ch['id']}/messages",
            json={"body": "Report on this", "linked_style_id": tagged_st["id"]},
            headers=owner_h,
        )
        assert send_res.status_code == 200
        # Now Ravi CAN open the tagged style (200 OK!) while untagged style remains 403!
        opened = client.get(f"/api/styles/{tagged_st['id']}", headers=ravi_h)
        assert opened.status_code == 200 and opened.json()["id"] == tagged_st["id"]
        assert client.get(f"/api/styles/{untagged_st['id']}", headers=ravi_h).status_code == 403

        # Staff & Manager Text-Only Assistant (/api/assistant/*) works cleanly while CEO Voice/Jarvis remains 403!
        # (Note: step 4 above handed Ravi's styles over to Kavitha, so Kavitha has >=2 active styles!)
        kavitha_sum = client.get("/api/assistant/summary", headers=kavitha_h)
        assert kavitha_sum.status_code == 200
        assert kavitha_sum.json()["role"] == "merchandiser"
        assert kavitha_sum.json()["assigned_styles"] >= 2
        ravi_sum = client.get("/api/assistant/summary", headers=ravi_h)
        assert ravi_sum.status_code == 200 and ravi_sum.json()["role"] == "merchandiser"
        priya_sum = client.get("/api/assistant/summary", headers=priya_h)
        assert priya_sum.status_code == 200 and priya_sum.json()["role"] == "manager"

        kav_chat = client.post(
            "/api/assistant/chat",
            json={"message": "What are my urgent overdue steps?"},
            headers=kavitha_h,
        )
        assert kav_chat.status_code == 200, kav_chat.text
        chat_data = kav_chat.json()
        assert chat_data["session_id"] > 0
        assert chat_data["message"]["role"] == "assistant"
        assert len(chat_data["message"]["content"]) > 10
        assert chat_data["message"]["proposed_actions"] == []

        kav_sessions = client.get("/api/assistant/sessions", headers=kavitha_h)
        assert kav_sessions.status_code == 200
        assert any(s["id"] == chat_data["session_id"] for s in kav_sessions.json()["sessions"])
        assert client.post(f"/api/assistant/sessions/{chat_data['session_id']}/close", headers=kavitha_h).status_code == 200
        assert client.get(f"/api/assistant/sessions/{chat_data['session_id']}", headers=kavitha_h).status_code == 200
        assert client.delete(f"/api/assistant/sessions/{chat_data['session_id']}", headers=kavitha_h).status_code == 200

        # CEO Voice TTS & CEO Jarvis remain strictly 403 Forbidden for staff & managers!
        assert client.post("/api/jarvis/speak", json={"text": "hello"}, headers=ravi_h).status_code == 403
        assert client.post("/api/jarvis/speak", json={"text": "hello"}, headers=priya_h).status_code == 403
        assert client.post("/api/jarvis/chat", json={"message": "hello"}, headers=ravi_h).status_code == 403

        # 7. Clear Demo Data (RBAC + Safety Phrase + Preserves Team & Vendors!)
        assert client.post(
            "/api/ops/clear-demo-data",
            json={"confirm_phrase": "CLEAR DEMO", "keep_vendors": True},
            headers=priya_h,
        ).status_code == 403
        assert client.post(
            "/api/ops/clear-demo-data",
            json={"confirm_phrase": "WRONG", "keep_vendors": True},
            headers=owner_h,
        ).status_code == 422

        clr = client.post(
            "/api/ops/clear-demo-data",
            json={"confirm_phrase": "CLEAR DEMO", "keep_vendors": True},
            headers=owner_h,
        )
        assert clr.status_code == 200, clr.text
        assert clr.json()["ok"] is True
        assert client.get("/api/styles?status=active", headers=owner_h).json()["total"] == 0
        assert len(client.get("/api/team", headers=owner_h).json()["users"]) >= 8
        assert len(client.get("/api/vendors", headers=owner_h).json()["vendors"]) >= 10

    shutil.rmtree(TMP_TEST_DIR, ignore_errors=True)
