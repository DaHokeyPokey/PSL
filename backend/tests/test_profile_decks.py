from __future__ import annotations

import asyncio
import uuid
from datetime import UTC, datetime
from decimal import Decimal
from typing import Any, cast

import pytest

from app.modules.audit.models import AuditLog, AuditOutcome
from app.modules.cards.models import CardPrinting, ScryfallSet
from app.modules.decks import profile_decks
from app.modules.decks.models import ProfileDeck, ProfileDeckCard
from app.modules.decks.schemas import ProfileDeckListEnvelope
from app.modules.imports import limits
from app.modules.vault.models import ProfileVaultEntry
from tests.support.db_fakes import FakeExecuteResult
from tests.support.sandbox_fakes import POSTGRESQL_DIALECT


class FakeDeckSession:
    def __init__(self, execute_results: list[list[object]] | None = None) -> None:
        self.execute_results = execute_results or []
        self.executed_statements: list[object] = []
        self.added: list[object] = []
        self.flush_count = 0
        self.commit_count = 0
        self.rollback_count = 0

    def add(self, value: object) -> None:
        self.added.append(value)

    async def execute(self, statement: object) -> FakeExecuteResult:
        self.executed_statements.append(statement)
        if not self.execute_results:
            return FakeExecuteResult([])
        return FakeExecuteResult(self.execute_results.pop(0))

    async def flush(self) -> None:
        self.flush_count += 1

    async def commit(self) -> None:
        self.commit_count += 1

    async def rollback(self) -> None:
        self.rollback_count += 1


def make_deck(
    *,
    user_id: uuid.UUID,
    name: str = "Starter Deck",
    minimum_legal_card_count: int = 60,
    sort_order: int = 0,
) -> ProfileDeck:
    return ProfileDeck(
        id=uuid.uuid4(),
        user_id=user_id,
        name=name,
        minimum_legal_card_count=minimum_legal_card_count,
        is_collection=False,
        sort_order=sort_order,
        created_at=datetime(2026, 6, 4, 12, 0, tzinfo=UTC),
        updated_at=datetime(2026, 6, 4, 12, 0, tzinfo=UTC),
    )


def make_set() -> ScryfallSet:
    return ScryfallSet(
        id=uuid.uuid4(),
        scryfall_id=uuid.uuid4(),
        code="lea",
        name="Limited Edition Alpha",
        set_type="core",
        released_at=datetime(1993, 8, 5, tzinfo=UTC).date(),
        card_count=295,
        digital=False,
        is_allowed_for_beta=True,
        imported_at=datetime(2026, 6, 4, 12, 0, tzinfo=UTC),
        updated_at=datetime(2026, 6, 4, 12, 0, tzinfo=UTC),
    )


def make_card(
    set_id: uuid.UUID,
    *,
    name: str,
    collector_number: str,
    type_line: str | None = "Instant",
) -> CardPrinting:
    return CardPrinting(
        id=uuid.uuid4(),
        scryfall_id=uuid.uuid4(),
        oracle_id=uuid.uuid4(),
        set_id=set_id,
        name=name,
        search_name=name.casefold(),
        collector_number=collector_number,
        rarity="common",
        mana_cost="{R}" if name != "Plains" else None,
        cmc=Decimal("1") if name != "Plains" else Decimal("0"),
        type_line=type_line,
        oracle_text="Deal 3 damage to any target." if name != "Plains" else None,
        power=None,
        toughness=None,
        colors=["R"] if name != "Plains" else [],
        color_identity=["R"] if name != "Plains" else [],
        keywords=[],
        layout="normal",
        image_uris={"small": "https://example.com/card.png"},
        legalities={"modern": "legal"},
        games=["paper"],
        finishes=["nonfoil", "foil"],
        digital=False,
        oversized=False,
        promo=False,
        is_allowed_for_beta=True,
        imported_at=datetime(2026, 6, 4, 12, 0, tzinfo=UTC),
        updated_at=datetime(2026, 6, 4, 12, 0, tzinfo=UTC),
    )


