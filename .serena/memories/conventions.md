# Conventions

- Mandatory LazyTrails TDD for every application-code change, including CSS/markup: identify focused test, state command and expected RED, confirm RED when practical, smallest GREEN, focused validation. TDD exception requires explicit approval before production edit.
- Small, module-local changes; reuse existing patterns; no speculative abstractions/dependencies.
- Read matching tests before auth/admin/profile/season/vault/deck or route behavior edits.
- Backend domains preserve `routes.py` / `service.py` / `schemas.py` / `models.py` split. Keep permission dependencies and service ownership checks together. Strict Python typing; Ruff 100-column style.
- Frontend preserves typed API clients, route guards, feature split, Bulma plus local styles. Routes remain season-first.
- Auth state stays in React memory plus backend cookies; never browser token storage. Frontend permission checks are UX only; backend remains authoritative.
- Keep placeholders honest until approved replacement.
- Validate untrusted boundaries; never weaken auth, authorization, tenant ownership, audit/security controls.
- Before edits: inspect, propose smallest approach, list exact touched and untouched paths, await approval unless prompt already approves exact scope.