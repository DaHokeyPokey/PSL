from app.db.base import Base
from app.modules.cards.models import CardFinish


def _constraint_names(table_name: str) -> set[str]:
    names: set[str] = set()
    for constraint in Base.metadata.tables[table_name].constraints:
        if isinstance(constraint.name, str):
            names.add(constraint.name)
    return names


def test_card_pool_table_is_registered() -> None:
    assert "league_card_pool_entries" in Base.metadata.tables


def test_card_finish_enum_matches_approved_finishes() -> None:
    assert {finish.value for finish in CardFinish} == {"nonfoil", "foil", "etched"}


def test_card_pool_entries_are_league_scoped_with_quantity_integrity() -> None:
    entries = Base.metadata.tables["league_card_pool_entries"]

    assert entries.c.league_id.nullable is False
    assert entries.c.user_id.nullable is False
    assert entries.c.card_printing_id.nullable is False
    assert entries.c.finish.nullable is False
    assert entries.c.quantity.nullable is False
    assert entries.c.created_at.nullable is False
    assert entries.c.updated_at.nullable is False

    assert {
        "league_card_pool_entries_scope_card_finish_uq",
        "league_card_pool_entries_quantity_ck",
    }.issubset(_constraint_names("league_card_pool_entries"))

    index_names = {index.name for index in entries.indexes}
    assert {
        "league_card_pool_entries_league_user_idx",
        "league_card_pool_entries_card_printing_id_idx",
    }.issubset(index_names)
