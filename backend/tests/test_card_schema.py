from app.db.base import Base
from app.modules.cards.models import ScryfallSyncRunStatus


def _constraint_names(table_name: str) -> set[str]:
    names: set[str] = set()
    for constraint in Base.metadata.tables[table_name].constraints:
        if isinstance(constraint.name, str):
            names.add(constraint.name)
    return names


def test_scryfall_card_tables_are_registered() -> None:
    assert {
        "card_printings",
        "scryfall_sets",
        "scryfall_sync_runs",
    }.issubset(Base.metadata.tables)


def test_scryfall_sets_include_beta_filtering_fields_and_indexes() -> None:
    scryfall_sets = Base.metadata.tables["scryfall_sets"]

    assert {
        "scryfall_sets_scryfall_id_uq",
        "scryfall_sets_code_uq",
    }.issubset(_constraint_names("scryfall_sets"))
    assert scryfall_sets.c.digital.nullable is False
    assert scryfall_sets.c.is_allowed_for_beta.nullable is False

    index_names = {index.name for index in scryfall_sets.indexes}
    assert {
        "scryfall_sets_name_idx",
        "scryfall_sets_allowed_released_idx",
    }.issubset(index_names)


def test_card_printings_include_printing_identity_and_playability_fields() -> None:
    card_printings = Base.metadata.tables["card_printings"]

    assert "card_printings_scryfall_id_uq" in _constraint_names("card_printings")
    assert card_printings.c.set_id.nullable is False
    assert card_printings.c.search_name.nullable is False
    assert card_printings.c.games.nullable is False
    assert card_printings.c.finishes.nullable is False
    assert card_printings.c.digital.nullable is False
    assert card_printings.c.oversized.nullable is False
    assert card_printings.c.promo.nullable is False
    assert card_printings.c.is_allowed_for_beta.nullable is False

    index_names = {index.name for index in card_printings.indexes}
    assert {
        "card_printings_oracle_id_idx",
        "card_printings_set_id_idx",
        "card_printings_search_name_idx",
        "card_printings_set_collector_idx",
        "card_printings_allowed_search_idx",
    }.issubset(index_names)


def test_scryfall_sync_runs_store_safe_status_counts_and_metadata() -> None:
    sync_runs = Base.metadata.tables["scryfall_sync_runs"]

    assert {status.value for status in ScryfallSyncRunStatus} == {
        "pending",
        "running",
        "succeeded",
        "failed",
    }
    assert sync_runs.c.status.nullable is False
    assert sync_runs.c.safe_error_summary.nullable is True
    assert sync_runs.c.metadata_json.nullable is False
    assert "raw_payload" not in sync_runs.c
    assert "provider_credentials" not in sync_runs.c

    index_names = {index.name for index in sync_runs.indexes}
    assert {
        "scryfall_sync_runs_status_idx",
        "scryfall_sync_runs_started_at_idx",
        "scryfall_sync_runs_started_by_idx",
    }.issubset(index_names)
