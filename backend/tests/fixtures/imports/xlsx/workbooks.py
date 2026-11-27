"""Shared XLSX import fixtures (#132), built in memory with openpyxl.

Workbooks are generated instead of committed as binaries (decided in #102). The
cells are fixed, so every call parses the same; ZIP timestamps differ between
calls, so compare parsed rows, not bytes.
"""

from __future__ import annotations

import io
from collections.abc import Sequence

from openpyxl import Workbook


def _save(*sheets: tuple[str, Sequence[Sequence[object]]]) -> bytes:
    workbook = Workbook()
    workbook.remove(workbook.active)  # type: ignore[arg-type]
    for title, rows in sheets:
        sheet = workbook.create_sheet(title)
        for row in rows:
            sheet.append(row)
    buffer = io.BytesIO()
    workbook.save(buffer)
    return buffer.getvalue()


def single_sheet() -> bytes:
    """`csv/collection.csv` as one worksheet, with numbers stored as numbers."""
    return _save(
        (
            "Collection",
            [
                [
                    "Card Name",
                    "Qty",
                    "Set Code",
                    "Collector #",
                    "Foil",
                    "Condition",
                    "Scryfall ID",
                    "Purchase Price",
                ],
                ["Lightning Bolt", 4, "2XM", 129, None, "Near Mint", None, 0.5],
                ["Borrowing 100,000 Arrows", 2, "PTK", 26, "foil", "Lightly Played", None, None],
                ["Jötun Grunt", 1, "CSP", 8, None, "Near Mint", None, None],
                [
                    None,
                    1,
                    None,
                    None,
                    None,
                    "Near Mint",
                    "00000000-0000-4000-8000-000000000001",
                    None,
                ],
                ["Lightning Bolt", 4, "2XM", 129, None, "Near Mint", None, 0.5],
            ],
        )
    )


def multi_sheet() -> bytes:
    """Two data sheets around a blank tab; the import must ask which sheet to read."""
    return _save(
        (
            "Deck",
            [
                ["Card", "Qty", "Board"],
                ["Atraxa, Praetors' Voice", 1, "Commander"],
                ["Lightning Bolt", 4, "Mainboard"],
                ["Treasure", 1, "Tokens"],
            ],
        ),
        ("Notes", []),
        ("Sideboard ✓", [["Card", "Qty", "Board"], ["Pyroblast", 1, "Sideboard"]]),
    )


def data_after_blank_sheet() -> bytes:
    """A blank first tab before the only data sheet; the import must read the second."""
    return _save(("Notes", []), ("Deck", [["Card", "Qty"], ["Opt", 1]]))


def formula_cells() -> bytes:
    """Formulas as openpyxl writes them: no cached value, so the parser sees none."""
    return _save(
        (
            "Deck",
            [
                ["Name", "Quantity"],
                ["Opt", 1],
                ['=CONCAT("O","pt")', 1],
                ["Ponder", "=1+1"],
            ],
        )
    )


def three_sheets() -> bytes:
    """Three data sheets, so the import asks; only `Collection` holds card rows.

    Saved as `three-sheets.xlsx` for the Playwright journey (#125). `Decks` lists deck
    names whose Name and Count headers still parse, so its preview finds no cards;
    `Wishlist` has no Quantity column. No formulas.
    """
    return _save(
        (
            "Collection",
            [
                ["Card Name", "Qty"],
                ["Lightning Bolt", 4],
                ["Counterspell", 2],
                ["Llanowar Elves", 3],
            ],
        ),
        (
            "Decks",
            [
                ["Name", "Format", "Count"],
                ["Mono-Red Burn", "Modern", 60],
                ["Elf Tribal", "Pauper", 60],
            ],
        ),
        ("Wishlist", [["Wanted", "Priority"], ["Force of Will", "High"]]),
    )
