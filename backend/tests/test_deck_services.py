from __future__ import annotations

import asyncio
import uuid
from datetime import UTC, datetime
from decimal import Decimal

import pytest

from app.modules.audit.models import AuditLog, AuditOutcome
from app.modules.cards.models import CardPrinting, ScryfallSet
from app.modules.decks import profile_decks
from app.modules.decks import services as deck_services
from app.modules.decks.models import ProfileDeck, ProfileDeckCard, SeasonDeck, SeasonDeckCard
from app.modules.seasons.models import (
    Season,
    SeasonParticipant,
    SeasonParticipantRole,
    SeasonParticipantStatus,
    SeasonStatus,
    WeekDay,
)
from app.modules.vault.models import ProfileVaultEntry, SeasonCardPoolEntry
from tests.support.db_fakes import FakeExecuteResult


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
        sort_order=sort_order,
        created_at=datetime(2026, 6, 4, 12, 0, tzinfo=UTC),
        updated_at=datetime(2026, 6, 4, 12, 0, tzinfo=UTC),
    )


def make_season(
    *,
    selected_set_id: uuid.UUID,
    created_by_user_id: uuid.UUID,
    deck_minimum_size: int = 40,
    max_copies_per_card: int | None = None,
) -> Season:
    return Season(
        id=uuid.uuid4(),
        name="Season One",
        status=SeasonStatus.DRAFT,
        created_by_user_id=created_by_user_id,
        selected_set_id=selected_set_id,
        season_start_date=datetime(2026, 6, 7, tzinfo=UTC).date(),
        week_start_day=WeekDay.SATURDAY,
        business_timezone="America/New_York",
        season_end_date=None,
        playoff_start_date=None,
        playoff_end_date=None,
        playoff_slots=4,
        participant_limit=8,
        deck_minimum_size=deck_minimum_size,
        max_copies_per_card=max_copies_per_card,
    )


def make_participant(
    *,
    season_id: uuid.UUID,
    user_id: uuid.UUID,
    role: SeasonParticipantRole = SeasonParticipantRole.MEMBER,
) -> SeasonParticipant:
    return SeasonParticipant(
        id=uuid.uuid4(),
        season_id=season_id,
        user_id=user_id,
        role=role,
        status=SeasonParticipantStatus.ACTIVE,
        joined_via="commissioner_action",
        joined_at=datetime(2026, 6, 4, 12, 0, tzinfo=UTC),
    )


def make_season_deck(
    *,
    season_id: uuid.UUID,
    user_id: uuid.UUID,
    name: str = "Season Build",
    sort_order: int = 0,
) -> SeasonDeck:
    return SeasonDeck(
        id=uuid.uuid4(),
        season_id=season_id,
        user_id=user_id,
        name=name,
        sort_order=sort_order,
        created_at=datetime(2026, 6, 5, 12, 0, tzinfo=UTC),
        updated_at=datetime(2026, 6, 5, 12, 0, tzinfo=UTC),
    )


