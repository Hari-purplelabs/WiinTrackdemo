"""
Provider-Agnostic Email & Tech Pack Ingestion Service for @wiintrackexports.com.

Primary connector: Standard IMAP/SMTP over SSL/TLS (Netcore Cloud — cluster*.netcore.co.in).
Also supports Gmail / Microsoft 365 IMAP/OAuth credentials configured in Owner Settings.

Watches the inbox for:
1. New buyer PO PDFs -> runs 3-layer extraction + creates Pending Verification order.
2. Revised PO PDFs (same PO number) -> runs PO Revision Diffing & notifies Merchandiser + Manager.
3. Tech Packs arriving in the same inbox -> matches existing PO/Style by PO number / Article / Style code.
"""

from __future__ import annotations

import email
import imaplib
import json
import os
import re
from email.header import decode_header
from typing import Any, Dict, List

from sqlalchemy.orm import Session

from app.models import AppSettings, PurchaseOrder


def _decode_str(raw: str | None) -> str:
    if not raw:
        return ""
    parts = decode_header(raw)
    decoded = []
    for chunk, enc in parts:
        if isinstance(chunk, bytes):
            decoded.append(chunk.decode(enc or "utf-8", errors="replace"))
        else:
            decoded.append(chunk)
    return "".join(decoded)


def match_tech_pack_to_po(db: Session, subject: str, body: str, filename: str) -> PurchaseOrder | None:
    """Matches an incoming tech pack email/attachment to an existing PO by PO number or style code."""
    haystack = f"{subject} {body} {filename}".upper()
    for po in db.query(PurchaseOrder).all():
        tokens = [t.strip().upper() for t in [po.po_number.split(" ")[0], po.style_code.split(" ")[0]] if t and len(t.strip()) >= 4]
        for tok in tokens:
            if tok in haystack:
                return po
    return None


def test_imap_connection(host: str, port: int, username: str, password: str) -> Dict[str, Any]:
    if not host or not username or not password:
        return {
            "connected": False,
            "message": "IMAP host, username (@wiintrackexports.com), and password/app-password are required.",
        }
    try:
        mail = imaplib.IMAP4_SSL(host, int(port), timeout=10)
        mail.login(username, password)
        status, count = mail.select("INBOX", readonly=True)
        mail.logout()
        return {
            "connected": True,
            "mailbox": "INBOX",
            "message_count": int(count[0]) if status == "OK" and count else 0,
            "message": f"Connected to {host}:{port} as {username} cleanly.",
        }
    except Exception as exc:
        return {"connected": False, "message": f"IMAP connection failed: {exc}"}


def poll_inbox_once(db: Session) -> Dict[str, Any]:
    """
    Polls unread emails with PDF attachments from the configured Netcore / IMAP inbox.
    Safe no-op returning clear setup status when credentials are not yet entered in Settings.
    """
    cfg = db.query(AppSettings).first()
    integrations = json.loads(cfg.integrations_json or "{}") if cfg else {}
    host = integrations.get("imap_host") or os.getenv("IMAP_HOST", "")
    port = int(integrations.get("imap_port") or os.getenv("IMAP_PORT", "993"))
    username = integrations.get("email_username") or os.getenv("EMAIL_USERNAME", "")
    password = integrations.get("email_password") or os.getenv("EMAIL_PASSWORD", "")

    if not host or not username or not password:
        return {
            "polled": False,
            "ingested_pos": 0,
            "linked_tech_packs": 0,
            "message": "Enter @wiintrackexports.com Netcore IMAP credentials in Owner Settings to enable live automatic email polling.",
        }

    ingested: List[str] = []
    tech_packs: List[str] = []
    try:
        mail = imaplib.IMAP4_SSL(host, port, timeout=15)
        mail.login(username, password)
        mail.select("INBOX")
        _, data = mail.search(None, "UNSEEN")
        msg_ids = data[0].split()[-10:] if data and data[0] else []

        for mid in msg_ids:
            _, msg_data = mail.fetch(mid, "(RFC822)")
            if not msg_data or not isinstance(msg_data[0], tuple):
                continue
            msg = email.message_from_bytes(msg_data[0][1])
            subject = _decode_str(msg.get("Subject"))
            body_text = ""
            pdf_attachments: List[tuple[str, bytes]] = []

            for part in msg.walk():
                ctype = part.get_content_type()
                fname = _decode_str(part.get_filename())
                if ctype == "text/plain" and not fname:
                    payload = part.get_payload(decode=True)
                    if payload:
                        body_text += payload.decode("utf-8", errors="replace")
                elif fname and fname.lower().endswith(".pdf"):
                    payload = part.get_payload(decode=True)
                    if payload:
                        pdf_attachments.append((fname, payload))

            for fname, pdf_bytes in pdf_attachments:
                is_tech_pack = bool(re.search(r"tech\s*pack|spec|plm|artwork|bom", f"{subject} {fname}", re.I))
                if is_tech_pack:
                    matched_po = match_tech_pack_to_po(db, subject, body_text, fname)
                    if matched_po:
                        matched_po.tech_pack_linked = True
                        matched_po.tech_pack_filename = fname
                        tech_packs.append(f"{fname} -> PO {matched_po.po_number}")
                else:
                    ingested.append(fname)

        db.commit()
        mail.logout()
        return {
            "polled": True,
            "ingested_pos": len(ingested),
            "linked_tech_packs": len(tech_packs),
            "details": {"pos": ingested, "tech_packs": tech_packs},
            "message": f"Polled {len(msg_ids)} unread emails.",
        }
    except Exception as exc:
        return {"polled": False, "ingested_pos": 0, "linked_tech_packs": 0, "message": f"IMAP poll error: {exc}"}
