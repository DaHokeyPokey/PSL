# Tech Stack

- Backend: Python >=3.14,<3.15; FastAPI; SQLAlchemy asyncio; asyncpg/PostgreSQL; Alembic; Pydantic Settings; Argon2; HTTPX; APScheduler; Uvicorn. Package manager: `uv`.
- Backend quality: pytest 9, Ruff 0.15 (100 columns; E/F/I/UP), mypy 2 strict.
- Frontend: TypeScript 5.7, React 19, React Router 7, Vite 6, Bulma 1, lucide-react. Package manager: npm; use `npm.cmd` on Windows.
- Frontend tests: Vitest 3, jsdom, Testing Library.
- API contract: same-origin `/api/v1`; Vite development proxy targets `http://127.0.0.1:8000`.
- Persistence: PostgreSQL with checked-in Alembic history; migrations are protected.