# Stage 1: Build React + Vite Frontend
FROM node:20-slim AS frontend-builder
WORKDIR /app/frontend
COPY frontend/package*.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

# Stage 2: Python FastAPI + Chromium (for Arabic A4 PDF Export)
FROM python:3.12-slim
WORKDIR /app/backend

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PYTHONIOENCODING=utf-8 \
    ZU_BROWSER=/usr/bin/chromium \
    PORT=8100

RUN apt-get update && apt-get install -y --no-install-recommends \
    chromium \
    fonts-dejavu-core \
    fonts-noto-core \
    fonts-liberation \
    && rm -rf /var/lib/apt/lists/*

COPY backend/requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

COPY backend/ ./
COPY --from=frontend-builder /app/frontend/dist/index.html ./static/index.html
COPY --from=frontend-builder /app/frontend/dist/assets/ ./static/assets/

RUN chmod +x ./docker-entrypoint.sh

EXPOSE 8100

CMD ["./docker-entrypoint.sh"]
