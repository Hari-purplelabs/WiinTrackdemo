"""
Pluggable Media Storage Adapter: Local Disk (dev) + Cloudflare R2 S3-compatible (prod).
"""

from __future__ import annotations

import os
import uuid
from typing import Tuple

from app.config import PHOTOS_DIR, TECH_PACKS_DIR, UPLOADS_DIR, settings


def _safe_filename(name: str) -> str:
    return "".join(c if c.isalnum() or c in ("-", "_", ".") else "_" for c in name)


def save_uploaded_pdf(file_bytes: bytes, original_filename: str) -> Tuple[str, str]:
    safe_name = _safe_filename(original_filename)
    key = f"{uuid.uuid4().hex[:10]}_{safe_name}"
    if settings.storage_mode == "r2" and os.getenv("R2_BUCKET_NAME"):
        url = _upload_to_r2(file_bytes, f"pos/{key}", "application/octet-stream")
        return f"r2://pos/{key}", url
    dest = UPLOADS_DIR / key
    dest.write_bytes(file_bytes)
    return str(dest), f"/media/uploads/{key}"


def save_tech_pack(file_bytes: bytes, original_filename: str, mime_type: str = "application/pdf") -> Tuple[str, str]:
    safe_name = _safe_filename(original_filename)
    key = f"{uuid.uuid4().hex[:10]}_{safe_name}"
    if settings.storage_mode == "r2" and os.getenv("R2_BUCKET_NAME"):
        url = _upload_to_r2(file_bytes, f"tech_packs/{key}", mime_type)
        return f"r2://tech_packs/{key}", url
    dest = TECH_PACKS_DIR / key
    dest.write_bytes(file_bytes)
    return str(dest), f"/media/tech_packs/{key}"


def save_checkpoint_photo(photo_bytes: bytes, original_filename: str, mime_type: str = "image/jpeg") -> Tuple[str, str]:
    safe_name = _safe_filename(original_filename)
    key = f"{uuid.uuid4().hex[:12]}_{safe_name}"
    if settings.storage_mode == "r2" and os.getenv("R2_BUCKET_NAME"):
        url = _upload_to_r2(photo_bytes, f"photos/{key}", mime_type)
        return f"r2://photos/{key}", url
    dest = PHOTOS_DIR / key
    dest.write_bytes(photo_bytes)
    return str(dest), f"/media/photos/{key}"


def _upload_to_r2(data: bytes, key: str, content_type: str) -> str:
    import boto3  # type: ignore

    account_id = os.getenv("R2_ACCOUNT_ID", "")
    bucket = os.getenv("R2_BUCKET_NAME", "")
    public_base = os.getenv("R2_PUBLIC_URL", "").rstrip("/")
    client = boto3.client(
        "s3",
        endpoint_url=f"https://{account_id}.r2.cloudflarestorage.com",
        aws_access_key_id=os.getenv("R2_ACCESS_KEY_ID", ""),
        aws_secret_access_key=os.getenv("R2_SECRET_ACCESS_KEY", ""),
        region_name="auto",
    )
    client.put_object(Bucket=bucket, Key=key, Body=data, ContentType=content_type)
    return f"{public_base}/{key}" if public_base else f"r2://{bucket}/{key}"
