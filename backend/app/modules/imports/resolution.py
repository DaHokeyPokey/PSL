"""Printing resolution for import rows (#108, #109, #110).

Rows are matched to local `card_printings` by Scryfall ID, else by set code +
collector number (#108). A set code that is no set's Scryfall code is tried as a
set's Arena code, then its MTGO code, as those clients export them (#591). Rows with
neither identifier are then matched by exact card name, normalized as card search
does and optionally narrowed by set code (#109). A name no card has in full matches
the front face of a double-faced, adventure or other non-split card, as Arena and
MTGO write those (#591); a split card's half or a back face matches nothing.
Nothing here matches fuzzily or calls Scryfall. A batch costs at most five queries,
whatever its row count: one IN over the Scryfall IDs, one over the (set code,
collector number) pairs, one over the pairs left whose code no Scryfall set has, one
over the names and one over the front faces of the names left.
That relies on the parsed-import cap (`limits.MAX_ROWS`, 10,000 rows): at up to
3 bind parameters per row in any one query, a batch stays under PostgreSQL's
limit of 32,767.

Printings card search hides are fetched only so the row can say why it is
unresolved; they are never returned as the resolved printing or a candidate.

`resolve_for_destination` then applies the import destination's policy (#110,
AID-048). A Profile Vault import records ownership, so it keeps that result as it
is: an ambiguous row stays ambiguous and nothing is picked for the user. A Profile
Deck import may suggest a printing for a row whose card name, with or without a
set code, matched several allowed printings: the row becomes INFERRED, never
EXACT, with the first candidate as its printing. Candidates are in card search's
name order (newest set first, undated last, then set code, collector number and
printing id), so the pick is the same on every run. The row keeps its candidates
and count so the user can choose another before committing; the suggestion is not
proof of ownership. Ambiguous or conflicting identifiers are never inferred, and
EXACT and UNRESOLVED rows pass through unchanged.

A Weekly Add import (#248) keeps the strict result too, matched only against the
season's sets: a printing outside them is never resolved or a candidate, and is
dropped before the candidate cap and the one-printing-is-exact rule.
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Sequence, Set
from dataclasses import dataclass, replace
from uuid import UUID

from sqlalchemy import Select, Subquery, and_, func, select, tuple_, union
from sqlalchemy.orm import aliased, load_only

from app.modules.cards.models import CardPrinting, ScryfallSet
from app.modules.cards.services import CardSearchResult, SearchDbSession, _normalized_query
from app.modules.imports.domain import ImportDestination, ImportRow, ResolutionStatus, RowIssue


@dataclass(frozen=True, slots=True)
class RowResolution:
    row: ImportRow
    status: ResolutionStatus
    # The card and set records for preview; set only when status is EXACT or INFERRED.
    printing: CardSearchResult | None = None
    # Why the row is not EXACT.
    issue: RowIssue | None = None
    # An ambiguous or inferred name's allowed printings, in candidate order, at most
    # CANDIDATE_LIMIT.
    candidates: tuple[CardSearchResult, ...] = ()
    # Every allowed printing the name matched, so a preview can say "20 of N".
    candidate_count: int = 0


# The most candidates an ambiguous name lists (AID-043).
CANDIDATE_LIMIT = 20


# Card search's allowed-printing rule (`cards.services.search_cards`), selected as a
# column so a printing search hides reads as "not allowed" rather than "unknown".
_ALLOWED = and_(
    CardPrinting.is_allowed_for_beta.is_(True),
    ScryfallSet.is_allowed_for_beta.is_(True),
).label("allowed")

_Candidate = tuple[CardPrinting, ScryfallSet, bool]
_Key = tuple[str, str]

# What separates a multi-face card's faces in its Scryfall name.
_FACES = " // "


async def resolve_exact_printings(
    db: SearchDbSession, rows: Sequence[ImportRow], *, season_set_ids: Set[UUID] | None = None
) -> tuple[RowResolution, ...]:
    """Return one resolution per row, in row order; `season_set_ids` limits the sets matched."""
    scryfall_ids = sorted({row.scryfall_id for row in rows if row.scryfall_id is not None})
    keys = sorted(
        {key for row in rows if (key := _set_number_key(row)) is not None and _matchable(*key)}
    )
    # shortcut: each query binds up to 3 parameters per row (30,000 at limits.MAX_ROWS), under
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
    # A code that found a printing above is a Scryfall code; the rest may be Arena or MTGO codes.
    scryfall_codes = {code for code, _ in by_key}
    unknown = [key for key in keys if key[0] not in scryfall_codes]
    if unknown:
        alternate = _alternate_set_codes()
        result = await db.execute(
            _candidates()
            .join(alternate, alternate.c.set_id == ScryfallSet.id)
            .add_columns(alternate.c.code)
            .where(
                alternate.c.code.in_(sorted({code for code, _ in unknown})),
                tuple_(alternate.c.code, func.lower(CardPrinting.collector_number)).in_(unknown),
            )
        )
        by_alternate: defaultdict[_Key, list[_Candidate]] = defaultdict(list)
        for card, set_record, allowed, code in result.all():
            by_alternate[code, card.collector_number.lower()].append(
                (card, set_record, bool(allowed))
            )
        for key, matches in by_alternate.items():
            # An Arena code match wins over an MTGO code match.
            arena = [m for m in matches if (m[1].arena_code or "").lower() == key[0]]
            by_key[key] = arena or matches
    return tuple(_resolve_row(row, by_scryfall_id, by_key, season_set_ids) for row in rows)


async def resolve_printings(
    db: SearchDbSession, rows: Sequence[ImportRow], *, season_set_ids: Set[UUID] | None = None
) -> tuple[RowResolution, ...]:
    """Run the exact stage, then match names for rows it found no identifier on.

    Returns one resolution per row, in row order.
    """
    resolutions = await resolve_exact_printings(db, rows, season_set_ids=season_set_ids)
    names = sorted(
        {name for resolution in resolutions if (name := _name_key(resolution)) and _matchable(name)}
    )
    # shortcut: one bind parameter per distinct name (at most limits.MAX_ROWS); split the
    # IN list if MAX_ROWS grows past PostgreSQL's 32,767.
    by_name: defaultdict[str, list[_Candidate]] = defaultdict(list)
    if names:
        result = await db.execute(_candidates().where(CardPrinting.search_name.in_(names)))
        for card, set_record, allowed in result.all():
            by_name[card.search_name].append((card, set_record, bool(allowed)))
    # Arena and MTGO name a double-faced or adventure card by its front face (#591); a full
    # name match always wins, so only the names it did not find are tried.
    faces = [name for name in names if name not in by_name]
    if faces:
        # shortcut: split_part cannot use card_printings_search_name_idx, so this scans
        # card_printings; add an expression index on it if imports with unknown names get slow.
        result = await db.execute(
            _candidates().where(
                func.split_part(CardPrinting.search_name, _FACES, 1).in_(faces),
                # Scryfall's `split` layout: a split card's half is not the card.
                CardPrinting.layout != "split",
            )
        )
        for card, set_record, allowed in result.all():
            front = card.search_name.split(_FACES, 1)[0]
            by_name[front].append((card, set_record, bool(allowed)))
    # One match per distinct (name, set code), reused by every row with it, so the work
    # grows with the distinct cards, not the rows (#584).
    matched: dict[tuple[str, str], RowResolution] = {}
    return tuple(
        _resolve_name(resolution, by_name, season_set_ids, matched) for resolution in resolutions
    )


async def resolve_for_destination(
    db: SearchDbSession,
    rows: Sequence[ImportRow],
    destination: ImportDestination,
    *,
    season_set_ids: Set[UUID] | None = None,
) -> tuple[RowResolution, ...]:
    """Resolve the rows, then apply the destination's printing policy (AID-048).

    `season_set_ids`, a Weekly Add import's season sets, limits the sets matched.
    Returns one resolution per row, in row order.
    """
    resolutions = await resolve_printings(db, rows, season_set_ids=season_set_ids)
    if destination is not ImportDestination.PROFILE_DECK:
        # The Vault records ownership, so it keeps the strict result; nothing is picked.
        return resolutions
    return tuple(_infer_printing(resolution) for resolution in resolutions)


def _infer_printing(resolution: RowResolution) -> RowResolution:
    # Only name ambiguity is inferred; an ambiguous or conflicting identifier is a
    # contradiction in the row that the user must settle.
    if (
        resolution.status is not ResolutionStatus.AMBIGUOUS
        or resolution.issue is None
        or resolution.issue.code != "import_ambiguous_card_name"
    ):
        return resolution
    return replace(
        resolution,
        status=ResolutionStatus.INFERRED,
        printing=resolution.candidates[0],
        issue=RowIssue(
            line_number=resolution.row.line_number,
            code="import_inferred_printing",
            message="PSL suggested the newest printing; check it before importing.",
        ),
    )


def _candidates() -> Select[tuple[CardPrinting, ScryfallSet, bool]]:
    # Only the columns the match and the preview answer read (`ImportPrintingSummary`), not
    # whole rows; any other column raises instead of loading (#923).
    return (
        select(CardPrinting, ScryfallSet, _ALLOWED)
        .join(ScryfallSet, CardPrinting.set_id == ScryfallSet.id)
        .options(
            load_only(
                CardPrinting.scryfall_id,
                CardPrinting.name,
                CardPrinting.search_name,
                CardPrinting.collector_number,
                CardPrinting.rarity,
                CardPrinting.finishes,
                raiseload=True,
            ),
            load_only(
                ScryfallSet.code,
                ScryfallSet.arena_code,
                ScryfallSet.name,
                ScryfallSet.released_at,
                ScryfallSet.icon_svg_uri,
                ScryfallSet.group_code,
                ScryfallSet.group_name,
                raiseload=True,
            ),
        )
    )


def _alternate_set_codes() -> Subquery:
    """Each set's Arena and MTGO codes, lowercased, leaving out any that is a Scryfall code."""
    other = aliased(ScryfallSet)
    return union(
        *(
            select(ScryfallSet.id.label("set_id"), func.lower(code).label("code")).where(
                ~select(other.id).where(func.lower(other.code) == func.lower(code)).exists()
            )
            for code in (ScryfallSet.arena_code, ScryfallSet.mtgo_code)
        )
    ).subquery()


