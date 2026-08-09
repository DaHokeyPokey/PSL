FROM node:22-bookworm-slim AS frontend-build
WORKDIR /app/frontend
COPY frontend/package*.json ./
RUN npm ci
COPY frontend/index.html frontend/vite.config.ts frontend/tsconfig*.json ./
COPY frontend/public ./public
COPY frontend/src ./src
RUN npm run build

FROM ghcr.io/astral-sh/uv:0.11.16-python3.14-bookworm-slim
ENV PSL_ENVIRONMENT=production \
    PSL_PROFILE_AVATAR_STORAGE_DIR=/app/data/avatars \
    PYTHONUNBUFFERED=1 \
    UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy
WORKDIR /app/backend
COPY backend/pyproject.toml backend/uv.lock ./
RUN uv sync --frozen --no-dev
COPY backend/alembic.ini ./alembic.ini
COPY backend/app ./app
COPY --from=frontend-build /app/frontend/dist /frontend/dist
RUN mkdir -p /app/data/avatars
VOLUME ["/app/data/avatars"]
EXPOSE 8000
CMD ["uv", "run", "--no-sync", "uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "1", "--proxy-headers"]
