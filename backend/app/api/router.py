from fastapi import APIRouter

from app.modules.admin.routes import router as admin_router
from app.modules.auth.routes import router as auth_router
from app.modules.cards.routes import router as cards_router
from app.modules.leagues.routes import router as leagues_router
from app.modules.vault.routes import router as vault_router

api_router = APIRouter()
api_router.include_router(admin_router)
api_router.include_router(auth_router)
api_router.include_router(cards_router)
api_router.include_router(leagues_router)
api_router.include_router(vault_router)
