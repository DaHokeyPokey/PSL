"""Pasted text and .txt import parser (#100).

Reads lines such as `4 Lightning Bolt`, `4x Lightning Bolt` and
`4 Lightning Bolt (2XM) 129` into `ImportRow`s. Takes already-decoded text:
turning .txt bytes into text belongs to format dispatch (#103). No card lookup,
database or network access.

A line without a quantity is a section heading when `section_from_label` knows
it or it ends in `:`; anything else is a row issue, never a silent heading. The one
exception is MTG Arena's `About` block (#648): its non-card lines are skipped until
the next heading.
"""

from __future__ import annotations

import re

from app.modules.imports import limits
from app.modules.imports.domain import (
    ImportKind,
    ImportRow,
    ParseResult,
    RowIssue,
    SourceSection,
    normalize_row,
    section_from_label,
)

# Lines are untrusted: keep matching linear (fullmatch with no nested repeats, rpartition).
_CARD_LINE = re.compile(r"(?P<quantity>[+-]?[0-9]+)[xX]?(?:\s+(?P<rest>.*))?")
# A trailing `*F*` or `*E*` (Moxfield's foil and etched markers) is never read as the collector number.
_PRINTING_HINT = re.compile(
    r"(?P<set_code>[A-Za-z0-9]+)\)"
    r"(?:\s+(?!\*[FE]\*(?!\S))(?P<collector_number>\S+))?"
    r"(?:\s+(?P<finish>\*[FE]\*))?"
)
_FINISH_MARKERS = {"*F*": "foil", "*E*": "etched"}
# Archidekt category flags such as `{top}` or `{noDeck}`.
_CATEGORY_FLAG = re.compile(r"\{[^{}]*\}")


def parse_text(text: str, *, kind: ImportKind) -> ParseResult:
    section = SourceSection.MAINBOARD if kind is ImportKind.DECK else SourceSection.COLLECTION
    section_label: str | None = None
    in_about = False
    rows: list[ImportRow] = []
    issues: list[RowIssue] = []
    lines = (
        text.removeprefix("\N{ZERO WIDTH NO-BREAK SPACE}")
        .replace("\r\n", "\n")
        .replace("\r", "\n")
        .split("\n")
    )
    commander_start = _mtgo_commander_start(lines)
    for line_number, line in enumerate(lines, start=1):
        stripped = line.strip()
        if not stripped:
            continue
        if line_number == commander_start:
            section, section_label = SourceSection.COMMANDER, None
        result: ImportRow | RowIssue
        # The length check also bounds int() below, which rejects very long digit strings.
        if len(stripped) > limits.MAX_DIAGNOSTIC_CHARS:
            result = RowIssue(
                line_number=line_number,
                code="import_line_too_long",
                message=f"Lines must be {limits.MAX_DIAGNOSTIC_CHARS} characters or fewer.",
            )
        elif card := _CARD_LINE.fullmatch(stripped):
            result = _card_row(
                line_number=line_number,
                line=line,
                quantity=int(card["quantity"]),
                rest=card["rest"] or "",
                section=section,
                section_label=section_label,
            )
        else:
            heading = stripped.removesuffix(":").strip()
            # MTG Arena's `About` block is deck metadata: skip it, keep the section (AID-590).
            if heading.casefold() == "about":
                in_about = True
                continue
            known = section_from_label(heading)
            if known is not None or stripped.endswith(":"):
                in_about = False
                section = known or SourceSection.UNKNOWN
                section_label = heading if section is SourceSection.UNKNOWN else None
                continue
            if in_about:
                continue
            result = RowIssue(
                line_number=line_number,
                code="import_invalid_row",
                message="Line must start with a quantity or be a section heading.",
            )
        if isinstance(result, ImportRow):
            rows.append(result)
        else:
            issues.append(result)
        limits.check_row_count(len(rows) + len(issues))
    return ParseResult(kind=kind, rows=tuple(rows), issues=tuple(issues))