def make_profile_vault_entry(
    *,
    user_id: uuid.UUID,
    card_printing_id: uuid.UUID,
    personal_quantity: int,
    season_floor_quantity: int = 0,
) -> ProfileVaultEntry:
    return ProfileVaultEntry(
        id=uuid.uuid4(),
        user_id=user_id,
        card_printing_id=card_printing_id,
        personal_quantity=personal_quantity,
        season_floor_quantity=season_floor_quantity,
        created_at=datetime(2026, 6, 4, 12, 0, tzinfo=UTC),
        updated_at=datetime(2026, 6, 4, 12, 0, tzinfo=UTC),
    )


def test_create_profile_deck_persists_empty_deck_and_audits() -> None:
    user_id = uuid.uuid4()
    timestamp = datetime(2026, 6, 4, 12, 30, tzinfo=UTC)
    db = FakeDeckSession(
        execute_results=[
            [],
            [1],
        ]
    )

    result = asyncio.run(
        profile_decks.create_profile_deck(
            db,
            user_id=user_id,
            name="League 60",
            minimum_legal_card_count=60,
            request_id="req-123",
            now=timestamp,
        )
    )

    assert result.deck.user_id == user_id
    assert result.deck.name == "League 60"
    assert result.deck.minimum_legal_card_count == 60
    assert result.deck.sort_order == 2
    assert result.card_count == 0
    assert db.commit_count == 1
    assert db.rollback_count == 0
    assert db.flush_count == 2
    assert isinstance(db.added[0], ProfileDeck)
    assert isinstance(db.added[1], AuditLog)
    audit = db.added[1]
    assert audit.action == "deck.create"
    assert audit.outcome is AuditOutcome.SUCCEEDED
    assert audit.actor_user_id == user_id
    assert audit.metadata_json["name"] == "League 60"
    assert audit.metadata_json["minimum_legal_card_count"] == 60


def test_create_profile_deck_rejects_duplicate_name() -> None:
    user_id = uuid.uuid4()
    existing = make_deck(user_id=user_id, name="League 60")
    db = FakeDeckSession(execute_results=[[existing]])

    with pytest.raises(profile_decks.ProfileDeckValidationError) as exc_info:
        asyncio.run(
            profile_decks.create_profile_deck(
                db,
                user_id=user_id,
                name="League 60",
                minimum_legal_card_count=60,
            )
        )

    assert exc_info.value.code == "profile_deck_name_exists"
    assert db.commit_count == 0
    assert db.rollback_count == 1


def test_create_profile_deck_rejects_a_minimum_over_the_deck_card_limit() -> None:
    # The service checks the bound too, for callers that skip the request schema (#422).
    db = FakeDeckSession()

    with pytest.raises(profile_decks.ProfileDeckValidationError) as exc_info:
        asyncio.run(
            profile_decks.create_profile_deck(
                db,
                user_id=uuid.uuid4(),
                name="Too Big",
                minimum_legal_card_count=limits.MAX_DECK_CARDS + 1,
            )
        )

    assert exc_info.value.code == "invalid_minimum_legal_card_count"
    assert exc_info.value.message == (
        f"Minimum legal card count must be {limits.MAX_DECK_CARDS:,} or fewer."
    )
    assert db.added == []
    assert (db.commit_count, db.rollback_count) == (0, 1)


