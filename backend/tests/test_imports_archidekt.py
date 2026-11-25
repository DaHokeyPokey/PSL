"""Archidekt export compatibility (#106) through the generic text and CSV parsers.

Fixtures under `fixtures/imports/providers/archidekt/` are made-up decks with
sanitized labels, prices and IDs.
"""

from __future__ import annotations

from pathlib import Path

import pytest

from app.core.errors import ApiError
from app.modules.imports.csv_parser import parse_csv
from app.modules.imports.domain import ImportKind, SourceSection
from app.modules.imports.text_parser import parse_text

FIXTURES = Path(__file__).parent / "fixtures" / "imports" / "providers" / "archidekt"
MAIN = SourceSection.MAINBOARD


def _fixture(name: str) -> str:
    return (FIXTURES / name).read_text(encoding="utf-8")


def _row(line: str) -> tuple[object, ...]:
    result = parse_text(line, kind=ImportKind.DECK)
    assert result.issues == ()
    row = result.rows[0]
    return (
        row.quantity,
        row.card_name,
        row.set_code,
        row.collector_number,
        row.finish_hint,
        row.section,
        dict(row.source_metadata),
    )


def test_text_export_maps_categories_to_sections_and_drops_labels() -> None:
    # Archidekt Text export, verified 2026-11-24 from public sources.
    result = parse_text(_fixture("text-export.txt"), kind=ImportKind.DECK)

    assert result.issues == ()
    assert [
        (
            row.quantity,
            row.card_name,
            row.set_code,
            row.collector_number,
            row.finish_hint,
            row.section,
            dict(row.source_metadata),
        )
        for row in result.rows
    ] == [
        (1, "Toxrill, the Corrosive", "vow", "321", None, SourceSection.COMMANDER, {}),
        (1, "Arcane Signet", "dsc", "92", None, MAIN, {"category": "Ramp"}),
        (1, "Blessing of Leeches", "plst", "BOK-62", None, MAIN, {"category": "Enchantment"}),
        (
            1,
            "Bojuka Bog",
            "soc",
            "363",
            None,
            SourceSection.UNKNOWN,
            {"category": "Upgrades,Land"},
        ),
        (1, "Fell the Profane // Fell Mire", "mh3", "244", None, MAIN, {"category": "DMFC"}),
        (1, "Sheoldred, the Apocalypse", "pdmu", "107p", None, MAIN, {"category": "Creature"}),
        (1, "Singularity Rupture", "eoe", "398", "foil", MAIN, {"category": "Wipes"}),
        (10, "Swamp", "vow", "272", None, MAIN, {"category": "Basics,Land"}),
        (1, "Ancient Brontodon", "mb1", None, None, SourceSection.MAYBEBOARD, {}),
        (1, "Blood Moon", "2xm", "118", None, SourceSection.SIDEBOARD, {}),
    ]


def test_older_text_export_lines_with_extra_spaces_and_no_collector_number() -> None:
    # Archidekt older Text export lines, verified 2026-11-24 from public sources.
    assert _row("1x Atla Palani, Nest Tender (c19) *F*  [Plan,Creature] ") == (
        1,
        "Atla Palani, Nest Tender",
        "c19",
        None,
        "foil",
        MAIN,
        {"category": "Plan,Creature"},
    )
    assert _row("1x Ancient Brontodon (mb1) [Maybeboard{noDeck}{noPrice}] ") == (
        1,
        "Ancient Brontodon",
        "mb1",
        None,
        None,
        SourceSection.MAYBEBOARD,
        {},
    )


def test_trailing_category_block_is_no_longer_part_of_the_name() -> None:
    # Intended change (#106): this used to give the name `Sol Ring [Ramp]`.
    assert _row("1 Sol Ring [Ramp]") == (
        1,
        "Sol Ring",
        None,
        None,
        None,
        MAIN,
        {"category": "Ramp"},
    )


