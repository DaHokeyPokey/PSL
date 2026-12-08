from fastapi import APIRouter

from app.core.errors import API_ERROR_RESPONSES
from app.modules.admin.routes import router as admin_router
from app.modules.auth.routes import router as auth_router
from app.modules.cards.routes import router as cards_router
from app.modules.decks.routes import router as decks_router
from app.modules.imports.routes import export_router
from app.modules.imports.routes import router as imports_router
from app.modules.profile.routes import router as profile_router
from app.modules.seasons.routes import router as seasons_router
from app.modules.vault.routes import router as vault_router

api_router = APIRouter()
api_router.include_router(admin_router, responses=API_ERROR_RESPONSES)
api_router.include_router(auth_router, responses=API_ERROR_RESPONSES)
api_router.include_router(cards_router, responses=API_ERROR_RESPONSES)
api_router.include_router(decks_router, responses=API_ERROR_RESPONSES)
api_router.include_router(imports_router, responses=API_ERROR_RESPONSES)
# Before the seasons router: see `export_router`.
api_router.include_router(export_router, responses=API_ERROR_RESPONSES)
api_router.include_router(profile_router, responses=API_ERROR_RESPONSES)
api_router.include_router(seasons_router, responses=API_ERROR_RESPONSES)
api_router.include_router(vault_router, responses=API_ERROR_RESPONSES)