@pytest.mark.parametrize(
    ("minimum", "is_collection", "set_ids", "code"),
    [
        # A Collection (#283) needs a set and has no size.
        (None, True, [], "collection_sets_required"),
        (60, True, [uuid.uuid4()], "invalid_minimum_legal_card_count"),
        # A deck still needs a size of at least 1, and has no sets.
        (None, False, [], "invalid_minimum_legal_card_count"),
        (0, False, [], "invalid_minimum_legal_card_count"),
        (-1, False, [], "invalid_minimum_legal_card_count"),
        (60, False, [uuid.uuid4()], "invalid_profile_deck_sets"),
    ],
)
def test_create_profile_deck_refuses_a_deck_or_collection_of_the_wrong_shape(
    minimum: int | None, is_collection: bool, set_ids: list[uuid.UUID], code: str
) -> None:
    db = FakeDeckSession()

    with pytest.raises(profile_decks.ProfileDeckValidationError) as exc_info:
        asyncio.run(
            profile_decks.create_profile_deck(
                db,
                user_id=uuid.uuid4(),
                name="Alpha",
                minimum_legal_card_count=minimum,
                is_collection=is_collection,
                set_ids=set_ids,
            )
        )

    assert exc_info.value.code == code
    assert db.added == []
    assert (db.commit_count, db.rollback_count) == (0, 1)


def test_create_profile_deck_refuses_a_collection_set_that_does_not_exist() -> None:
    known_set_id = uuid.uuid4()
    # The set lookup finds only one of the two sets.
    db = FakeDeckSession(execute_results=[[known_set_id]])

    with pytest.raises(profile_decks.ProfileDeckValidationError) as exc_info:
        asyncio.run(
            profile_decks.create_profile_deck(
                db,
                user_id=uuid.uuid4(),
                name="Alpha",
                minimum_legal_card_count=None,
                is_collection=True,
                set_ids=[known_set_id, uuid.uuid4()],
            )
        )

    assert exc_info.value.code == "collection_set_not_found"
    assert db.added == []
    assert (db.commit_count, db.rollback_count) == (0, 1)


def test_list_profile_decks_returns_current_user_order() -> None:
    user_id = uuid.uuid4()
    first = make_deck(user_id=user_id, name="First", sort_order=0)
    second = make_deck(user_id=user_id, name="Second", sort_order=1)
    db = FakeDeckSession(execute_results=[[first, second]])

    results = asyncio.run(profile_decks.list_profile_decks(db, user_id=user_id))

    assert [result.deck.name for result in results] == ["First", "Second"]
    assert all(result.card_count == 0 for result in results)


def test_list_profile_decks_includes_visual_metadata() -> None:
    user_id = uuid.uuid4()
    first = make_deck(user_id=user_id, name="First", sort_order=0)
    empty = make_deck(user_id=user_id, name="Empty", sort_order=1)
    colorless = make_deck(user_id=user_id, name="Colorless", sort_order=2)
    set_record = make_set()
    first_card = make_card(set_record.id, name="Alpha", collector_number="100")
    second_card = make_card(set_record.id, name="Beta", collector_number="200")
    second_card.color_identity = ["G", "U"]
    colorless_card = make_card(set_record.id, name="Sol Ring", collector_number="300")
    colorless_card.colors = []
    colorless_card.color_identity = []
    first_row = ProfileDeckCard(
        id=uuid.uuid4(),
        profile_deck_id=first.id,
        card_printing_id=first_card.id,
        created_at=datetime(2026, 6, 4, 12, 0, tzinfo=UTC),
    )
    second_row = ProfileDeckCard(
        id=uuid.uuid4(),
        profile_deck_id=first.id,
        card_printing_id=second_card.id,
        created_at=datetime(2026, 6, 4, 12, 1, tzinfo=UTC),
    )
    db = FakeDeckSession(
        execute_results=[
            [first, empty, colorless],
            [(first.id, 2), (colorless.id, 1)],
            [
                (first_row, first_card, set_record, None),
                (second_row, second_card, set_record, None),
                (
                    ProfileDeckCard(
                        id=uuid.uuid4(),
                        profile_deck_id=colorless.id,
                        card_printing_id=colorless_card.id,
                        created_at=datetime(2026, 6, 4, 12, 2, tzinfo=UTC),
                    ),
                    colorless_card,
                    set_record,
                    None,
                ),
            ],
        ]
    )

    results = asyncio.run(profile_decks.list_profile_decks(db, user_id=user_id))

    assert results[0].representative_card is first_card
    assert results[0].representative_set is set_record
    assert results[0].color_identity == ("U", "R", "G")
    assert results[1].representative_card is None
    assert results[1].representative_set is None
    assert results[1].color_identity == ()
    assert results[2].representative_card is colorless_card
    assert results[2].representative_set is set_record
    assert results[2].color_identity == ()
    assert len(db.executed_statements) == 3


