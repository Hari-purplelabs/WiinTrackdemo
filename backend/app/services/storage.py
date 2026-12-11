"""
Pluggable Media Storage Adapter: Local Disk (dev) + Cloudflare R2 / S3-Compatible Cloud Storage (prod).

Supports:
- Cloudflare R2 (set STORAGE_MODE=r2, R2_ACCOUNT_ID, R2_BUCKET_NAME, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY,
  and optionally R2_PUBLIC_URL — if R2_PUBLIC_URL is omitted, files serve cleanly via /media/r2/{key}!).
- Any S3-compatible endpoint (e.g. Supabase Storage S3) via S3_ENDPOINT_URL.
- Seamless read/cache support (`has_stored_file`, `read_stored_file_bytes`) so PDF downloads, Vision OCR
  side-by-side page rendering, and re-scans work identically on both local disk and Cloudflare R2!
"""

from __future__ import annotations

import hashlib
import mimetypes
import os
import uuid
from functools import lru_cache
from pathlib import Path
from typing import Optional, Tuple

from app.config import PHOTOS_DIR, TECH_PACKS_DIR, UPLOADS_DIR, settings

R2_CACHE_DIR = UPLOADS_DIR / "_r2_cache"
R2_CACHE_DIR.mkdir(parents=True, exist_ok=True)


def _safe_filename(name: str) -> str:
    cleaned = "".join(c if c.isalnum() or c in ("-", "_", ".") else "_" for c in (name or "file"))
    return cleaned[-120:] if len(cleaned) > 120 else cleaned


def _r2_endpoint_url() -> str:
    explicit = (os.getenv("S3_ENDPOINT_URL") or os.getenv("R2_ENDPOINT_URL") or "").strip()
    if explicit:
        return explicit.rstrip("/")
    account_id = (os.getenv("R2_ACCOUNT_ID") or "").strip()
    return f"https://{account_id}.r2.cloudflarestorage.com" if account_id else ""


def is_cloud_storage_active() -> bool:
    mode = (os.getenv("STORAGE_MODE") or settings.storage_mode or "local").strip().lower()
    if mode not in ("r2", "s3"):
        return False
    bucket = (os.getenv("R2_BUCKET_NAME") or os.getenv("S3_BUCKET_NAME") or "").strip()
    key_id = (os.getenv("R2_ACCESS_KEY_ID") or os.getenv("S3_ACCESS_KEY_ID") or "").strip()
    secret = (os.getenv("R2_SECRET_ACCESS_KEY") or os.getenv("S3_SECRET_ACCESS_KEY") or "").strip()
    return bool(bucket and key_id and secret and _r2_endpoint_url())


def storage_backend_status() -> dict:
    active = is_cloud_storage_active()
    bucket = (os.getenv("R2_BUCKET_NAME") or os.getenv("S3_BUCKET_NAME") or "").strip()
    pub = (os.getenv("R2_PUBLIC_URL") or "").strip()
    return {
        "mode": "r2" if active else "local",
        "bucket": bucket if active else "",
        "public_cdn": bool(pub) if active else False,
    }


def _r2_bucket_name() -> str:
    return (os.getenv("R2_BUCKET_NAME") or os.getenv("S3_BUCKET_NAME") or "").strip()


@lru_cache(maxsize=4)
def _get_s3_client(endpoint: str, access_key: str, secret_key: str, region: str):
    import boto3  # type: ignore

    return boto3.client(
        "s3",
        endpoint_url=endpoint,
        aws_access_key_id=access_key,
        aws_secret_access_key=secret_key,
        region_name=region,
    )


def _client():
    endpoint = _r2_endpoint_url()
    access_key = (os.getenv("R2_ACCESS_KEY_ID") or os.getenv("S3_ACCESS_KEY_ID") or "").strip()
    secret_key = (os.getenv("R2_SECRET_ACCESS_KEY") or os.getenv("S3_SECRET_ACCESS_KEY") or "").strip()
    region = (os.getenv("R2_REGION") or os.getenv("S3_REGION") or "auto").strip()
    return _get_s3_client(endpoint, access_key, secret_key, region)


def _upload_to_r2(data: bytes, key: str, content_type: str) -> str:
    bucket = _r2_bucket_name()
    public_base = (os.getenv("R2_PUBLIC_URL") or "").strip().rstrip("/")
    _client().put_object(Bucket=bucket, Key=key, Body=data, ContentType=content_type or "application/octet-stream")
    if public_base:
        return f"{public_base}/{key}"
    # Private bucket fallback: served seamlessly by FastAPI /media/r2/{key} with caching!
    return f"/media/r2/{key}"


