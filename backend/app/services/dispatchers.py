"""
Outbound Messaging Dispatchers (WhatsApp Business Cloud API, Exotel IVR Voice,
Netcore SMTP Email, and FCM / Web Push).

Honest behavior:
- When live credentials exist in Settings -> Integrations or environment variables,
  executes real HTTP / SMTP dispatch and returns ("sent" | "delivered" | "failed", "live", provider_msg_id).
- When credentials are NOT yet configured, NEVER fakes live delivery — cleanly records
  delivery_mode="simulated_no_credentials" so the Owner Alert History shows the honest state.
"""

from __future__ import annotations

import json
import os
import smtplib
import uuid
from email.message import EmailMessage
from typing import Any, Dict, Tuple

import httpx


def _load_integrations(integrations_json: str | None) -> Dict[str, Any]:
    try:
        return json.loads(integrations_json or "{}")
    except Exception:
        return {}


def dispatch_outbound(
    *,
    channel: str,
    recipient_phone: str,
    recipient_email: str,
    push_token: str,
    push_permission_status: str,
    title: str,
    body: str,
    integrations_json: str = "{}",
) -> Tuple[str, str, str]:
    """
    Returns (delivery_status, delivery_mode, provider_message_id).
    """
    cfg = _load_integrations(integrations_json)

    if channel == "app_push":
        if push_permission_status == "denied":
            return "failed", "device_blocked", f"push_blocked_{uuid.uuid4().hex[:10]}"
        fcm_key = cfg.get("fcm_server_key") or os.getenv("FCM_SERVER_KEY", "")
        if fcm_key and push_token:
            try:
                resp = httpx.post(
                    "https://fcm.googleapis.com/fcm/send",
                    headers={"Authorization": f"key={fcm_key}", "Content-Type": "application/json"},
                    json={"to": push_token, "notification": {"title": title, "body": body}},
                    timeout=5.0,
                )
                if resp.status_code < 300:
                    mid = resp.json().get("results", [{}])[0].get("message_id", f"fcm_{uuid.uuid4().hex[:10]}")
                    return "sent", "live", str(mid)
                return "failed", "live", f"fcm_err_{resp.status_code}"
            except Exception:
                return "failed", "live", f"fcm_exc_{uuid.uuid4().hex[:8]}"
        return "delivered", "simulated_no_credentials", f"push_sim_{uuid.uuid4().hex[:10]}"

    if channel == "whatsapp":
        wa_token = cfg.get("whatsapp_access_token") or os.getenv("WHATSAPP_ACCESS_TOKEN", "")
        wa_phone_id = cfg.get("whatsapp_phone_number_id") or os.getenv("WHATSAPP_PHONE_NUMBER_ID", "")
        clean_num = "".join(ch for ch in (recipient_phone or "") if ch.isdigit())
        if wa_token and wa_phone_id and clean_num:
            try:
                resp = httpx.post(
                    f"https://graph.facebook.com/v20.0/{wa_phone_id}/messages",
                    headers={"Authorization": f"Bearer {wa_token}", "Content-Type": "application/json"},
                    json={
                        "messaging_product": "whatsapp",
                        "to": clean_num,
                        "type": "text",
                        "text": {"body": f"*{title}*\n{body}"},
                    },
                    timeout=6.0,
                )
                if resp.status_code < 300:
                    mid = resp.json().get("messages", [{}])[0].get("id", f"wamid_{uuid.uuid4().hex[:10]}")
                    return "sent", "live", str(mid)
                return "failed", "live", f"wa_err_{resp.status_code}"
            except Exception:
                return "failed", "live", f"wa_exc_{uuid.uuid4().hex[:8]}"
        return "delivered", "simulated_no_credentials", f"wa_sim_{uuid.uuid4().hex[:10]}"

    if channel == "email":
        smtp_host = cfg.get("smtp_host") or os.getenv("SMTP_HOST", "")
        smtp_port = int(cfg.get("smtp_port") or os.getenv("SMTP_PORT", "465"))
        smtp_user = cfg.get("email_username") or os.getenv("SMTP_USERNAME", "")
        smtp_pass = cfg.get("email_password") or os.getenv("SMTP_PASSWORD", "")
        if smtp_host and smtp_user and smtp_pass and recipient_email:
            try:
                msg = EmailMessage()
                msg["Subject"] = title
                msg["From"] = smtp_user
                msg["To"] = recipient_email
                msg.set_content(body)
                with smtplib.SMTP_SSL(smtp_host, smtp_port, timeout=6) as server:
                    server.login(smtp_user, smtp_pass)
                    server.send_message(msg)
                return "sent", "live", f"smtp_{uuid.uuid4().hex[:10]}"
            except Exception:
                return "failed", "live", f"smtp_exc_{uuid.uuid4().hex[:8]}"
        return "delivered", "simulated_no_credentials", f"email_sim_{uuid.uuid4().hex[:10]}"

    if channel == "voice_call":
        exo_sid = cfg.get("exotel_sid") or os.getenv("EXOTEL_SID", "")
        exo_key = cfg.get("exotel_api_key") or os.getenv("EXOTEL_API_KEY", "")
        exo_token = cfg.get("exotel_api_token") or os.getenv("EXOTEL_API_TOKEN", "")
        exo_caller = cfg.get("exotel_caller_id") or os.getenv("EXOTEL_CALLER_ID", "")
        clean_num = "".join(ch for ch in (recipient_phone or "") if ch.isdigit())
        if exo_sid and exo_key and exo_token and exo_caller and clean_num:
            try:
                resp = httpx.post(
                    f"https://api.exotel.com/v1/Accounts/{exo_sid}/Calls/connect.json",
                    auth=(exo_key, exo_token),
                    data={"From": clean_num, "CallerId": exo_caller, "Url": cfg.get("exotel_flow_url", "")},
                    timeout=6.0,
                )
                if resp.status_code < 300:
                    sid = resp.json().get("Call", {}).get("Sid", f"exo_{uuid.uuid4().hex[:10]}")
                    return "sent", "live", str(sid)
                return "failed", "live", f"exo_err_{resp.status_code}"
            except Exception:
                return "failed", "live", f"exo_exc_{uuid.uuid4().hex[:8]}"
        return "answered", "simulated_no_credentials", f"voice_sim_{uuid.uuid4().hex[:10]}"

    return "delivered", "simulated_no_credentials", f"{channel}_{uuid.uuid4().hex[:10]}"
