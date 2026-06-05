from importlib import import_module

from sqlalchemy.orm import DeclarativeBase


class Base(DeclarativeBase):
    pass


def _import_models_for_metadata() -> None:
    for module_name in (
        "app.modules.users.models",
        "app.modules.auth.models",
        "app.modules.cards.models",
        "app.modules.decks.models",
        "app.modules.seasons.models",
        "app.modules.audit.models",
        "app.modules.vault.models",
    ):
        import_module(module_name)


_import_models_for_metadata()

__all__ = ["Base"]
