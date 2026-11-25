"""Exact-identifier printing resolution for import rows (#108).

The first resolution stage: rows are matched to local `card_printings` by
Scryfall ID, else by set code + collector number. Nothing here matches names
(#109), infers printings (#110) or calls Scryfall. A batch costs at most two
queries, whatever its row count: one IN over the Scryfall IDs and one over the
(set code, collector number) pairs. That relies on the parsed-import cap
(`limits.MAX_ROWS`, 10,000 rows): at up to 3 bind parameters per row, a batch
stays under PostgreSQL's limit of 32,767.

Printings card search hides are fetched only so the row can say why it is
unresolved; they are never returned as the resolved printing.
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Sequence
from dataclasses import dataclass
from uuid import UUID

from sqlalchemy import Select, and_, func, select, tuple_

from app.modules.cards.models import CardPrinting, ScryfallSet
from app.modules.cards.services import CardSearchResult, SearchDbSession
from app.modules.imports.domain import ImportRow, ResolutionStatus, RowIssue


@dataclass(frozen=True, slots=True)
class RowResolution:
    row: ImportRow
    status: ResolutionStatus
    # The card and set records for preview; set only when status is EXACT.
    printing: CardSearchResult | None = None
    # Why the row is not EXACT.
    issue: RowIssue | None = None


# Card search's allowed-printing rule (`cards.services.search_cards`), selected as a
# column so a printing search hides reads as "not allowed" rather than "unknown".
_ALLOWED = and_(
    CardPrinting.is_allowed_for_beta.is_(True),
    ScryfallSet.is_allowed_for_beta.is_(True),
).label("allowed")

_Candidate = tuple[CardPrinting, ScryfallSet, bool]
_Key = tuple[str, str]


async def resolve_exact_printings(
    db: SearchDbSession, rows: Sequence[ImportRow]
) -> tuple[RowResolution, ...]:
    """Return one resolution per row, in row order."""
    scryfall_ids = sorted({row.scryfall_id for row in rows if row.scryfall_id is not None})
    keys = sorted(
        {key for row in rows if (key := _set_number_key(row)) is not None and _matchable(key)}
    )
    # shortcut: up to 3 bind parameters per row (30,000 at limits.MAX_ROWS), under
    # PostgreSQL's 32,767; split the IN lists if MAX_ROWS grows.
    by_scryfall_id: dict[UUID, _Candidate] = {}
    if scryfall_ids:
        result = await db.execute(_candidates().where(CardPrinting.scryfall_id.in_(scryfall_ids)))
        for card, set_record, allowed in result.all():
            by_scryfall_id[card.scryfall_id] = (card, set_record, bool(allowed))
    by_key: defaultdict[_Key, list[_Candidate]] = defaultdict(list)
    if keys:
        set_code = func.lower(ScryfallSet.code)
        result = await db.execute(
            _candidates().where(
                # Limits the pair comparison to printings in the named sets.
                set_code.in_(sorted({code for code, _ in keys})),
                tuple_(set_code, func.lower(CardPrinting.collector_number)).in_(keys),
            )
        )
        for card, set_record, allowed in result.all():
            key = (set_record.code.lower(), card.collector_number.lower())
            by_key[key].append((card, set_record, bool(allowed)))
    return tuple(_resolve_row(row, by_scryfall_id, by_key) for row in rows)


def _candidates() -> Select[tuple[CardPrinting, ScryfallSet, bool]]:
    return select(CardPrinting, ScryfallSet, _ALLOWED).join(
        ScryfallSet, CardPrinting.set_id == ScryfallSet.id
    )


def _set_number_key(row: ImportRow) -> _Key | None:
    # AID-027: trimmed and case-insensitive; collector numbers are otherwise kept as written.
    code = (row.set_code or "").strip().lower()
    number = (row.collector_number or "").strip().lower()
    return (code, number) if code and number else None


def _matchable(key: _Key) -> bool:
    # A value PostgreSQL text cannot hold (NUL, or a lone surrogate UTF-8 cannot encode)
    # would fail the whole batched query, so such keys are never sent.
    text = "".join(key)
    return "\x00" not in text and not any("\ud800" <= char <= "\udfff" for char in text)


def _resolve_row(
    row: ImportRow,
    by_scryfall_id: dict[UUID, _Candidate],
    by_key: dict[_Key, list[_Candidate]],
) -> RowResolution:
    key = _set_number_key(row)
    key_matches = by_key.get(key, []) if key is not None else []
    if row.scryfall_id is not None:
        # The Scryfall ID takes precedence; the set/number only checks it.
        candidate = by_scryfall_id.get(row.scryfall_id)
        if candidate is None:
            return _issue(
                row,
                ResolutionStatus.UNRESOLVED,
                "import_unknown_scryfall_id",
                "No PSL printing has this Scryfall ID.",
            )
        if key_matches and all(match[0].id != candidate[0].id for match in key_matches):
            return _issue(
                row,
                ResolutionStatus.AMBIGUOUS,
                "import_conflicting_identifiers",
                "The Scryfall ID and the set code and collector number name different printings.",
            )
        return _found(row, candidate)
    if key is None:
        return _issue(
            row,
            ResolutionStatus.UNRESOLVED,
            "import_no_exact_identifier",
            "The row has no Scryfall ID, or set code and collector number, to match.",
        )
    if not _matchable(key):
        return _issue(
            row,
            ResolutionStatus.UNRESOLVED,
            "import_invalid_set_or_collector_number",
            "The set code or collector number has characters that cannot be matched.",
        )
    if not key_matches:
        return _issue(
            row,
            ResolutionStatus.UNRESOLVED,
            "import_unknown_printing",
            "No PSL printing has this set code and collector number.",
        )
    if len(key_matches) > 1:
        return _issue(
            row,
            ResolutionStatus.AMBIGUOUS,
            "import_ambiguous_printing",
            "More than one PSL printing has this set code and collector number.",
        )
    return _found(row, key_matches[0])


def _found(row: ImportRow, candidate: _Candidate) -> RowResolution:
    card, set_record, allowed = candidate
    if not allowed:
        return _issue(
            row,
            ResolutionStatus.UNRESOLVED,
            "import_printing_not_allowed",
            "This printing is not available in PSL.",
        )
    return RowResolution(
        row=row,
        status=ResolutionStatus.EXACT,
        printing=CardSearchResult(card=card, set_record=set_record),
    )


def _issue(row: ImportRow, status: ResolutionStatus, code: str, message: str) -> RowResolution:
    return RowResolution(
        row=row,
        status=status,
        issue=RowIssue(line_number=row.line_number, code=code, message=message),
    )
