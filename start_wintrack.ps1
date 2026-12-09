# Launch Wintrack Ops (FastAPI Backend on :8000 + Next.js Web/PWA on :3000)
Write-Host "Starting Wintrack Ops Backend (http://127.0.0.1:8000)..." -ForegroundColor Cyan
Start-Process powershell -ArgumentList "-NoExit", "-Command", "Set-Location 'E:\Wintrack\backend'; python -m uvicorn app.main:app --reload --port 8000"

Write-Host "Starting Wintrack Ops Frontend (http://localhost:3000)..." -ForegroundColor Green
Start-Process powershell -ArgumentList "-NoExit", "-Command", "Set-Location 'E:\Wintrack\frontend'; npm.cmd run dev"
