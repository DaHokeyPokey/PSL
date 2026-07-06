from app.db.base import Base
from app.modules.cards.models import CardFinish


def _constraint_names(table_name: str) -> set[str]:
    names: set[str] = set()
    for constraint in Base.metadata.tables[table_name].constraints:
        if isinstance(constraint.name, str):
            names.add(constraint.name)
    return names


def test_card_pool_table_is_registered() -> None:
    assert "season_card_pool_entries" in Base.metadata.tables
    assert "league_card_pool_entries" not in Base.metadata.tables


def test_card_finish_enum_matches_approved_finishes() -> None:
    assert {finish.value for finish in CardFinish} == {"nonfoil", "foil", "etched"}


def test_card_pool_entries_are_season_scoped_with_quantity_integrity() -> None:
    entries = Base.metadata.tables["season_card_pool_entries"]

    assert entries.c.season_id.nullable is False
    assert entries.c.user_id.nullable is False
    assert entries.c.card_printing_id.nullable is False
    assert entries.c.finish.nullable is False
    assert entries.c.quantity.nullable is False
    assert entries.c.created_at.nullable is False
    assert entries.c.updated_at.nullable is False

    assert {
        "season_card_pool_entries_scope_card_finish_uq",
        "season_card_pool_entries_quantity_ck",
    }.issubset(_constraint_names("season_card_pool_entries"))

    index_names = {index.name for index in entries.indexes}
    assert {
        "season_card_pool_entries_season_user_idx",
        "season_card_pool_entries_card_printing_id_idx",
    }.issubset(index_names)


def test_weekly_intake_entries_capture_history_and_current_total_inputs() -> None:
    assert "season_card_pool_weekly_intake_entries" in Base.metadata.tables
    entries = Base.metadata.tables["season_card_pool_weekly_intake_entries"]

    assert entries.c.season_id.nullable is False
    assert entries.c.user_id.nullable is False
    assert entries.c.week_number.nullable is False
    assert entries.c.card_printing_id.nullable is False
    assert entries.c.finish.nullable is False
    assert entries.c.quantity_delta.nullable is False
    assert entries.c.entry_type.nullable is False
    assert entries.c.created_by_user_id.nullable is False
    assert entries.c.created_at.nullable is False

    assert {
        "season_card_pool_weekly_intake_entries_week_ck",
        "season_card_pool_weekly_intake_entries_quantity_delta_ck",
        "season_card_pool_weekly_intake_entries_type_ck",
    }.issubset(_constraint_names("season_card_pool_weekly_intake_entries"))

    index_names = {index.name for index in entries.indexes}
    assert {
        "season_card_pool_weekly_intake_entries_season_user_week_idx",
        "season_card_pool_weekly_intake_entries_card_printing_id_idx",
    }.issubset(index_names)