def _mtgo_commander_start(lines: list[str]) -> int | None:
    """Line number where Moxfield Copy for MTGO's unmarked commander block starts, or None (#209).

    Copy for MTGO writes the commander last, with no heading, after the sideboard and a blank line.
    Only this exact shape counts: card and blank lines only, a `SIDEBOARD:` line, its card lines,
    blank lines, then one or two card lines that end the input. Anywhere else a blank line never
    changes the section.
    """
    # Walk back from the end of the input; `left` is the number of lines not yet passed.
    left = len(lines)
    while left and not lines[left - 1].strip():
        left -= 1
    commander_end = left
    while left and commander_end - left < 3 and _CARD_LINE.fullmatch(lines[left - 1].strip()):
        left -= 1
    commander_start = left + 1
    while left and not lines[left - 1].strip():
        left -= 1
    sideboard_end = left
    # A longer sideboard fails the row limit anyway, so the walk stops there.
    while (
        left
        and sideboard_end - left <= limits.MAX_ROWS
        and _CARD_LINE.fullmatch(lines[left - 1].strip())
    ):
        left -= 1
    if not (
        1 <= commander_end - commander_start + 1 <= 2
        and sideboard_end < commander_start - 1  # a blank line before the commander block
        and 0 < left < sideboard_end
        and lines[left - 1].strip() == "SIDEBOARD:"
    ):
        return None
    # Any earlier heading or invalid line means explicitly sectioned text, not this export (AID-084).
    cards_seen = 0
    for line in lines[: left - 1]:
        if stripped := line.strip():
            cards_seen += 1
            # A longer input fails the row limit anyway, so the scan stops there.
            if cards_seen > limits.MAX_ROWS or not _CARD_LINE.fullmatch(stripped):
                return None
    return commander_start


def _card_row(
    *,
    line_number: int,
    line: str,
    quantity: int,
    rest: str,
    section: SourceSection,
    section_label: str | None,
) -> ImportRow | RowIssue:
    metadata: dict[str, str] = {} if section_label is None else {"section": section_label}
    # Archidekt: drop the `^label^` ownership tags, then read the `[category]` block.
    rest = _split_trailing_block(rest, "^", "^")[0]
    rest, block = _split_trailing_block(rest, "[", "]")
    if block is not None:
        raw_categories = block.split(",")
        categories = [_CATEGORY_FLAG.sub("", category).strip() for category in raw_categories]
        no_deck = "{noDeck}" in raw_categories[0]
        zone = section_from_label(categories[0])
        # Only deck zones set the section: Collection and a `{noDeck}` mainboard are categories.
        if zone is SourceSection.COLLECTION or (zone is SourceSection.MAINBOARD and no_deck):
            zone = None
        if zone is not None:
            section = zone
        elif no_deck:
            section = SourceSection.UNKNOWN
        if zone in (None, SourceSection.UNKNOWN) or len(categories) > 1:
            metadata["category"] = ",".join(categories)
    name, set_code, collector_number, finish_hint = rest, None, None, None
    head, paren, tail = rest.rpartition("(")
    # An empty head is a hint with no name; normalize_row reports the missing identity.
    hint = _PRINTING_HINT.fullmatch(tail) if paren and (not head or head[-1].isspace()) else None
    if hint is not None:
        name, set_code, collector_number = head, hint["set_code"], hint["collector_number"]
        finish_hint = _FINISH_MARKERS.get(hint["finish"])
    if not _parentheses_close_name(name):
        return RowIssue(
            line_number=line_number,
            code="import_invalid_printing_hint",
            message="Printing hint must look like (SET) 123.",
        )
    return normalize_row(
        line_number=line_number,
        source_text=line,
        quantity=quantity,
        card_name=name,
        section=section,
        set_code=set_code,
        collector_number=collector_number,
        finish_hint=finish_hint,
        source_metadata=metadata,
    )


def _split_trailing_block(rest: str, opener: str, closer: str) -> tuple[str, str | None]:
    """Split a trailing ` <opener>...<closer>` block off `rest`; None when there is none."""
    if not rest.endswith(closer):
        return rest, None
    head, found, block = rest[: -len(closer)].rpartition(opener)
    if not found or (head and not head[-1].isspace()):
        return rest, None
    return head.rstrip(), block


def _parentheses_close_name(name: str) -> bool:
    """Parentheses nest and nothing follows the last one, as in `Erase (Not the Urza's Legacy One)`."""
    depth = 0
    for char in name:
        if char == "(":
            depth += 1
        elif char == ")":
            depth -= 1
            if depth < 0:
                return False
    return depth == 0 and (")" not in name or name.rstrip().endswith(")"))
