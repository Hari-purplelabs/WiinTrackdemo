"""
Background Async Operations Scheduler.

Runs continuously inside FastAPI's lifespan (every 5 minutes by default):
1. Automatic escalation sweep (1h Push / 2h WhatsApp / 6h Manager Escalation / 7h Voice Call / 24h Silent Risk / 48h Buyer Follow-up)
2. Automatic Netcore IMAP inbox polling (when IMAP credentials are configured)
3. Automatic 08:30 IST Owner Morning Brief digest (once per day)
"""

from __future__ import annotations

import asyncio
import json
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, Optional

from app.config import settings
from app.database import SessionLocal
from app.models import AppSettings, Style, User
from app.services.email_watcher import poll_inbox_once
from app.services.escalation_engine import notify_daily_briefs, run_escalation_sweep
from app.services.jarvis_engine import send_due_meeting_reminders

IST = timezone(timedelta(hours=5, minutes=30))


class BackgroundScheduler:
    def __init__(self) -> None:
        self._task: Optional[asyncio.Task] = None
        self._running: bool = False
        self.last_tick_at: Optional[str] = None
        self.last_sweep_triggered: int = 0
        self.last_inbox_checked_at: Optional[str] = None
        self.last_morning_brief_date: Optional[str] = None
        self.last_error: Optional[str] = None
        self.ticks_completed: int = 0

    def start(self) -> None:
        if self._task is None or self._task.done():
            self._running = True
            self._task = asyncio.create_task(self._loop())

    async def stop(self) -> None:
        self._running = False
        if self._task and not self._task.done():
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass

    def status(self) -> Dict[str, Any]:
        return {
            "running": self._running and (self._task is not None and not self._task.done()),
            "interval_seconds": settings.scheduler_interval_seconds,
            "ticks_completed": self.ticks_completed,
            "last_tick_at": self.last_tick_at,
            "last_sweep_triggered": self.last_sweep_triggered,
            "last_inbox_checked_at": self.last_inbox_checked_at,
            "last_morning_brief_date": self.last_morning_brief_date,
            "last_error": self.last_error,
        }

    def run_single_tick_sync(self) -> Dict[str, Any]:
        db = SessionLocal()
        try:
            cfg = db.query(AppSettings).first()
            if cfg and not cfg.scheduler_enabled:
                return {"skipped": True, "reason": "scheduler_disabled"}

            sweep = run_escalation_sweep(db)
            self.last_sweep_triggered = int(sweep.get("triggered", 0))
            send_due_meeting_reminders(db)

            # Poll Netcore IMAP if credentials exist
            if cfg:
                integ = json.loads(cfg.integrations_json or "{}")
                if integ.get("imap_host") and integ.get("email_username") and integ.get("email_password"):
                    poll_inbox_once(db)
                    self.last_inbox_checked_at = datetime.now(timezone.utc).isoformat()

                # Morning Briefs at configured IST time (default 08:30) — DB-deduplicated per IST day (Owner + each Merchandiser!)
                now_ist = datetime.now(IST)
                today_str = now_ist.strftime("%Y-%m-%d")
                target_hm = (cfg.morning_brief_time or "08:30").strip()
                if now_ist.strftime("%H:%M") >= target_hm and self.last_morning_brief_date != today_str:
                    notify_daily_briefs(db, now_ist)
                    self.last_morning_brief_date = today_str

            self.ticks_completed += 1
            self.last_tick_at = datetime.now(timezone.utc).isoformat()
            self.last_error = None
            return {"ok": True, "sweep_triggered": self.last_sweep_triggered}
        except Exception as exc:
            self.last_error = str(exc)
            return {"ok": False, "error": str(exc)}
        finally:
            db.close()

    async def _loop(self) -> None:
        # Initial brief delay so server boots immediately
        await asyncio.sleep(3)
        while self._running:
            await asyncio.to_thread(self.run_single_tick_sync)
            await asyncio.sleep(max(30, settings.scheduler_interval_seconds))


scheduler = BackgroundScheduler()
