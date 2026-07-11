# Frontend Core

- Root: `frontend/`; route composition `src/routes/AppRoutes.tsx`.
- `src/api/`: typed backend clients. `src/auth/`: session and permission helpers. `src/features/`: route-backed surfaces. `src/components/`: shared UI. `src/styles/`: style layers. Tests split across `tests/api/` and `tests/app/`.
- Season-first routing. Same-origin `/api/v1`; dev proxy `http://127.0.0.1:8000`.
- Auth state only in React memory and backend cookies. Never local/session storage tokens. Backend authorization authoritative; frontend gates only improve UX.
- Preserve typed API, guards, feature boundaries, Bulma plus local styles, and honest placeholders.
- High risk: auth/session routes, API clients, Admin/Commissioner gates, invite/email-verification URLs, profile/vault/deck flows mirroring backend permissions.
- Protected: `frontend/package-lock.json`, `frontend/dist/**`, API/proxy rules, dependencies/UI libraries, out-of-scope placeholders.
- Commands and versions: `mem:suggested_commands`, `mem:tech_stack`.