def test_list_profile_decks_summaries_add_key_cards_and_curve() -> None:
    user_id = uuid.uuid4()
    deck = make_deck(user_id=user_id, name="Dragons", sort_order=0)
    empty = make_deck(user_id=user_id, name="Empty", sort_order=1)
    set_record = make_set()

    def card(name: str, rarity: str, cmc: str | None, type_line: str = "Creature") -> CardPrinting:
        printing = make_card(set_record.id, name=name, collector_number="1", type_line=type_line)
        printing.rarity = rarity
        printing.cmc = None if cmc is None else Decimal(cmc)
        return printing

    # Rows arrive out of name order so the name tie-break (Arc before Cinder) is the rule, not input order.
    cards = [
        card("Mythic Land", "mythic", "0", type_line="Legendary Land"),
        card("Cinder Mage", "rare", "3"),
        card("Zap", "uncommon", "2.5", type_line="Instant"),
        card("Bolt Mage", "rare", "4"),
        card("Bolt Mage", "rare", "4"),
        card("Arc Mage", "rare", "3"),
        card("Odd Cost", "common", None),
        card("Ancient Dragon", "mythic", "8"),
    ]
    rows: list[object] = [
        (
            ProfileDeckCard(
                id=uuid.uuid4(),
                profile_deck_id=deck.id,
                card_printing_id=printing.id,
                created_at=datetime(2026, 6, 4, 12, 0, tzinfo=UTC),
            ),
            printing,
            set_record,
            # No chosen cover.
            None,
        )
        for printing in cards
    ]
    db = FakeDeckSession(execute_results=[[deck, empty], [(deck.id, len(cards))], rows])

    results = asyncio.run(profile_decks.list_profile_decks(db, user_id=user_id))

    # Rarity first, then mana value, then name; one per name; lands skipped.
    assert [(key_card.name, key_set) for key_card, key_set in results[0].key_cards] == [
        ("Ancient Dragon", set_record),
        ("Bolt Mage", set_record),
        ("Arc Mage", set_record),
    ]
    # The default cover is the top key card, not the first row (#467).
    assert results[0].representative_card is cards[-1]
    # Buckets 0..6 and 7+; lands and a missing mana value stay off the curve; 2.5 floors to 2.
    assert results[0].mana_curve == (0, 0, 1, 2, 2, 0, 0, 1)
    assert results[1].key_cards == ()
    assert results[1].mana_curve == (0, 0, 0, 0, 0, 0, 0, 0)
    assert len(db.executed_statements) == 3

    payload = ProfileDeckListEnvelope.from_results(results).model_dump(mode="json")["decks"]
    assert [key_card["name"] for key_card in payload[0]["key_cards"]] == [
        "Ancient Dragon",
        "Bolt Mage",
        "Arc Mage",
    ]
    assert payload[0]["key_cards"][0]["image_uris"] == {"small": "https://example.com/card.png"}
    assert payload[0]["mana_curve"] == [0, 0, 1, 2, 2, 0, 0, 1]
    assert payload[1]["key_cards"] == []
    assert payload[1]["mana_curve"] == [0, 0, 0, 0, 0, 0, 0, 0]


