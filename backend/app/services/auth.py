"""
Authentication & Role-Based Access Control (RBAC) Service.

Uses PBKDF2-HMAC-SHA256 for password hashing and standard HS256 JWTs for stateless
session verification across Web, iOS Home-Screen PWA, and Android Capacitor APK.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import secrets
import time
from typing import Any, Dict, Optional

from fastapi import Depends, HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy.orm import Session

from app.config import settings
from app.database import get_db
from app.models import User

bearer_scheme = HTTPBearer(auto_error=False)


def _b64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _b64url_decode(segment: str) -> bytes:
    pad = "=" * (-len(segment) % 4)
    return base64.urlsafe_b64decode(segment + pad)


def hash_password(password: str) -> str:
    salt = secrets.token_hex(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), 120_000)
    return f"pbkdf2_sha256$120000${salt}${dk.hex()}"


def verify_password(password: str, stored_hash: str) -> bool:
    if not stored_hash or "$" not in stored_hash:
        return False
    try:
        algo, iters_s, salt, expected_hex = stored_hash.split("$", 3)
        if algo != "pbkdf2_sha256":
            return False
        dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), int(iters_s))
        return hmac.compare_digest(dk.hex(), expected_hex)
    except Exception:
        return False


def create_access_token(user: User) -> str:
    now = int(time.time())
    exp = now + settings.auth_token_expire_hours * 3600
    header = {"alg": "HS256", "typ": "JWT"}
    payload = {
        "sub": str(user.id),
        "email": user.email,
        "role": user.role,
        "name": user.name,
        "iat": now,
        "exp": exp,
    }
    h_b64 = _b64url_encode(json.dumps(header, separators=(",", ":")).encode("utf-8"))
    p_b64 = _b64url_encode(json.dumps(payload, separators=(",", ":")).encode("utf-8"))
    signing_input = f"{h_b64}.{p_b64}".encode("ascii")
    sig = hmac.new(settings.auth_secret_key.encode("utf-8"), signing_input, hashlib.sha256).digest()
    return f"{h_b64}.{p_b64}.{_b64url_encode(sig)}"


def decode_access_token(token: str) -> Optional[Dict[str, Any]]:
    try:
        parts = token.split(".")
        if len(parts) != 3:
            return None
        h_b64, p_b64, s_b64 = parts
        signing_input = f"{h_b64}.{p_b64}".encode("ascii")
        expected = hmac.new(settings.auth_secret_key.encode("utf-8"), signing_input, hashlib.sha256).digest()
        actual = _b64url_decode(s_b64)
        if not hmac.compare_digest(expected, actual):
            return None
        payload = json.loads(_b64url_decode(p_b64).decode("utf-8"))
        if int(payload.get("exp", 0)) < int(time.time()):
            return None
        return payload
    except Exception:
        return None


def _extract_token(
    request: Request,
    credentials: Optional[HTTPAuthorizationCredentials],
) -> Optional[str]:
    if credentials and credentials.credentials:
        return credentials.credentials
    # Also support ?token=... for file downloads (Excel / CSV / printable staff scorecard)
    q_tok = request.query_params.get("token")
    if q_tok:
        return q_tok
    return None


def get_current_user(
    request: Request,
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(bearer_scheme),
    db: Session = Depends(get_db),
) -> User:
    token = _extract_token(request, credentials)
    if not token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication required. Please sign in.",
        )
    payload = decode_access_token(token)
    if not payload:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired session token. Please sign in again.",
        )
    try:
        uid = int(payload["sub"])
    except (KeyError, ValueError):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Malformed session token.")
    user = db.query(User).filter(User.id == uid, User.active == True).first()
    if not user:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Account is inactive or not found.")
    return user


def require_owner(user: User = Depends(get_current_user)) -> User:
    if user.role != "owner":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Owner permission required for this action.",
        )
    return user


def require_manager_or_owner(user: User = Depends(get_current_user)) -> User:
    if user.role not in ("owner", "manager"):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Manager or Owner permission required for this action.",
        )
    return user


def get_manager_subordinate_ids(db: Session, manager_id: int) -> set[int]:
    """Returns IDs of all merchandisers/staff reporting directly to this manager."""
    rows = db.query(User.id).filter(User.manager_id == manager_id).all()
    return {r[0] for r in rows}


def get_accessible_user_ids(db: Session, user: User) -> Optional[set[int]]:
    """
    Returns None for Owner (full factory visibility),
    {manager.id} | direct reports for Manager,
    {merchandiser.id} for Merchandiser.
    """
    if user.role == "owner":
        return None
    if user.role == "manager":
        return {user.id} | get_manager_subordinate_ids(db, user.id)
    return {user.id}


def get_accessible_style_ids(db: Session, user: User) -> Optional[set[int]]:
    """
    Strict 3-Tier Role-Based Data Scoping:
    - Owner (CEO): None (sees ALL active/pending/completed styles across the factory).
    - Manager: ONLY styles assigned to them or to their direct-report merchandisers (excluding pending CEO-only POs).
    - Merchandiser: ONLY styles assigned to them (or actively covered by them while a colleague is on leave).
    """
    if user.role == "owner":
        return None

    from datetime import datetime, timezone
    from app.models import PurchaseOrder, Style

    now = datetime.now(timezone.utc)
    rows = (
        db.query(
            Style.id,
            Style.status,
            Style.assigned_manager_id,
            Style.assigned_merchandiser_id,
            PurchaseOrder.status,
            PurchaseOrder.assigned_manager_id,
            PurchaseOrder.assigned_merchandiser_id,
        )
        .join(PurchaseOrder, Style.po_id == PurchaseOrder.id)
        .filter(Style.deleted_at.is_(None), PurchaseOrder.deleted_at.is_(None))
        .all()
    )

    if user.role == "manager":
        sub_ids = get_manager_subordinate_ids(db, user.id)
        allowed: set[int] = set()
        for sid, st_status, st_mgr, st_merch, po_status, po_mgr, po_merch in rows:
            # Pending New POs belong strictly to the CEO's approval queue
            if po_status == "pending_verification" or st_status == "pending_verification":
                continue
            if st_mgr == user.id or (st_merch is not None and st_merch in sub_ids):
                allowed.add(sid)
            elif st_mgr is None and st_merch is None and po_mgr == user.id:
                allowed.add(sid)
        return allowed

    # Merchandiser: own assigned styles + styles covered on active leave
    all_users = {u.id: u for u in db.query(User).all()}
    covered_orig_ids: set[int] = set()
    for u in all_users.values():
        if u.cover_user_id == user.id and u.on_leave_until:
            le = u.on_leave_until if u.on_leave_until.tzinfo else u.on_leave_until.replace(tzinfo=timezone.utc)
            if le > now:
                covered_orig_ids.add(u.id)

    allowed_m: set[int] = set()
    for sid, st_status, st_mgr, st_merch, po_status, po_mgr, po_merch in rows:
        if po_status == "pending_verification" or st_status == "pending_verification":
            continue
        eff_merch = st_merch if st_merch is not None else po_merch
        if eff_merch == user.id or (eff_merch in covered_orig_ids):
            allowed_m.add(sid)
    return allowed_m


def ensure_style_access(db: Session, user: User, style_id: int) -> None:
    allowed = get_accessible_style_ids(db, user)
    if allowed is not None and style_id not in allowed:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You do not have access to this style (assigned to another team).",
        )


def ensure_user_access(db: Session, user: User, target_user_id: int) -> None:
    allowed = get_accessible_user_ids(db, user)
    if allowed is not None and target_user_id not in allowed:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You can only view performance or manage members within your own team.",
        )
