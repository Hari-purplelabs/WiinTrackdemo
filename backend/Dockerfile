FROM python:3.12-slim

WORKDIR /app

COPY backend/requirements.txt ./backend/requirements.txt
RUN pip install --no-cache-dir -r ./backend/requirements.txt

COPY backend/app ./backend/app
COPY sample_pos ./sample_pos

RUN mkdir -p /app/backend/storage/uploads /app/backend/storage/photos /app/backend/storage/tech_packs /app/backend/storage/exports

WORKDIR /app/backend
EXPOSE 8000

CMD ["sh", "-c", "uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000}"]
