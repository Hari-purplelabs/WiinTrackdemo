# Wintrack Ops — Wiinvel Exports Pre-Production & Sample Control (v1)

Unified operations platform for **Wiinvel Exports** (`@wiintrackexports.com`) tracking buyer POs from arrival through pre-production sampling and buyer approval.

## Architecture
- **Backend (`backend/`)**: FastAPI (Python) + SQLAlchemy (SQLite local dev → 1-line PostgreSQL in production) + PyMuPDF/pypdf **PDF Auto-Repair** + **3-Layer PO Extraction** (Deterministic buyer parsers + Gemini 4 Hydrogen structured JSON fallback + Math Cross-Checks & Penalty Radar) + **Dual Excel/Google Sheets Sync** + **Netcore IMAP Watcher** + **Immutable Notification Proof Ledger**.
- **Frontend (`frontend/`)**: Unified Next.js + Tailwind CSS serving:
  - **Owner Command Dashboard** (Web & iPhone Home-Screen PWA — \$0/yr Apple fee)
  - **Staff Mobile App** (Installable PWA + **Capacitor Native Android `.apk`** — \$0 Play Store fee)
- **Media Storage**: Local disk (`backend/storage/`) in dev → **Cloudflare R2** (10 GB free, \$0 egress) in production.

## Quick Start (Local Development)

### 1. Start Backend API (port 8000)
```powershell
cd E:\Wintrack\backend
python -m uvicorn app.main:app --reload --port 8000
```
On first startup, the backend automatically seeds **1 Owner + 3 Managers + 10 Merchandisers**, initializes Owner Settings (`1h Push / 2h WhatsApp / 6h Overdue WA+Email / 7h Voice Call`), and ingests all **3 real POs** from `E:\Wintrack\sample_pos\` (including auto-repairing the raw corrupted Woolworth Oracle Reports PDF).

### 2. Start Frontend App (port 3000)
```powershell
cd E:\Wintrack\frontend
npm.cmd run dev
```
Open `http://localhost:3000`.

### 3. Run Automated Tests
```powershell
cd E:\Wintrack\backend
python -m pytest -v
```

## Building the Free Direct-Install Android `.apk` (Capacitor)
1. Build the static frontend bundle for Capacitor:
   ```powershell
   cd E:\Wintrack\frontend
   $env:CAPACITOR_BUILD="1"
   $env:NEXT_PUBLIC_API_URL="https://app.wiintrackexports.com"
   npm.cmd run build
   npx.cmd cap add android
   npx.cmd cap sync android
   ```
2. Open in Android Studio (`npx.cmd cap open android`), add your free Firebase `google-services.json` for native FCM push notifications, and click **Build → Build APK(s)**.
3. Share the `.apk` directly to your 10 merchandisers' Android phones (\$0 Google Play fee).

## Production VPS Deployment (PostgreSQL + HTTPS)
1. Copy `backend/.env.example` to `backend/.env` and fill in:
   - `@wiintrackexports.com` **Netcore IMAP** (`imap.netcorecloud.com:993`)
   - **Meta WhatsApp Business Cloud API** credentials
   - **Exotel / Twilio** voice call credentials
   - **Cloudflare R2** bucket credentials
   - **Google Sheets** Service Account JSON + Spreadsheet ID
   - **Gemini API Key** (uses `gemini-4-hydrogen` via current Interactions API for new/unknown buyers)
2. Run `docker compose up -d --build` behind Caddy/Nginx with free Let's Encrypt HTTPS on `app.wiintrackexports.com`.