def read_r2_object(key: str) -> Tuple[bytes, str]:
    """Fetches an object directly from Cloudflare R2 / S3 by object key (used by /media/r2 proxy)."""
    clean_key = (key or "").lstrip("/")
    if not clean_key or ".." in clean_key:
        raise FileNotFoundError("Invalid storage key")
    if not is_cloud_storage_active():
        raise FileNotFoundError("Cloud storage is not configured")
    resp = _client().get_object(Bucket=_r2_bucket_name(), Key=clean_key)
    data = resp["Body"].read()
    ctype = resp.get("ContentType") or mimetypes.guess_type(clean_key)[0] or "application/octet-stream"
    return data, ctype


def has_stored_file(stored_path: Optional[str]) -> bool:
    """Checks whether a stored PO/Tech Pack path exists (either on local disk or in Cloudflare R2)."""
    p = (stored_path or "").strip()
    if not p:
        return False
    if p.startswith("r2://"):
        return is_cloud_storage_active()
    return Path(p).is_file()


def read_stored_file_bytes(stored_path: Optional[str]) -> Optional[bytes]:
    """Reads bytes from local disk OR Cloudflare R2 (with local tmp cache so multi-page PDF rendering is instant)."""
    p = (stored_path or "").strip()
    if not p:
        return None
    if p.startswith("r2://"):
        key = p[len("r2://") :].lstrip("/")
        cache_name = hashlib.sha256(key.encode("utf-8")).hexdigest()[:24] + "_" + _safe_filename(Path(key).name)
        cache_file = R2_CACHE_DIR / cache_name
        if cache_file.is_file():
            return cache_file.read_bytes()
        try:
            data, _ = read_r2_object(key)
            try:
                cache_file.write_bytes(data)
            except Exception:
                pass
            return data
        except Exception:
            return None
    local_p = Path(p)
    return local_p.read_bytes() if local_p.is_file() else None


def save_uploaded_pdf(file_bytes: bytes, original_filename: str) -> Tuple[str, str]:
    safe_name = _safe_filename(original_filename)
    key = f"{uuid.uuid4().hex[:10]}_{safe_name}"
    if is_cloud_storage_active():
        obj_key = f"pos/{key}"
        url = _upload_to_r2(file_bytes, obj_key, "application/pdf")
        # Also warm local cache immediately so first page render is instantaneous
        try:
            cache_name = hashlib.sha256(obj_key.encode("utf-8")).hexdigest()[:24] + "_" + safe_name
            (R2_CACHE_DIR / cache_name).write_bytes(file_bytes)
        except Exception:
            pass
        return f"r2://{obj_key}", url
    dest = UPLOADS_DIR / key
    dest.write_bytes(file_bytes)
    return str(dest), f"/media/uploads/{key}"


def save_tech_pack(file_bytes: bytes, original_filename: str, mime_type: str = "application/pdf") -> Tuple[str, str]:
    safe_name = _safe_filename(original_filename)
    key = f"{uuid.uuid4().hex[:10]}_{safe_name}"
    if is_cloud_storage_active():
        obj_key = f"tech_packs/{key}"
        url = _upload_to_r2(file_bytes, obj_key, mime_type)
        return f"r2://{obj_key}", url
    dest = TECH_PACKS_DIR / key
    dest.write_bytes(file_bytes)
    return str(dest), f"/media/tech_packs/{key}"


def save_checkpoint_photo(photo_bytes: bytes, original_filename: str, mime_type: str = "image/jpeg") -> Tuple[str, str]:
    safe_name = _safe_filename(original_filename)
    key = f"{uuid.uuid4().hex[:12]}_{safe_name}"
    if is_cloud_storage_active():
        obj_key = f"photos/{key}"
        url = _upload_to_r2(photo_bytes, obj_key, mime_type)
        return f"r2://{obj_key}", url
    dest = PHOTOS_DIR / key
    dest.write_bytes(photo_bytes)
    return str(dest), f"/media/photos/{key}"


def read_media_url_bytes(public_url: Optional[str]) -> Optional[bytes]:
    """Resolves a stored /media/r2/... or /media/photos/... URL back to raw image bytes (cached locally)."""
    url = (public_url or "").strip()
    if not url:
        return None
    if url.startswith("/media/r2/"):
        key = url[len("/media/r2/") :].lstrip("/")
        return read_stored_file_bytes(f"r2://{key}")
    if url.startswith("/media/photos/"):
        fname = url[len("/media/photos/") :].lstrip("/")
        if ".." in fname:
            return None
        p = PHOTOS_DIR / fname
        return p.read_bytes() if p.is_file() else None
    return None