def make_season_pool_entry(
    *,
    season_id: uuid.UUID,
    user_id: uuid.UUID,
    card_printing_id: uuid.UUID,
    quantity: int,
) -> SeasonCardPoolEntry:
    return SeasonCardPoolEntry(
        id=uuid.uuid4(),
        season_id=season_id,
        user_id=user_id,
        card_printing_id=card_printing_id,
        quantity=quantity,
        created_at=datetime(2026, 6, 5, 12, 0, tzinfo=UTC),
        updated_at=datetime(2026, 6, 5, 12, 0, tzinfo=UTC),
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
        deck_services.create_profile_deck(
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

    with pytest.raises(deck_services.ProfileDeckValidationError) as exc_info:
        asyncio.run(
            deck_services.create_profile_deck(
                db,
                user_id=user_id,
                name="League 60",
                minimum_legal_card_count=60,
            )
        )

    assert exc_info.value.code == "profile_deck_name_exists"
    assert db.commit_count == 0
    assert db.rollback_count == 1


def test_list_profile_decks_returns_current_user_order() -> None:
    user_id = uuid.uuid4()
    first = make_deck(user_id=user_id, name="First", sort_order=0)
    second = make_deck(user_id=user_id, name="Second", sort_order=1)
    db = FakeDeckSession(execute_results=[[first, second]])

    results = asyncio.run(deck_services.list_profile_decks(db, user_id=user_id))

    assert [result.deck.name for result in results] == ["First", "Second"]
    assert all(result.card_count == 0 for result in results)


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
        deck_services.copy_profile_deck(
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


def test_delete_profile_deck_removes_owned_deck_and_audits() -> None:
    user_id = uuid.uuid4()
    deck = make_deck(user_id=user_id, name="Delete Me")
    db = FakeDeckSession(execute_results=[[deck]])

    asyncio.run(
        deck_services.delete_profile_deck(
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


def test_reorder_profile_decks_updates_positions_and_returns_new_order() -> None:
    user_id = uuid.uuid4()
    first = make_deck(user_id=user_id, name="First", sort_order=0)
    second = make_deck(user_id=user_id, name="Second", sort_order=1)
    third = make_deck(user_id=user_id, name="Third", sort_order=2)
    timestamp = datetime(2026, 6, 4, 13, 30, tzinfo=UTC)
    db = FakeDeckSession(execute_results=[[first, second, third]])

    results = asyncio.run(
        deck_services.reorder_profile_decks(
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

    with pytest.raises(deck_services.ProfileDeckValidationError) as exc_info:
        asyncio.run(
            deck_services.reorder_profile_decks(
                db,
                user_id=user_id,
                deck_ids=[first.id],
            )
        )

    assert exc_info.value.code == "invalid_profile_deck_order"
    assert db.commit_count == 0
    assert db.rollback_count == 1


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
        deck_services.save_profile_deck_cards(
            db,
            user_id=user_id,
            deck_id=deck.id,
            cards=[
                deck_services.ProfileDeckSaveCard(
                    selected_card_id=None,
                    card_printing_id=owned_bolt.id,
                ),
                deck_services.ProfileDeckSaveCard(
                    selected_card_id=None,
                    card_printing_id=owned_bolt.id,
                ),
                deck_services.ProfileDeckSaveCard(
                    selected_card_id=None,
                    card_printing_id=unowned_bolt.id,
                ),
                deck_services.ProfileDeckSaveCard(
                    selected_card_id=None,
                    card_printing_id=plains.id,
                ),
            ],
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
    assert db.commit_count == 1
    assert db.rollback_count == 0
    assert deck.updated_at == timestamp
    saved_cards = [value for value in db.added if isinstance(value, ProfileDeckCard)]
    assert len(saved_cards) == 4
    audit = next(value for value in db.added if isinstance(value, AuditLog))
    assert audit.action == "deck.save"
    assert audit.outcome is AuditOutcome.SUCCEEDED
    assert audit.metadata_json["card_count"] == 4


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
        deck_services.copy_profile_deck(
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


def test_save_season_deck_cards_uses_season_settings_and_owned_cards() -> None:
    user_id = uuid.uuid4()
    set_record = make_set()
    season = make_season(
        selected_set_id=set_record.id,
        created_by_user_id=user_id,
        deck_minimum_size=40,
        max_copies_per_card=2,
    )
    membership = make_participant(season_id=season.id, user_id=user_id)
    deck = make_season_deck(season_id=season.id, user_id=user_id, name="Burn")
    owned_bolt = make_card(set_record.id, name="Lightning Bolt", collector_number="100")
    alt_bolt = make_card(set_record.id, name="Lightning Bolt", collector_number="250")
    plains = make_card(
        set_record.id,
        name="Plains",
        collector_number="1",
        type_line="Basic Land - Plains",
    )
    pool_entry = make_season_pool_entry(
        season_id=season.id,
        user_id=user_id,
        card_printing_id=owned_bolt.id,
        quantity=1,
    )
    timestamp = datetime(2026, 6, 5, 13, 0, tzinfo=UTC)
    db = FakeDeckSession(
        execute_results=[
            [season],
            [membership],
            [deck],
            [],
            [
                (owned_bolt, set_record),
                (alt_bolt, set_record),
                (plains, set_record),
            ],
            [pool_entry],
        ]
    )

    result = asyncio.run(
        deck_services.save_season_deck_cards(
            db,
            season_id=season.id,
            actor_user_id=user_id,
            deck_id=deck.id,
            cards=[
                deck_services.ProfileDeckSaveCard(
                    selected_card_id=None,
                    card_printing_id=owned_bolt.id,
                ),
                deck_services.ProfileDeckSaveCard(
                    selected_card_id=None,
                    card_printing_id=owned_bolt.id,
                ),
                deck_services.ProfileDeckSaveCard(
                    selected_card_id=None,
                    card_printing_id=alt_bolt.id,
                ),
                deck_services.ProfileDeckSaveCard(
                    selected_card_id=None,
                    card_printing_id=plains.id,
                ),
            ],
            request_id="req-season-save",
            now=timestamp,
        )
    )

    assert result.card_count == 4
    assert result.minimum_legal_card_count == 40
    assert result.has_minimum_size_warning is True
    assert result.minimum_size_shortfall == 36
    assert result.has_ownership_warnings is True
    assert result.has_copy_limit_warnings is True
    lightning_bolt_group = result.groups[0]
    assert lightning_bolt_group.name == "Lightning Bolt"
    assert lightning_bolt_group.total_quantity == 3
    assert lightning_bolt_group.owned_quantity == 1
    assert lightning_bolt_group.uncovered_quantity == 2
    assert lightning_bolt_group.allowed_quantity == 2
    assert lightning_bolt_group.excess_quantity == 1
    saved_cards = [value for value in db.added if isinstance(value, SeasonDeckCard)]
    assert len(saved_cards) == 4
    audit = next(value for value in db.added if isinstance(value, AuditLog))
    assert audit.action == "deck.save"
    assert audit.resource_type == "season_deck"


def test_export_season_deck_to_profile_uses_collision_safe_name() -> None:
    user_id = uuid.uuid4()
    set_record = make_set()
    season = make_season(selected_set_id=set_record.id, created_by_user_id=user_id)
    membership = make_participant(season_id=season.id, user_id=user_id)
    season_deck = make_season_deck(season_id=season.id, user_id=user_id, name="Burn")
    existing_profile = make_deck(user_id=user_id, name="Burn", sort_order=0)
    existing_copy = make_deck(user_id=user_id, name="Burn (Season Copy)", sort_order=1)
    first_card = make_card(set_record.id, name="Lightning Bolt", collector_number="100")
    second_card = make_card(
        set_record.id,
        name="Plains",
        collector_number="1",
        type_line="Basic Land - Plains",
    )
    season_card_one = SeasonDeckCard(
        id=uuid.uuid4(),
        season_deck_id=season_deck.id,
        card_printing_id=first_card.id,
        created_at=datetime(2026, 6, 5, 12, 0, tzinfo=UTC),
    )
    season_card_two = SeasonDeckCard(
        id=uuid.uuid4(),
        season_deck_id=season_deck.id,
        card_printing_id=second_card.id,
        created_at=datetime(2026, 6, 5, 12, 1, tzinfo=UTC),
    )
    timestamp = datetime(2026, 6, 5, 14, 0, tzinfo=UTC)
    db = FakeDeckSession(
        execute_results=[
            [season],
            [membership],
            [season_deck],
            [existing_profile, existing_copy],
            [
                (season_card_one, first_card, set_record),
                (season_card_two, second_card, set_record),
            ],
        ]
    )

    result = asyncio.run(
        deck_services.export_season_deck_to_profile(
            db,
            season_id=season.id,
            actor_user_id=user_id,
            deck_id=season_deck.id,
            request_id="req-season-export",
            now=timestamp,
        )
    )

    assert result.deck.name == "Burn (Season Copy 2)"
    assert result.deck.minimum_legal_card_count == season.deck_minimum_size
    assert result.card_count == 2
    copied_cards = [value for value in db.added if isinstance(value, ProfileDeckCard)]
    assert len(copied_cards) == 2
    audit = next(value for value in db.added if isinstance(value, AuditLog))
    assert audit.action == "deck.export"
    assert audit.resource_type == "season_deck"


def test_get_season_deck_allows_commissioner_to_read_member_deck() -> None:
    commissioner_id = uuid.uuid4()
    member_id = uuid.uuid4()
    set_record = make_set()
    season = make_season(selected_set_id=set_record.id, created_by_user_id=commissioner_id)
    commissioner = make_participant(
        season_id=season.id,
        user_id=commissioner_id,
        role=SeasonParticipantRole.COMMISSIONER,
    )
    member = make_participant(season_id=season.id, user_id=member_id)
    season_deck = make_season_deck(season_id=season.id, user_id=member_id, name="Member Deck")
    card = make_card(set_record.id, name="Lightning Bolt", collector_number="100")
    season_card = SeasonDeckCard(
        id=uuid.uuid4(),
        season_deck_id=season_deck.id,
        card_printing_id=card.id,
        created_at=datetime(2026, 6, 5, 12, 0, tzinfo=UTC),
    )
    pool_entry = make_season_pool_entry(
        season_id=season.id,
        user_id=member_id,
        card_printing_id=card.id,
        quantity=1,
    )
    db = FakeDeckSession(
        execute_results=[
            [season],
            [commissioner],
            [member],
            [season_deck],
            [(season_card, card, set_record)],
            [pool_entry],
        ]
    )

    result = asyncio.run(
        deck_services.get_season_deck(
            db,
            season_id=season.id,
            owner_user_id=member_id,
            actor_user_id=commissioner_id,
            deck_id=season_deck.id,
        )
    )

    assert result.deck.id == season_deck.id
    assert result.deck.user_id == member_id
    assert result.card_count == 1


def test_profile_deck_service_facade_reexports_profile_module() -> None:
    exported_names = (
        "DeckDbSession",
        "ProfileDeckCardGroupResult",
        "ProfileDeckCardResult",
        "ProfileDeckDbSession",
        "ProfileDeckNotFoundError",
        "ProfileDeckResult",
        "ProfileDeckSaveCard",
        "ProfileDeckServiceError",
        "ProfileDeckValidationError",
        "copy_profile_deck",
        "create_profile_deck",
        "delete_profile_deck",
        "get_profile_deck",
        "list_profile_decks",
        "reorder_profile_decks",
        "save_profile_deck_cards",
    )

    for name in exported_names:
        assert getattr(deck_services, name) is getattr(profile_decks, name)
