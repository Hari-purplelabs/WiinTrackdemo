from __future__ import annotations

from contextlib import asynccontextmanager

import fitz
from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response
from fastapi.staticfiles import StaticFiles

# Cap PyMuPDF's global C pixmap/image cache to 16 MB (down from 256 MB default!)
# so 512 MB cloud containers (e.g. Render Free) never OOM during multi-page tech pack parsing.
try:
    fitz.TOOLS.store_maxsize = 16 * 1024 * 1024
except Exception:
    pass

from app.config import PHOTOS_DIR, TECH_PACKS_DIR, UPLOADS_DIR, settings
from app.database import Base, SessionLocal, database_engine_kind, engine, ensure_schema_columns
from app.services.storage import read_r2_object, storage_backend_status
from app.routers import (
    auth as auth_router,
    checkpoints,
    comms as comms_router,
    dashboard,
    exports,
    jarvis as jarvis_router,
    notifications,
    orders,
    settings as settings_router,
    styles,
    team,
    vendors,
    workspace_ops,
)
from app.seed import migrate_missing_local_media_to_cloud, seed_database
from app.services.auth import get_current_user
from app.services.scheduler import scheduler


@asynccontextmanager
async def lifespan(app: FastAPI):
    Base.metadata.create_all(bind=engine)
    ensure_schema_columns()
    db = SessionLocal()
    try:
        seed_database(db)
        try:
            migrate_missing_local_media_to_cloud(db)
        except Exception as _mig_exc:
            print(f"[startup] R2 media backfill skipped: {_mig_exc}")
        from app.models import AppSettings
        from app.routers.settings import sync_gemini_override_from_cfg

        cfg = db.query(AppSettings).first()
        if cfg:
            sync_gemini_override_from_cfg(cfg)
    finally:
        db.close()
    scheduler.start()
    try:
        yield
    finally:
        await scheduler.stop()


app = FastAPI(
    title=settings.app_name,
    version="3.1.0",
    description="Wiintrack Exports — Production Pre-Production & Sample Approval Platform",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.exception_handler(Exception)
async def unhandled_exception_handler(request: Request, exc: Exception):
    origin = request.headers.get("origin") or "*"
    headers = {
        "Access-Control-Allow-Origin": origin,
        "Access-Control-Allow-Credentials": "true",
    }
    return JSONResponse(
        status_code=500,
        content={"detail": f"Server error while processing request ({type(exc).__name__}): {exc}"},
        headers=headers,
    )

app.mount("/media/photos", StaticFiles(directory=str(PHOTOS_DIR)), name="photos")
app.mount("/media/uploads", StaticFiles(directory=str(UPLOADS_DIR)), name="uploads")
app.mount("/media/tech_packs", StaticFiles(directory=str(TECH_PACKS_DIR)), name="tech_packs")


@app.get("/media/r2/{key:path}")
def serve_r2_media(key: str):
    """Serves proof photos, garment thumbnails & tech packs stored in private Cloudflare R2 / S3 buckets."""
    try:
        data, ctype = read_r2_object(key)
    except Exception:
        raise HTTPException(status_code=404, detail="Media object not found")
    return Response(
        content=data,
        media_type=ctype,
        headers={"Cache-Control": "public, max-age=86400"},
    )

app.include_router(auth_router.router)
app.include_router(styles.router)
app.include_router(vendors.router)
app.include_router(dashboard.router)
app.include_router(orders.router)
app.include_router(checkpoints.router)
app.include_router(team.router)
app.include_router(notifications.router)
app.include_router(settings_router.router)
app.include_router(exports.router)
app.include_router(jarvis_router.router)
app.include_router(jarvis_router.staff_assistant_router)
app.include_router(workspace_ops.router)
app.include_router(comms_router.router)


@app.get("/api/health")
def health():
    return {
        "status": "ok",
        "version": "3.2.0",
        "app": settings.app_name,
        "company": settings.company_name,
        "database": database_engine_kind(),
        "storage": storage_backend_status(),
        "scheduler": scheduler.status(),
    }


@app.get("/api/system/scheduler-status")
def scheduler_status(current_user=Depends(get_current_user)):
    return scheduler.status()