def _set_number_key(row: ImportRow) -> _Key | None:
    # AID-027: trimmed and case-insensitive; collector numbers are otherwise kept as written.
    code = (row.set_code or "").strip().lower()
    number = (row.collector_number or "").strip().lower()
    return (code, number) if code and number else None


def _matchable(*values: str) -> bool:
    # A value PostgreSQL text cannot hold (NUL, or a lone surrogate UTF-8 cannot encode)
    # would fail the whole batched query, so such values are never sent.
    text = "".join(values)
    return "\x00" not in text and not any("\ud800" <= char <= "\udfff" for char in text)


def _resolve_row(
    row: ImportRow,
    by_scryfall_id: dict[UUID, _Candidate],
    by_key: dict[_Key, list[_Candidate]],
    season_set_ids: Set[UUID] | None,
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
        return _found(row, candidate, season_set_ids)
    if key is None:
        return _issue(
            row,
            ResolutionStatus.UNRESOLVED,
            "import_no_exact_identifier",
            "The row has no Scryfall ID, or set code and collector number, to match.",
        )
    if not _matchable(*key):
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
    return _found(row, key_matches[0], season_set_ids)


def _found(
    row: ImportRow, candidate: _Candidate, season_set_ids: Set[UUID] | None
) -> RowResolution:
    card, set_record, allowed = candidate
    if not allowed:
        return _issue(
            row,
            ResolutionStatus.UNRESOLVED,
            "import_printing_not_allowed",
            "This printing is not available in PSL.",
        )
    if not _in_season(candidate, season_set_ids):
        return _not_in_season(row)
    return RowResolution(
        row=row,
        status=ResolutionStatus.EXACT,
        printing=CardSearchResult(card=card, set_record=set_record),
    )


def _name_key(resolution: RowResolution) -> str | None:
    # AID-043: only rows with no exact identifier at all fall back to the name; an unknown,
    # invalid or conflicting identifier keeps its exact-stage result.
    if resolution.issue is None or resolution.issue.code != "import_no_exact_identifier":
        return None
    return _normalized_query(resolution.row.card_name or "") or None


def _resolve_name(
    resolution: RowResolution,
    by_name: dict[str, list[_Candidate]],
    season_set_ids: Set[UUID] | None,
    matched: dict[tuple[str, str], RowResolution],
) -> RowResolution:
    name = _name_key(resolution)
    if name is None:
        return resolution
    row = resolution.row
    set_code = (row.set_code or "").strip().lower()
    first = matched.get((name, set_code))
    if first is None:
        first = matched[name, set_code] = _match_name(row, name, set_code, by_name, season_set_ids)
        return first
    # Rows with the same name and set code share the first one's match; only the row differs.
    issue = None if first.issue is None else replace(first.issue, line_number=row.line_number)
    return replace(first, row=row, issue=issue)


def _match_name(
    row: ImportRow,
    name: str,
    set_code: str,
    by_name: dict[str, list[_Candidate]],
    season_set_ids: Set[UUID] | None,
) -> RowResolution:
    if not _matchable(name):
        return _issue(
            row,
            ResolutionStatus.UNRESOLVED,
            "import_invalid_card_name",
            "The card name has characters that cannot be matched.",
        )
    matches = by_name.get(name, [])
    usable = [m for m in matches if m[2]]
    in_season = [m for m in usable if _in_season(m, season_set_ids)]
    # The set code narrows the match; when it finds no allowed printing, any set may.
    allowed = [m for m in in_season if m[1].code.lower() == set_code] or in_season
    if not allowed:
        if usable:
            return _not_in_season(row)
        if matches:
            return _issue(
                row,
                ResolutionStatus.UNRESOLVED,
                "import_printing_not_allowed",
                "No printing of this card is available in PSL.",
            )
        return _issue(
            row,
            ResolutionStatus.UNRESOLVED,
            "import_unknown_card_name",
            "No PSL printing has this card name.",
        )
    if len(allowed) == 1:
        return _found(row, allowed[0], season_set_ids)
    allowed.sort(key=_candidate_order)
    return RowResolution(
        row=row,
        status=ResolutionStatus.AMBIGUOUS,
        issue=RowIssue(
            line_number=row.line_number,
            code="import_ambiguous_card_name",
            message="More than one PSL printing has this card name.",
        ),
        candidates=tuple(
            CardSearchResult(card=card, set_record=set_record)
            for card, set_record, _ in allowed[:CANDIDATE_LIMIT]
        ),
        candidate_count=len(allowed),
    )


def _in_season(candidate: _Candidate, season_set_ids: Set[UUID] | None) -> bool:
    return season_set_ids is None or candidate[1].id in season_set_ids


def _not_in_season(row: ImportRow) -> RowResolution:
    return _issue(
        row,
        ResolutionStatus.UNRESOLVED,
        "import_printing_not_in_season",
        "Not in this season's sets.",
    )


def _candidate_order(candidate: _Candidate) -> tuple[bool, int, str, str, UUID]:
    # Card search's NAME_ASC tiebreak (newest set first, undated last), made total.
    card, set_record, _ = candidate
    released = set_record.released_at
    return (
        released is None,
        -released.toordinal() if released else 0,
        set_record.code,
        card.collector_number,
        card.id,
    )


def _issue(row: ImportRow, status: ResolutionStatus, code: str, message: str) -> RowResolution:
    return RowResolution(
        row=row,
        status=status,
        issue=RowIssue(line_number=row.line_number, code=code, message=message),
    )