def test_copy_profile_deck_uses_collision_safe_name_and_next_order() -> None:
    user_id = uuid.uuid4()
    source = make_deck(user_id=user_id, name="League 60", sort_order=0)
    copy_one = make_deck(user_id=user_id, name="League 60 (Copy)", sort_order=1)
    copy_two = make_deck(user_id=user_id, name="League 60 (Copy 2)", sort_order=2)
    timestamp = datetime(2026, 6, 4, 13, 0, tzinfo=UTC)
    db = FakeDeckSession(
        execute_results=[
            [source],
            [source, copy_one, copy_two],
        ]
    )

    result = asyncio.run(
        profile_decks.copy_profile_deck(
            db,
            user_id=user_id,
            deck_id=source.id,
            request_id="req-copy",
            now=timestamp,
        )
    )

    assert result.deck.name == "League 60 (Copy 3)"
    assert result.deck.minimum_legal_card_count == source.minimum_legal_card_count
    assert result.deck.sort_order == 3
    assert db.commit_count == 1
    assert isinstance(db.added[1], AuditLog)
    audit = db.added[1]
    assert audit.action == "deck.copy"
    assert audit.metadata_json["source_deck_id"] == str(source.id)
    assert audit.metadata_json["copied_name"] == "League 60 (Copy 3)"


@pytest.mark.parametrize(
    ("source_name", "expected_name"),
    [
        ("A" * 120, "A" * 113 + " (Copy)"),
        ("A" * 112 + " " + "B" * 7, "A" * 112 + " (Copy)"),
    ],
    ids=["at-limit", "trailing-space-after-trim"],
)
def test_copy_profile_deck_trims_a_long_name_so_the_copy_fits(
    source_name: str, expected_name: str
) -> None:
    user_id = uuid.uuid4()
    source = make_deck(user_id=user_id, name=source_name, sort_order=0)
    db = FakeDeckSession(execute_results=[[source], [source]])

    result = asyncio.run(
        profile_decks.copy_profile_deck(
            db,
            user_id=user_id,
            deck_id=source.id,
            now=datetime(2026, 6, 4, 13, 0, tzinfo=UTC),
        )
    )

    assert result.deck.name == expected_name
    assert len(result.deck.name) <= profile_decks.DECK_NAME_MAX_LENGTH


def test_copy_profile_deck_numbers_a_second_long_name_copy_so_it_fits() -> None:
    user_id = uuid.uuid4()
    source = make_deck(user_id=user_id, name="A" * 120, sort_order=0)
    first_copy = make_deck(user_id=user_id, name="A" * 113 + " (Copy)", sort_order=1)
    db = FakeDeckSession(execute_results=[[source], [source, first_copy]])

    result = asyncio.run(
        profile_decks.copy_profile_deck(
            db,
            user_id=user_id,
            deck_id=source.id,
            now=datetime(2026, 6, 4, 13, 0, tzinfo=UTC),
        )
    )

    assert result.deck.name == "A" * 111 + " (Copy 2)"
    assert len(result.deck.name) == profile_decks.DECK_NAME_MAX_LENGTH


def test_delete_profile_deck_removes_owned_deck_and_audits() -> None:
    user_id = uuid.uuid4()
    deck = make_deck(user_id=user_id, name="Delete Me")
    db = FakeDeckSession(execute_results=[[deck]])

    asyncio.run(
        profile_decks.delete_profile_deck(
            db,
            user_id=user_id,
            deck_id=deck.id,
            request_id="req-delete",
        )
    )

    assert db.commit_count == 1
    assert db.rollback_count == 0
    assert len(db.executed_statements) == 3
    assert isinstance(db.added[0], AuditLog)
    audit = db.added[0]
    assert audit.action == "deck.delete"
    assert audit.resource_id == deck.id


