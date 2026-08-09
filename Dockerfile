FROM node:22-bookworm-slim AS frontend-build
WORKDIR /app/frontend
COPY frontend/package*.json ./
RUN npm ci
COPY frontend/index.html frontend/vite.config.ts frontend/tsconfig*.json ./
COPY frontend/public ./public
COPY frontend/src ./src
RUN npm run build

FROM python:3.14-slim-bookworm
COPY --from=ghcr.io/astral-sh/uv:0.11.16 /uv /uvx /bin/
ENV PSL_ENVIRONMENT=production \
    PSL_PROFILE_AVATAR_STORAGE_DIR=/app/data/avatars \
    PYTHONUNBUFFERED=1 \
    UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy
WORKDIR /app/backend
COPY backend/pyproject.toml backend/uv.lock ./
RUN uv sync --frozen --no-dev
ENV HOME=/tmp \
    UV_CACHE_DIR=/tmp/uv-cache
COPY backend/alembic.ini ./alembic.ini
COPY backend/app ./app
COPY --from=frontend-build /app/frontend/dist /frontend/dist
RUN addgroup --system --gid 10001 psl \
    && adduser --system --uid 10001 --gid 10001 --no-create-home psl \
    && mkdir -p /app/data/avatars \
    && chown -R 10001:10001 /app/data/avatars
VOLUME ["/app/data/avatars"]
EXPOSE 8000
USER 10001:10001
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 CMD ["python", "-c", "from urllib.request import urlopen; urlopen('http://127.0.0.1:8000/readyz', timeout=2).close()"]
CMD ["uv", "run", "--no-sync", "uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "1", "--proxy-headers"]