def test_companion_category_keeps_its_label_like_a_companion_heading() -> None:
    assert _row("1 Lurrus of the Dream-Den [Companion]") == (
        1,
        "Lurrus of the Dream-Den",
        None,
        None,
        None,
        SourceSection.UNKNOWN,
        {"category": "Companion"},
    )


@pytest.mark.parametrize(
    ("category", "section", "metadata"),
    [
        ("Deck", MAIN, {}),
        # An explicit `{noDeck}` exclusion never lands in the mainboard.
        ("Deck{noDeck}", SourceSection.UNKNOWN, {"category": "Deck"}),
        ("Mainboard{noDeck}", SourceSection.UNKNOWN, {"category": "Mainboard"}),
    ],
)
def test_mainboard_alias_categories_respect_the_no_deck_flag(
    category: str, section: SourceSection, metadata: dict[str, str]
) -> None:
    assert _row(f"1x Bojuka Bog (soc) 363 [{category}]") == (
        1,
        "Bojuka Bog",
        "soc",
        "363",
        None,
        section,
        metadata,
    )


@pytest.mark.parametrize(
    ("kind", "section"),
    [(ImportKind.DECK, MAIN), (ImportKind.COLLECTION, SourceSection.COLLECTION)],
)
def test_collection_category_is_a_custom_category_not_a_deck_zone(
    kind: ImportKind, section: SourceSection
) -> None:
    row = parse_text("1 Sol Ring [Collection]", kind=kind).rows[0]

    assert (row.card_name, row.section, dict(row.source_metadata)) == (
        "Sol Ring",
        section,
        {"category": "Collection"},
    )


def test_bracketed_collector_number_reads_as_a_category() -> None:
    # Tradeoff (#106): any trailing `[...]` block is a category, so `[263]`, once read as
    # the opaque collector number `[263]`, is now category `263`.
    assert _row("1 Sol Ring (c21) [263]") == (
        1,
        "Sol Ring",
        "c21",
        None,
        None,
        MAIN,
        {"category": "263"},
    )


def test_categories_accept_spaces_after_commas_and_keep_heading_metadata() -> None:
    result = parse_text("Tokens:\n1 Sol Ring [Ramp, Artifact]", kind=ImportKind.DECK)

    row = result.rows[0]
    assert (row.card_name, row.section) == ("Sol Ring", SourceSection.UNKNOWN)
    assert dict(row.source_metadata) == {"section": "Tokens", "category": "Ramp,Artifact"}


@pytest.mark.parametrize(
    ("line", "name"),
    [
        ("1 Sol Ring", "Sol Ring"),
        # Only a trailing block counts.
        ("1 Foo [Bar] Baz", "Foo [Bar] Baz"),
        # Malformed blocks stay part of the name, as before.
        ("1 Sol Ring [Ramp", "Sol Ring [Ramp"),
        ("1 Sol Ring ^Have", "Sol Ring ^Have"),
        ("1 Sol Ring [Ramp] ^Have", "Sol Ring [Ramp] ^Have"),
    ],
)
def test_lines_without_a_closed_trailing_block_parse_as_before(line: str, name: str) -> None:
    assert _row(line) == (1, name, None, None, None, MAIN, {})


@pytest.mark.parametrize("line", ["1 Sol Ring (c21) 263 [Ramp", "1 Sol Ring (c21) 263 ^Have"])
def test_malformed_blocks_after_a_printing_hint_stay_row_issues(line: str) -> None:
    result = parse_text(line, kind=ImportKind.DECK)

    assert result.rows == ()
    assert [issue.code for issue in result.issues] == ["import_invalid_printing_hint"]


def test_default_csv_export_is_rejected_for_its_duplicate_collector_number_column() -> None:
    # Archidekt default CSV export, verified 2026-11-24 from public sources.
    # It has both `Collector number` and `Collector Number`: a visible rejection, never a
    # silent misread. Archidekt's Text export is the supported format.
    with pytest.raises(ApiError) as caught:
        parse_csv(_fixture("default-export.csv"), kind=ImportKind.DECK)

    assert caught.value.code == "import_invalid_header"
    assert caught.value.message == "Header has more than one column for the same field."