def test_delete_profile_deck_locks_the_deck_before_its_cards() -> None:
    # A save locks the deck before its cards; a delete that takes the cards first can
    # deadlock with it (#420).
    user_id = uuid.uuid4()
    deck = make_deck(user_id=user_id, name="Delete Me")
    db = FakeDeckSession(execute_results=[[deck]])

    asyncio.run(profile_decks.delete_profile_deck(db, user_id=user_id, deck_id=deck.id))

    first_statement = str(
        cast(Any, db.executed_statements[0]).compile(dialect=POSTGRESQL_DIALECT)
    )
    assert "FROM profile_decks" in first_statement
    assert first_statement.rstrip().endswith("FOR UPDATE")


def test_reorder_profile_decks_updates_positions_and_returns_new_order() -> None:
    user_id = uuid.uuid4()
    first = make_deck(user_id=user_id, name="First", sort_order=0)
    second = make_deck(user_id=user_id, name="Second", sort_order=1)
    third = make_deck(user_id=user_id, name="Third", sort_order=2)
    timestamp = datetime(2026, 6, 4, 13, 30, tzinfo=UTC)
    db = FakeDeckSession(execute_results=[[first, second, third]])

    results = asyncio.run(
        profile_decks.reorder_profile_decks(
            db,
            user_id=user_id,
            deck_ids=[third.id, first.id, second.id],
            request_id="req-reorder",
            now=timestamp,
        )
    )

    assert [result.deck.name for result in results] == ["Third", "First", "Second"]
    assert [third.sort_order, first.sort_order, second.sort_order] == [0, 1, 2]
    assert db.commit_count == 1
    assert isinstance(db.added[0], AuditLog)
    audit = db.added[0]
    assert audit.action == "deck.reorder"
    assert audit.metadata_json["deck_ids"] == [
        str(third.id),
        str(first.id),
        str(second.id),
    ]


def test_reorder_profile_decks_rejects_incomplete_order() -> None:
    user_id = uuid.uuid4()
    first = make_deck(user_id=user_id, name="First", sort_order=0)
    second = make_deck(user_id=user_id, name="Second", sort_order=1)
    db = FakeDeckSession(execute_results=[[first, second]])

    with pytest.raises(profile_decks.ProfileDeckValidationError) as exc_info:
        asyncio.run(
            profile_decks.reorder_profile_decks(
                db,
                user_id=user_id,
                deck_ids=[first.id],
            )
        )

    assert exc_info.value.code == "invalid_profile_deck_order"
    assert db.commit_count == 0
    assert db.rollback_count == 1


def test_saving_cards_to_a_collection_is_refused_after_the_deck_lock() -> None:
    # A Collection's cards come from the Vault (#283); the refusal reads the deck it locked.
    user_id = uuid.uuid4()
    collection = make_deck(user_id=user_id, name="Alpha")
    collection.minimum_legal_card_count = None
    collection.is_collection = True
    db = FakeDeckSession(execute_results=[[collection]])

    with pytest.raises(profile_decks.ProfileDeckValidationError) as exc_info:
        asyncio.run(
            profile_decks.save_profile_deck_cards(
                db,
                user_id=user_id,
                deck_id=collection.id,
                cards=[
                    profile_decks.ProfileDeckSaveCard(
                        selected_card_id=None, card_printing_id=uuid.uuid4()
                    )
                ],
            )
        )

    assert exc_info.value.code == "collection_cards_from_vault"
    [lock] = db.executed_statements
    assert str(cast(Any, lock).compile(dialect=POSTGRESQL_DIALECT)).rstrip().endswith("FOR UPDATE")
    # Nothing but the failure audit.
    [audit] = db.added
    assert isinstance(audit, AuditLog)
    assert audit.metadata_json == {"reason": "collection_cards_from_vault", "card_count": 1}


