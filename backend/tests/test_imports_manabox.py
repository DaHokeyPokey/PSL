"""ManaBox exports import through the generic parsers (#104): no adapter and no aliases."""

from __future__ import annotations

from dataclasses import replace
from pathlib import Path
from uuid import UUID

import pytest

from app.modules.imports.csv_parser import parse_csv
from app.modules.imports.domain import ImportKind, ImportRow, SourceSection
from app.modules.imports.text_parser import parse_text

FIXTURES = Path(__file__).parent / "fixtures" / "imports" / "providers"
MAIN = SourceSection.MAINBOARD


@pytest.mark.parametrize(
    "fixture",
    ["manabox-collection.csv", "manabox-collection-legacy.csv", "manabox-binder.csv"],
)
@pytest.mark.parametrize(
    ("kind", "section"),
    [(ImportKind.COLLECTION, SourceSection.COLLECTION), (ImportKind.DECK, MAIN)],
)
def test_manabox_csv_exports_keep_card_columns_and_drop_the_rest(
    fixture: str, kind: ImportKind, section: SourceSection
) -> None:
    result = parse_csv((FIXTURES / fixture).read_text(encoding="utf-8"), kind=kind)

    assert result.issues == ()
    # Whole rows minus the raw source_text: binder, condition, language, price, ManaBox
    # ID and added never reach a field, and source_metadata stays empty.
    assert [replace(row, source_text="") for row in result.rows] == [
        ImportRow(
            line_number=line_number,
            source_text="",
            quantity=quantity,
            card_name=name,
            section=section,
            set_code=set_code,
            collector_number=collector_number,
            scryfall_id=UUID(f"00000000-0000-4000-8000-000000000{card_id}"),
            finish_hint=finish,
        )
        for line_number, quantity, name, set_code, collector_number, card_id, finish in [
            (2, 4, "Lightning Bolt", "m11", "149", 101, "normal"),
            (3, 2, "Borrowing 100,000 Arrows", "ptk", "26", 102, "normal"),
            (4, 1, "Delver of Secrets // Insectile Aberration", "isd", "51", 103, "foil"),
            (5, 1, "Sol Ring", "cmr", "472", 104, "etched"),
        ]
    ]


def test_manabox_deck_text_export_parses_as_text() -> None:
    result = parse_text("3 Verdant Catacombs (MH2) 260\n1 Sol Ring", kind=ImportKind.DECK)

    assert result.issues == ()
    assert [
        (row.quantity, row.card_name, row.set_code, row.collector_number, row.section)
        for row in result.rows
    ] == [(3, "Verdant Catacombs", "mh2", "260", MAIN), (1, "Sol Ring", None, None, MAIN)]