def test_save_profile_deck_cards_replaces_cards_and_groups_warnings() -> None:
    user_id = uuid.uuid4()
    deck = make_deck(user_id=user_id, name="Burn")
    set_record = make_set()
    owned_bolt = make_card(set_record.id, name="Lightning Bolt", collector_number="100")
    unowned_bolt = make_card(set_record.id, name="Lightning Bolt", collector_number="250")
    plains = make_card(
        set_record.id,
        name="Plains",
        collector_number="1",
        type_line="Basic Land - Plains",
    )
    vault_entry = make_profile_vault_entry(
        user_id=user_id,
        card_printing_id=owned_bolt.id,
        personal_quantity=1,
    )
    timestamp = datetime(2026, 6, 5, 9, 0, tzinfo=UTC)
    db = FakeDeckSession(
        execute_results=[
            [deck],
            [],
            [
                (owned_bolt, set_record),
                (unowned_bolt, set_record),
                (plains, set_record),
            ],
            [vault_entry],
        ]
    )

    result = asyncio.run(
        profile_decks.save_profile_deck_cards(
            db,
            user_id=user_id,
            deck_id=deck.id,
            cards=[
                profile_decks.ProfileDeckSaveCard(
                    selected_card_id=None,
                    card_printing_id=owned_bolt.id,
                ),
                profile_decks.ProfileDeckSaveCard(
                    selected_card_id=None,
                    card_printing_id=owned_bolt.id,
                ),
                profile_decks.ProfileDeckSaveCard(
                    selected_card_id=None,
                    card_printing_id=unowned_bolt.id,
                ),
                profile_decks.ProfileDeckSaveCard(
                    selected_card_id=None,
                    card_printing_id=plains.id,
                ),
            ],
            version=profile_decks.deck_cards_version({}),
            request_id="req-save",
            now=timestamp,
        )
    )

    assert result.card_count == 4
    assert result.has_ownership_warnings is True
    assert len(result.groups) == 2
    lightning_bolt_group = result.groups[0]
    assert lightning_bolt_group.name == "Lightning Bolt"
    assert lightning_bolt_group.total_quantity == 3
    assert lightning_bolt_group.owned_quantity == 1
    assert lightning_bolt_group.uncovered_quantity == 2
    assert lightning_bolt_group.has_ownership_warning is True
    assert lightning_bolt_group.representative_card.id == owned_bolt.id
    assert [card.card.id for card in lightning_bolt_group.selected_cards] == [
        unowned_bolt.id,
        owned_bolt.id,
        owned_bolt.id,
    ]
    assert [card.is_owned for card in lightning_bolt_group.selected_cards] == [
        False,
        False,
        True,
    ]
    plains_group = result.groups[1]
    assert plains_group.name == "Plains"
    assert plains_group.has_ownership_warning is False
    assert plains_group.owned_quantity == 1
    assert plains_group.representative_card.id == plains.id
    assert [key_card.name for key_card, _ in result.key_cards] == ["Lightning Bolt"]
    assert result.mana_curve == (0, 3, 0, 0, 0, 0, 0, 0)
    assert db.commit_count == 1
    assert db.rollback_count == 0
    assert deck.updated_at == timestamp
    saved_cards = [value for value in db.added if isinstance(value, ProfileDeckCard)]
    assert len(saved_cards) == 4
    audit = next(value for value in db.added if isinstance(value, AuditLog))
    assert audit.action == "deck.save"
    assert audit.outcome is AuditOutcome.SUCCEEDED
    assert audit.metadata_json["card_count"] == 4


def test_a_profile_deck_save_binds_fewer_values_than_asyncpg_refuses() -> None:
    # A 2 MiB save can name 34,951 new cards, and asyncpg refuses a query with more than 32,767
    # bound values (#815).
    user_id = uuid.uuid4()
    deck = make_deck(user_id=user_id)
    set_record = make_set()
    card = make_card(set_record.id, name="Lightning Bolt", collector_number="100")
    ids = {uuid.uuid4() for _ in range(32_768)}

    adding = FakeDeckSession(execute_results=[[deck]])
    with pytest.raises(profile_decks.ProfileDeckValidationError) as refused:
        asyncio.run(
            profile_decks.save_profile_deck_cards(
                adding,
                user_id=user_id,
                deck_id=deck.id,
                cards=[profile_decks.ProfileDeckSaveCard(None, printing_id) for printing_id in ids],
                version=profile_decks.deck_cards_version({}),
            )
        )
    assert refused.value.code == "card_printing_not_available"

    copies: list[object] = [
        (
            ProfileDeckCard(id=copy_id, profile_deck_id=deck.id, card_printing_id=card.id),
            card,
            set_record,
        )
        for copy_id in ids
    ]
    clearing = FakeDeckSession(execute_results=[[deck], copies])
    cleared = asyncio.run(
        profile_decks.save_profile_deck_cards(
            clearing,
            user_id=user_id,
            deck_id=deck.id,
            cards=[],
            version=profile_decks.deck_cards_version(dict.fromkeys(ids, card.id)),
        )
    )
    assert cleared.card_count == 0

    # The loaders keep what each query answers.
    other = make_card(set_record.id, name="Lightning Bolt", collector_number="250")
    printings = FakeDeckSession(execute_results=[[(card, set_record)], [(other, set_record)]])
    found = asyncio.run(profile_decks._load_card_printings(printings, card_printing_ids=ids))
    assert found == {card.id: (card, set_record), other.id: (other, set_record)}
    entries: list[object] = [
        make_profile_vault_entry(user_id=user_id, card_printing_id=printing.id, personal_quantity=1)
        for printing in (card, other)
    ]
    vault = FakeDeckSession(execute_results=[[entry] for entry in entries])
    owned = asyncio.run(
        profile_decks._load_profile_vault_entries(vault, user_id=user_id, card_printing_ids=ids)
    )
    assert owned == entries

    for name, db in {"add": adding, "clear": clearing, "vault": vault}.items():
        bound = [
            list(
                cast(Any, statement)
                .compile(dialect=POSTGRESQL_DIALECT, compile_kwargs={"render_postcompile": True})
                .params.values()
            )
            for statement in db.executed_statements
        ]
        assert max(len(values) for values in bound) <= 32_767, name
        assert ids <= {value for values in bound for value in values}, name


def test_copy_profile_deck_copies_saved_cards() -> None:
    user_id = uuid.uuid4()
    source = make_deck(user_id=user_id, name="League 60", sort_order=0)
    set_record = make_set()
    first_card = make_card(set_record.id, name="Lightning Bolt", collector_number="100")
    second_card = make_card(
        set_record.id,
        name="Plains",
        collector_number="1",
        type_line="Basic Land - Plains",
    )
    source_selected_one = ProfileDeckCard(
        id=uuid.uuid4(),
        profile_deck_id=source.id,
        card_printing_id=first_card.id,
        created_at=datetime(2026, 6, 4, 12, 0, tzinfo=UTC),
    )
    source_selected_two = ProfileDeckCard(
        id=uuid.uuid4(),
        profile_deck_id=source.id,
        card_printing_id=second_card.id,
        created_at=datetime(2026, 6, 4, 12, 1, tzinfo=UTC),
    )
    timestamp = datetime(2026, 6, 5, 10, 0, tzinfo=UTC)
    db = FakeDeckSession(
        execute_results=[
            [source],
            [source],
            [
                (source_selected_one, first_card, set_record),
                (source_selected_two, second_card, set_record),
            ],
            [],
        ]
    )

    result = asyncio.run(
        profile_decks.copy_profile_deck(
            db,
            user_id=user_id,
            deck_id=source.id,
            request_id="req-copy",
            now=timestamp,
        )
    )

    assert result.card_count == 2
    copied_deck = db.added[0]
    assert isinstance(copied_deck, ProfileDeck)
    copied_cards = [value for value in db.added if isinstance(value, ProfileDeckCard)]
    assert len(copied_cards) == 2
    assert {card.card_printing_id for card in copied_cards} == {first_card.id, second_card.id}
    assert all(card.profile_deck_id == copied_deck.id for card in copied_cards)
