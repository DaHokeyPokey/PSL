from __future__ import annotations

import asyncio
import gzip
import json
import uuid
from collections.abc import AsyncIterator, Mapping, Sequence
from datetime import UTC, date, datetime
from decimal import Decimal
from pathlib import Path
from typing import Any, Literal

import httpx
import pytest
from fastapi.testclient import TestClient

from app import main as app_main
from app.core.config import Settings
from app.integrations.scryfall.client import ScryfallBulkFile, ScryfallClient, ScryfallClientError
from app.jobs import scryfall_sync as scryfall_sync_job
from app.jobs.scryfall_sync import run_scheduled_scryfall_sync
from app.modules.cards.models import (
    CardPrinting,
    ScryfallSet,
    ScryfallSyncRun,
    ScryfallSyncRunStatus,
)
from app.modules.cards.scryfall_sync import (
    ScryfallSyncAlreadyRunningError,
    ScryfallSyncClient,
    ScryfallSyncLockUnavailableError,
    sync_scryfall_cards,
)
from tests.support.sandbox_fakes import POSTGRESQL_DIALECT


class FakeScalarResult:
    def __init__(self, values: Sequence[object]) -> None:
        self._values = values

    def all(self) -> list[object]:
        return list(self._values)

    def first(self) -> object | None:
        return self._values[0] if self._values else None


class FakeExecuteResult:
    def __init__(self, values: Sequence[object]) -> None:
        self._values = values

    def scalars(self) -> FakeScalarResult:
        return FakeScalarResult(self._values)


class FakeSession:
    def __init__(
        self,
        *,
        existing_sets: list[ScryfallSet] | None = None,
        existing_cards: list[CardPrinting] | None = None,
        earlier_runs: list[ScryfallSyncRun] | None = None,
    ) -> None:
        self.existing_sets = existing_sets or []
        self.existing_cards = existing_cards or []
        self.earlier_runs = earlier_runs or []
        self.added: list[object] = []
        self.deleted: list[object] = []
        self.commit_count = 0
        self.rollback_count = 0
        self.flush_count = 0
        self.execute_count = 0

    def add(self, value: object) -> None:
        self.added.append(value)

    def delete(self, value: object) -> None:
        self.deleted.append(value)

    async def execute(self, statement: Any) -> FakeExecuteResult:
        self.execute_count += 1
        entity = statement.column_descriptions[0]["entity"]
        if entity is ScryfallSet:
            return FakeExecuteResult(self.existing_sets)
        if entity is CardPrinting:
            return FakeExecuteResult(self.existing_cards)
        return FakeExecuteResult(self._earlier_run_metadata(statement))

    def _earlier_run_metadata(self, statement: Any) -> list[object]:
        # Applies only the filter and order the query really asks for.
        sql = str(
            statement.compile(dialect=POSTGRESQL_DIALECT, compile_kwargs={"literal_binds": True})
        )
        runs = list(self.earlier_runs)
        if "scryfall_sync_runs.status = 'succeeded'" in sql:
            runs = [run for run in runs if run.status is ScryfallSyncRunStatus.SUCCEEDED]
        if "scryfall_sync_runs.started_at DESC" in sql:
            runs.sort(key=lambda run: run.started_at, reverse=True)
        return [run.metadata_json for run in runs]

    async def flush(self) -> None:
        self.flush_count += 1

    async def commit(self) -> None:
        self.commit_count += 1

    async def rollback(self) -> None:
        self.rollback_count += 1


class FailingCommitSession(FakeSession):
    async def commit(self) -> None:
        raise RuntimeError("database commit failed")


class FakeScryfallSyncLock:
    def __init__(self, *, available: bool = True) -> None:
        self.available = available
        self.acquired = False
        self.release_count = 0

    async def acquire(self) -> bool:
        if not self.available:
            raise ScryfallSyncLockUnavailableError()
        if self.acquired:
            return False
        self.acquired = True
        return True

    async def release(self) -> None:
        assert self.acquired
        self.acquired = False
        self.release_count += 1


BULK_UPDATED_AT = "2026-12-01T09:04:31.512+00:00"
BULK_DOWNLOAD_URI = "https://data.scryfall.io/default-cards/default-cards-20261201090431.jsonl.gz"
BULK_FILE = ScryfallBulkFile(updated_at=BULK_UPDATED_AT, download_uri=BULK_DOWNLOAD_URI)


class FakeScryfallClient:
    def __init__(
        self,
        *,
        sets: list[dict[str, object]],
        cards: list[dict[str, object]],
        bulk_file: ScryfallBulkFile = BULK_FILE,
    ) -> None:
        self.sets = sets
        self.cards = cards
        self.bulk_file = bulk_file
        self.fetch_sets_called = False
        self.downloaded_uris: list[str] = []

    async def fetch_default_cards_bulk(self) -> ScryfallBulkFile:
        return self.bulk_file

    async def fetch_sets(self) -> list[dict[str, object]]:
        self.fetch_sets_called = True
        return self.sets

    async def iter_default_cards(self, download_uri: str) -> AsyncIterator[dict[str, object]]:
        self.downloaded_uris.append(download_uri)
        for card in self.cards:
            yield card


class StreamingOnlyScryfallClient:
    def __init__(self, *, sets: list[dict[str, object]], cards: list[dict[str, object]]) -> None:
        self.sets = sets
        self.cards = cards

    async def fetch_default_cards_bulk(self) -> ScryfallBulkFile:
        return BULK_FILE

    async def fetch_sets(self) -> list[dict[str, object]]:
        return self.sets

    async def iter_default_cards(self, download_uri: str) -> AsyncIterator[dict[str, object]]:
        for card in self.cards:
            yield card


class FailingScryfallClient:
    def __init__(self, error: ScryfallClientError | None = None) -> None:
        self.error = error or ScryfallClientError()

    async def fetch_default_cards_bulk(self) -> ScryfallBulkFile:
        raise self.error

    async def fetch_sets(self) -> list[dict[str, object]]:
        raise AssertionError("sets should not be fetched after a provider failure")

    async def iter_default_cards(self, download_uri: str) -> AsyncIterator[dict[str, object]]:
        raise AssertionError("cards should not be streamed after a provider failure")
        yield {}


class UnsafeFailingScryfallClient:
    async def fetch_default_cards_bulk(self) -> ScryfallBulkFile:
        raise RuntimeError("raw provider payload with internal filtering detail")

    async def fetch_sets(self) -> list[dict[str, object]]:
        raise AssertionError("sets should not be fetched after a provider failure")

    async def iter_default_cards(self, download_uri: str) -> AsyncIterator[dict[str, object]]:
        raise AssertionError("cards should not be streamed after a provider failure")
        yield {}


def _run_sync(
    db: FakeSession,
    client: ScryfallSyncClient,
    *,
    card_batch_size: int = 1000,
) -> ScryfallSyncRun:
    return asyncio.run(
        sync_scryfall_cards(
            db,
            client=client,
            lock=FakeScryfallSyncLock(),
            card_batch_size=card_batch_size,
        )
    )


def _set_payload(**overrides: object) -> dict[str, object]:
    payload: dict[str, object] = {
        "id": str(uuid.uuid4()),
        "code": "tst",
        "mtgo_code": "tst",
        "arena_code": "tst",
        "name": "Test Set",
        "set_type": "expansion",
        "released_at": "2026-05-24",
        "card_count": 1,
        "digital": False,
        "icon_svg_uri": "https://svgs.scryfall.io/sets/tst.svg",
        "scryfall_uri": "https://scryfall.com/sets/tst",
        "search_uri": "https://api.scryfall.com/cards/search?order=set&q=e%3Atst",
    }
    payload.update(overrides)
    return payload


def _card_payload(**overrides: object) -> dict[str, object]:
    payload: dict[str, object] = {
        "id": str(uuid.uuid4()),
        "oracle_id": str(uuid.uuid4()),
        "set": "tst",
        "name": "Test Card",
        "lang": "en",
        "collector_number": "1",
        "rarity": "common",
        "mana_cost": "{1}{G}",
        "cmc": 2,
        "type_line": "Creature - Test",
        "oracle_text": "A safe test card.",
        "power": "2",
        "toughness": "2",
        "colors": ["G"],
        "color_identity": ["G"],
        "keywords": [],
        "layout": "normal",
        "image_uris": {"normal": "https://cards.scryfall.io/normal/test.jpg"},
        "legalities": {"standard": "legal"},
        "games": ["paper"],
        "finishes": ["nonfoil", "foil"],
        "digital": False,
        "oversized": False,
        "promo": False,
        "set_type": "expansion",
        "released_at": "2026-05-24",
        "updated_at": "2026-05-24T12:00:00.000+00:00",
    }
    payload.update(overrides)
    return payload


def test_sync_upserts_allowed_paper_records_without_deleting_existing_data() -> None:
    existing_set = ScryfallSet(
        id=uuid.uuid4(),
        scryfall_id=uuid.uuid4(),
        code="old",
        name="Existing Set",
        set_type="expansion",
        released_at=date(2026, 1, 1),
        digital=False,
        is_allowed_for_beta=True,
    )
    existing_card = CardPrinting(
        id=uuid.uuid4(),
        scryfall_id=uuid.uuid4(),
        set_id=existing_set.id,
        name="Existing Card",
        search_name="existing card",
        collector_number="1",
        games=["paper"],
        finishes=["nonfoil"],
        digital=False,
        oversized=False,
        promo=False,
        is_allowed_for_beta=True,
    )
    db = FakeSession(existing_sets=[existing_set], existing_cards=[existing_card])
    client = FakeScryfallClient(
        sets=[
            _set_payload(),
            _set_payload(code="ydig", digital=True),
        ],
        cards=[
            _card_payload(),
            _card_payload(name="Arena Only", set="ydig", digital=True, games=["arena"]),
            _card_payload(name="Token", layout="token", type_line="Token Creature - Test"),
        ],
    )

    sync_run = _run_sync(db, client)

    added_sets = [item for item in db.added if isinstance(item, ScryfallSet)]
    added_cards = [item for item in db.added if isinstance(item, CardPrinting)]
    assert sync_run.status is ScryfallSyncRunStatus.SUCCEEDED
    assert sync_run.sets_seen_count == 2
    assert sync_run.sets_upserted_count == 1
    assert sync_run.cards_seen_count == 3
    assert sync_run.cards_upserted_count == 1
    assert sync_run.safe_error_summary is None
    assert len(added_sets) == 1
    assert added_sets[0].code == "tst"
    assert len(added_cards) == 1
    assert added_cards[0].name == "Test Card"
    assert added_cards[0].search_name == "test card"
    assert db.deleted == []
    assert existing_card.name == "Existing Card"
    assert db.commit_count >= 1
    assert db.rollback_count == 0


def test_sync_excludes_non_beta_sets_and_cards() -> None:
    db = FakeSession()
    client = FakeScryfallClient(
        sets=[
            _set_payload(),
            _set_payload(code="pabc", set_type="promo", name="Promo Set"),
            _set_payload(code="dabc", set_type="draft_innovation", name="Draft Innovation Set"),
            _set_payload(code="ddx", set_type="duel_deck", name="Duel Deck Set"),
        ],
        cards=[
            _card_payload(),
            _card_payload(name="Promo Card", set="pabc", set_type="promo"),
            _card_payload(
                name="Draft Innovation Card",
                set="dabc",
                set_type="draft_innovation",
            ),
            _card_payload(name="Duel Deck Card", set="ddx", set_type="duel_deck"),
        ],
    )

    sync_run = _run_sync(db, client)

    added_sets = [item for item in db.added if isinstance(item, ScryfallSet)]
    added_cards = [item for item in db.added if isinstance(item, CardPrinting)]
    assert sync_run.status is ScryfallSyncRunStatus.SUCCEEDED
    assert sync_run.sets_seen_count == 4
    assert sync_run.sets_upserted_count == 1
    assert sync_run.cards_seen_count == 4
    assert sync_run.cards_upserted_count == 1
    assert [item.code for item in added_sets] == ["tst"]
    assert [item.name for item in added_cards] == ["Test Card"]


def _stored_set(scryfall_id: str, *, code: str = "tst") -> ScryfallSet:
    return ScryfallSet(
        id=uuid.uuid4(),
        scryfall_id=uuid.UUID(scryfall_id),
        code=code,
        name="Test Set",
        set_type="expansion",
        digital=False,
        is_allowed_for_beta=True,
    )


def _stored_card(scryfall_id: str, set_record: ScryfallSet) -> CardPrinting:
    return CardPrinting(
        id=uuid.uuid4(),
        scryfall_id=uuid.UUID(scryfall_id),
        set_id=set_record.id,
        name="Test Card",
        search_name="test card",
        collector_number="1",
        games=["paper"],
        finishes=["nonfoil"],
        digital=False,
        oversized=False,
        promo=False,
        is_allowed_for_beta=True,
    )


def test_sync_takes_a_stored_set_reclassified_as_blocked_out_of_play_with_its_cards() -> None:
    # #413: a stored set the filters now reject is kept, not allowed; a reject never stored
    # stays out.
    set_payload = _set_payload(set_type="funny")
    card_payload = _card_payload(set_type="funny")
    stored_set = _stored_set(str(set_payload["id"]))
    stored_card = _stored_card(str(card_payload["id"]), stored_set)
    db = FakeSession(existing_sets=[stored_set], existing_cards=[stored_card])
    client = FakeScryfallClient(
        sets=[set_payload, _set_payload(code="new", set_type="funny")],
        cards=[card_payload, _card_payload(set="new", set_type="funny")],
    )

    sync_run = _run_sync(db, client)

    assert sync_run.status is ScryfallSyncRunStatus.SUCCEEDED
    assert (stored_set.set_type, stored_set.is_allowed_for_beta) == ("funny", False)
    assert stored_card.is_allowed_for_beta is False
    assert [item for item in db.added if isinstance(item, ScryfallSet | CardPrinting)] == []
    assert (sync_run.sets_upserted_count, sync_run.cards_upserted_count) == (1, 1)
    assert (sync_run.sets_failed_count, sync_run.cards_failed_count) == (0, 0)


def test_sync_takes_a_stored_card_the_card_filter_now_rejects_out_of_play() -> None:
    card_payload = _card_payload(oversized=True)
    set_payload = _set_payload()
    stored_set = _stored_set(str(set_payload["id"]))
    stored_card = _stored_card(str(card_payload["id"]), stored_set)
    db = FakeSession(existing_sets=[stored_set], existing_cards=[stored_card])

    _run_sync(db, FakeScryfallClient(sets=[set_payload], cards=[card_payload]))

    assert stored_set.is_allowed_for_beta is True
    assert stored_card.is_allowed_for_beta is False


def test_sync_keeps_an_allowed_set_and_card_in_play_across_syncs() -> None:
    client = FakeScryfallClient(sets=[_set_payload()], cards=[_card_payload()])
    first = FakeSession()
    _run_sync(first, client)
    stored_set = next(item for item in first.added if isinstance(item, ScryfallSet))
    stored_card = next(item for item in first.added if isinstance(item, CardPrinting))

    _run_sync(FakeSession(existing_sets=[stored_set], existing_cards=[stored_card]), client)

    assert (stored_set.is_allowed_for_beta, stored_card.is_allowed_for_beta) == (True, True)


def _set_groups(set_records: Sequence[object]) -> dict[str, tuple[str | None, str | None]]:
    return {
        item.code: (item.group_code, item.group_name)
        for item in set_records
        if isinstance(item, ScryfallSet)
    }


def test_sync_stores_each_sets_top_level_scryfall_parent_as_its_group() -> None:
    existing_stardates = ScryfallSet(
        id=uuid.uuid4(),
        scryfall_id=uuid.uuid4(),
        code="sds",
        name="Stardates",
        set_type="expansion",
        digital=False,
        is_allowed_for_beta=True,
    )
    db = FakeSession(existing_sets=[existing_stardates])
    client = FakeScryfallClient(
        sets=[
            _set_payload(code="tre", name="Star Trek"),
            _set_payload(
                id=str(existing_stardates.scryfall_id),
                code="sds",
                name="Stardates",
                parent_set_code="tre",
            ),
            _set_payload(code="sdx", name="Stardates Extras", parent_set_code="sds"),
            _set_payload(code="ydig", name="Digital Parent", digital=True),
            _set_payload(code="dgc", name="Digital Child", parent_set_code="ydig"),
            _set_payload(code="pabc", name="Promo Parent", set_type="promo"),
            _set_payload(code="prc", name="Promo Child", parent_set_code="pabc"),
        ],
        cards=[_card_payload()],
    )

    sync_run = _run_sync(db, client)

    assert sync_run.status is ScryfallSyncRunStatus.SUCCEEDED
    assert _set_groups([*db.added, existing_stardates]) == {
        "tre": ("tre", "Star Trek"),
        "sds": ("tre", "Star Trek"),
        "sdx": ("tre", "Star Trek"),
        "dgc": ("ydig", "Digital Parent"),
        "prc": ("pabc", "Promo Parent"),
    }


def test_sync_ends_a_set_group_chain_at_a_missing_parent_or_a_loop() -> None:
    db = FakeSession()
    client = FakeScryfallClient(
        sets=[
            _set_payload(code="orp", name="Orphan", parent_set_code="gone"),
            _set_payload(code="lpa", name="Loop A", parent_set_code="lpb"),
            _set_payload(code="lpb", name="Loop B", parent_set_code="lpa"),
        ],
        cards=[_card_payload()],
    )

    sync_run = _run_sync(db, client)

    assert sync_run.status is ScryfallSyncRunStatus.SUCCEEDED
    assert _set_groups(db.added) == {
        "orp": ("orp", "Orphan"),
        "lpa": ("lpb", "Loop B"),
        "lpb": ("lpa", "Loop A"),
    }


def test_sync_streams_default_cards() -> None:
    db = FakeSession()
    client = StreamingOnlyScryfallClient(
        sets=[_set_payload()],
        cards=[_card_payload(name="Streaming Test Card")],
    )

    sync_run = _run_sync(db, client, card_batch_size=1)

    added_cards = [item for item in db.added if isinstance(item, CardPrinting)]
    assert sync_run.status is ScryfallSyncRunStatus.SUCCEEDED
    assert sync_run.cards_seen_count == 1
    assert sync_run.cards_upserted_count == 1
    assert len(added_cards) == 1
    assert added_cards[0].name == "Streaming Test Card"


def test_sync_preserves_face_images_for_transform_cards() -> None:
    db = FakeSession()
    client = FakeScryfallClient(
        sets=[_set_payload(code="tla", name="Avatar: The Last Airbender")],
        cards=[
            _card_payload(
                name="Aang, at the Crossroads // Aang, Destined Savior",
                set="tla",
                layout="transform",
                image_uris=None,
                card_faces=[
                    {
                        "name": "Aang, at the Crossroads",
                        "mana_cost": "{2}{G}{W}{U}",
                        "type_line": "Legendary Creature - Human Avatar",
                        "oracle_text": "Front face text.",
                        "power": "4",
                        "toughness": "4",
                        "colors": ["G", "W", "U"],
                        "color_identity": ["G", "W", "U"],
                        "keywords": ["Vigilance"],
                        "image_uris": {
                            "small": "https://cards.scryfall.io/small/front/aang.jpg",
                            "normal": "https://cards.scryfall.io/normal/front/aang.jpg",
                        },
                    },
                    {
                        "name": "Aang, Destined Savior",
                        "mana_cost": "",
                        "type_line": "Legendary Creature - Avatar",
                        "oracle_text": "Back face text.",
                        "power": "5",
                        "toughness": "5",
                        "colors": ["W", "U"],
                        "color_identity": ["G", "W", "U"],
                        "keywords": ["Flying"],
                        "image_uris": {
                            "small": "https://cards.scryfall.io/small/back/aang.jpg",
                            "normal": "https://cards.scryfall.io/normal/back/aang.jpg",
                        },
                    },
                ],
            )
        ],
    )

    sync_run = _run_sync(db, client)

    added_cards = [item for item in db.added if isinstance(item, CardPrinting)]
    assert sync_run.status is ScryfallSyncRunStatus.SUCCEEDED
    assert len(added_cards) == 1
    assert added_cards[0].image_uris == {
        "small": "https://cards.scryfall.io/small/front/aang.jpg",
        "normal": "https://cards.scryfall.io/normal/front/aang.jpg",
        "faces": [
            {
                "small": "https://cards.scryfall.io/small/front/aang.jpg",
                "normal": "https://cards.scryfall.io/normal/front/aang.jpg",
                "name": "Aang, at the Crossroads",
                "mana_cost": "{2}{G}{W}{U}",
                "type_line": "Legendary Creature - Human Avatar",
                "oracle_text": "Front face text.",
                "power": "4",
                "toughness": "4",
                "colors": ["G", "W", "U"],
                "color_identity": ["G", "W", "U"],
                "keywords": ["Vigilance"],
            },
            {
                "small": "https://cards.scryfall.io/small/back/aang.jpg",
                "normal": "https://cards.scryfall.io/normal/back/aang.jpg",
                "name": "Aang, Destined Savior",
                "type_line": "Legendary Creature - Avatar",
                "oracle_text": "Back face text.",
                "power": "5",
                "toughness": "5",
                "colors": ["W", "U"],
                "color_identity": ["G", "W", "U"],
                "keywords": ["Flying"],
            },
        ],
    }


def _two_faced_card_payload() -> dict[str, object]:
    # Scryfall gives a two-faced card its colors and mana cost on each face, not on the card.
    payload = _card_payload(
        name="Ojer Taq, Deepest Foundation // Temple of Civilization",
        layout="transform",
        image_uris=None,
        card_faces=[
            {"name": "Ojer Taq, Deepest Foundation", "mana_cost": "{4}{W}{W}", "colors": ["W"]},
            {"name": "Temple of Civilization", "mana_cost": "", "colors": []},
        ],
    )
    del payload["colors"], payload["mana_cost"]
    return payload


def test_sync_saves_a_two_faced_cards_front_face_colors_and_a_cards_own_colors_first() -> None:
    db = FakeSession()
    split_card = _card_payload(
        name="Fire // Ice",
        layout="split",
        colors=["R", "U"],
        card_faces=[{"name": "Fire", "colors": ["R"]}, {"name": "Ice", "colors": ["U"]}],
    )

    client = FakeScryfallClient(
        sets=[_set_payload()], cards=[_two_faced_card_payload(), split_card]
    )

    _run_sync(db, client)

    added = [item for item in db.added if isinstance(item, CardPrinting)]
    # The front face's colors, as its mana cost already is (#835).
    assert [(card.name, card.mana_cost, card.colors) for card in added] == [
        ("Ojer Taq, Deepest Foundation // Temple of Civilization", "{4}{W}{W}", ["W"]),
        ("Fire // Ice", "{1}{G}", ["R", "U"]),
    ]


def test_sync_corrects_a_two_faced_card_saved_as_colorless() -> None:
    card_payload = _two_faced_card_payload()
    set_payload = _set_payload()
    stored_set = _stored_set(str(set_payload["id"]))
    stored_card = _stored_card(str(card_payload["id"]), stored_set)
    # As the sync before #835 saved it.
    stored_card.colors = []
    db = FakeSession(existing_sets=[stored_set], existing_cards=[stored_card])

    _run_sync(db, FakeScryfallClient(sets=[set_payload], cards=[card_payload]))

    assert stored_card.colors == ["W"]


ONE_IMAGE = {"normal": "https://cards.scryfall.io/normal/front/halves.jpg"}

# Scryfall gives these cards one image for the whole card and each half's text on its half only.
ONE_IMAGE_CARDS: dict[str, tuple[str, list[dict[str, object]]]] = {
    "split": (
        "Alive // Well",
        [
            {
                "name": "Alive",
                "mana_cost": "{3}{G}",
                "type_line": "Sorcery",
                "oracle_text": "Create a 3/3 green Centaur creature token.",
                "colors": ["G"],
            },
            {
                "name": "Well",
                "mana_cost": "{W}",
                "type_line": "Sorcery",
                "oracle_text": "You gain 2 life for each creature you control.",
                "colors": ["W"],
            },
        ],
    ),
    "adventure": (
        "Animating Faerie // Bring to Life",
        [
            {
                "name": "Animating Faerie",
                "mana_cost": "{2}{U}",
                "type_line": "Creature - Faerie",
                "oracle_text": "Flying",
                "power": "2",
                "toughness": "2",
                "keywords": ["Flying"],
            },
            {
                "name": "Bring to Life",
                "mana_cost": "{2}{U}",
                "type_line": "Sorcery - Adventure",
                "oracle_text": "Target noncreature artifact you control becomes a 0/0 artifact creature.",
            },
        ],
    ),
    "flip": (
        "Akki Lavarunner // Tok-Tok, Volcano Born",
        [
            {
                "name": "Akki Lavarunner",
                "mana_cost": "{3}{R}",
                "type_line": "Creature - Goblin Warrior",
                "oracle_text": "Haste\nWhenever Akki Lavarunner deals damage to an opponent, flip it.",
                "power": "1",
                "toughness": "1",
            },
            {
                "name": "Tok-Tok, Volcano Born",
                "mana_cost": "",
                "type_line": "Legendary Creature - Goblin Shaman",
                "oracle_text": "Protection from red",
                "power": "2",
                "toughness": "2",
            },
        ],
    ),
    "prepare": (
        "Test Preparer // Test Prepared Spell",
        [
            {
                "name": "Test Preparer",
                "mana_cost": "{1}{B}",
                "type_line": "Creature - Test",
                "oracle_text": "Prepare it.",
                "power": "2",
                "toughness": "1",
            },
            {
                "name": "Test Prepared Spell",
                "mana_cost": "{B}",
                "type_line": "Instant",
                "oracle_text": "Draw a card.",
            },
        ],
    ),
}


def _one_image_card_payload(layout: str) -> dict[str, object]:
    name, halves = ONE_IMAGE_CARDS[layout]
    payload = _card_payload(name=name, layout=layout, image_uris=ONE_IMAGE, card_faces=halves)
    # As on Scryfall: the halves' rules text and stats are on the halves, not on the card.
    del payload["oracle_text"], payload["power"], payload["toughness"]
    return payload


@pytest.mark.parametrize("layout", ["split", "adventure", "flip", "prepare"])
def test_sync_keeps_every_half_of_a_one_image_card_apart_from_its_faces(layout: str) -> None:
    db = FakeSession()

    _run_sync(
        db, FakeScryfallClient(sets=[_set_payload()], cards=[_one_image_card_payload(layout)])
    )

    [card] = [item for item in db.added if isinstance(item, CardPrinting)]
    _, halves = ONE_IMAGE_CARDS[layout]
    # Every half's name, cost, type, rules text and stats (a flipped side's too); an empty cost is left out.
    assert card.image_uris == {
        **ONE_IMAGE,
        "parts": [{key: value for key, value in half.items() if value != ""} for half in halves],
    }
    # No "faces": the halves share one image, so the card does not flip. The card's own text stays its first half's.
    assert (card.oracle_text, card.power, card.toughness) == (
        halves[0]["oracle_text"],
        halves[0].get("power"),
        halves[0].get("toughness"),
    )


def test_sync_adds_the_halves_to_a_split_card_saved_without_them() -> None:
    card_payload = _one_image_card_payload("split")
    set_payload = _set_payload()
    stored_set = _stored_set(str(set_payload["id"]))
    stored_card = _stored_card(str(card_payload["id"]), stored_set)
    # As the sync before #838 saved it.
    stored_card.image_uris = dict(ONE_IMAGE)
    db = FakeSession(existing_sets=[stored_set], existing_cards=[stored_card])

    _run_sync(db, FakeScryfallClient(sets=[set_payload], cards=[card_payload]))

    assert stored_card.image_uris == {**ONE_IMAGE, "parts": ONE_IMAGE_CARDS["split"][1]}


def test_sync_saves_no_halves_whose_faces_carry_no_text() -> None:
    db = FakeSession()
    # Malformed metadata: faces with no name, cost, type, rules text or stats.
    faces = [{"object": "card_face", "colors": ["G"]}, {"object": "card_face"}]
    card_payload = _card_payload(layout="split", image_uris=ONE_IMAGE, card_faces=faces)

    _run_sync(db, FakeScryfallClient(sets=[_set_payload()], cards=[card_payload]))

    [card] = [item for item in db.added if isinstance(item, CardPrinting)]
    # No empty halves to hide the card's own text behind.
    assert (card.image_uris, card.oracle_text) == (ONE_IMAGE, "A safe test card.")


def test_sync_commits_card_batches_while_importing_stream() -> None:
    db = FakeSession()
    client = StreamingOnlyScryfallClient(
        sets=[_set_payload()],
        cards=[
            _card_payload(name="Batch Card 1"),
            _card_payload(name="Batch Card 2"),
            _card_payload(name="Batch Card 3"),
        ],
    )

    sync_run = _run_sync(db, client, card_batch_size=2)

    assert sync_run.status is ScryfallSyncRunStatus.SUCCEEDED
    assert sync_run.cards_seen_count == 3
    assert sync_run.cards_upserted_count == 3
    assert db.commit_count >= 3
    assert db.rollback_count == 0


OLDER_BULK_UPDATED_AT = "2026-11-30T09:01:12.000+00:00"


def _earlier_run(
    status: ScryfallSyncRunStatus,
    bulk_updated_at: str | None,
    *,
    day: int,
) -> ScryfallSyncRun:
    return ScryfallSyncRun(
        id=uuid.uuid4(),
        status=status,
        started_at=datetime(2026, 11, day, 10, tzinfo=UTC),
        metadata_json={"source": "scryfall", "card_bulk_updated_at": bulk_updated_at},
    )


def test_first_sync_reads_the_whole_bulk_file_and_records_which_file_it_read() -> None:
    db = FakeSession()
    client = FakeScryfallClient(
        sets=[_set_payload()],
        cards=[_card_payload(), _card_payload(name="Second Card")],
    )

    sync_run = _run_sync(db, client, card_batch_size=1)

    assert sync_run.status is ScryfallSyncRunStatus.SUCCEEDED
    assert client.downloaded_uris == [BULK_DOWNLOAD_URI]
    assert (sync_run.sets_upserted_count, sync_run.cards_upserted_count) == (1, 2)
    assert sync_run.metadata_json["card_bulk_updated_at"] == BULK_UPDATED_AT
    assert sync_run.metadata_json["card_bulk_download_uri"] == BULK_DOWNLOAD_URI


def test_sync_stops_without_downloading_when_the_last_successful_run_read_the_same_file() -> None:
    db = FakeSession(
        earlier_runs=[
            _earlier_run(ScryfallSyncRunStatus.SUCCEEDED, OLDER_BULK_UPDATED_AT, day=29),
            _earlier_run(ScryfallSyncRunStatus.SUCCEEDED, BULK_UPDATED_AT, day=30),
        ]
    )
    client = FakeScryfallClient(sets=[_set_payload()], cards=[_card_payload()])

    sync_run = _run_sync(db, client)

    assert sync_run.status is ScryfallSyncRunStatus.SUCCEEDED
    assert sync_run.finished_at is not None
    assert sync_run.safe_error_summary is None
    assert (client.fetch_sets_called, client.downloaded_uris) == (False, [])
    assert (sync_run.sets_seen_count, sync_run.sets_upserted_count) == (0, 0)
    assert (sync_run.cards_seen_count, sync_run.cards_upserted_count) == (0, 0)
    assert not any(isinstance(item, ScryfallSet | CardPrinting) for item in db.added)
    assert sync_run.metadata_json["card_bulk_updated_at"] == BULK_UPDATED_AT
    assert sync_run.metadata_json["card_bulk_download_uri"] == BULK_DOWNLOAD_URI
    assert db.commit_count >= 1


def test_sync_of_a_newer_bulk_file_writes_only_new_and_changed_records() -> None:
    set_payload = _set_payload()
    unchanged_card = _card_payload(name="Unchanged Card")
    changed_card = _card_payload(name="Changed Card")
    first = FakeSession()
    _run_sync(first, FakeScryfallClient(sets=[set_payload], cards=[unchanged_card, changed_card]))
    stored_set = next(item for item in first.added if isinstance(item, ScryfallSet))
    stored_cards = {item.name: item for item in first.added if isinstance(item, CardPrinting)}
    db = FakeSession(
        existing_sets=[stored_set],
        existing_cards=list(stored_cards.values()),
        earlier_runs=[_earlier_run(ScryfallSyncRunStatus.SUCCEEDED, OLDER_BULK_UPDATED_AT, day=30)],
    )
    client = FakeScryfallClient(
        sets=[set_payload],
        cards=[
            unchanged_card,
            {**changed_card, "oracle_text": "Errata text."},
            _card_payload(name="New Card"),
        ],
    )

    sync_run = _run_sync(db, client)

    assert sync_run.status is ScryfallSyncRunStatus.SUCCEEDED
    assert client.downloaded_uris == [BULK_DOWNLOAD_URI]
    assert (sync_run.sets_seen_count, sync_run.sets_upserted_count) == (1, 0)
    assert (sync_run.cards_seen_count, sync_run.cards_upserted_count) == (3, 2)
    assert stored_cards["Changed Card"].oracle_text == "Errata text."
    assert stored_cards["Unchanged Card"].oracle_text == "A safe test card."
    assert [item.name for item in db.added if isinstance(item, CardPrinting)] == ["New Card"]
    assert db.deleted == []


def test_a_failed_runs_bulk_file_does_not_count_as_already_read() -> None:
    db = FakeSession(
        earlier_runs=[
            _earlier_run(ScryfallSyncRunStatus.SUCCEEDED, OLDER_BULK_UPDATED_AT, day=29),
            _earlier_run(ScryfallSyncRunStatus.FAILED, BULK_UPDATED_AT, day=30),
        ]
    )
    client = FakeScryfallClient(sets=[_set_payload()], cards=[_card_payload()])

    sync_run = _run_sync(db, client)

    assert sync_run.status is ScryfallSyncRunStatus.SUCCEEDED
    assert client.downloaded_uris == [BULK_DOWNLOAD_URI]
    assert sync_run.cards_upserted_count == 1


def test_sync_fails_on_a_new_bulk_file_with_no_cards_and_reads_the_corrected_file() -> None:
    set_payload = _set_payload()
    stored_payload = _card_payload(name="Stored Card")
    first = FakeSession()
    _run_sync(first, FakeScryfallClient(sets=[set_payload], cards=[stored_payload]))
    stored_set = next(item for item in first.added if isinstance(item, ScryfallSet))
    stored_card = next(item for item in first.added if isinstance(item, CardPrinting))
    earlier_run = _earlier_run(ScryfallSyncRunStatus.SUCCEEDED, OLDER_BULK_UPDATED_AT, day=30)
    db = FakeSession(
        existing_sets=[stored_set], existing_cards=[stored_card], earlier_runs=[earlier_run]
    )

    # Errata in the set, so the run writes something even though the card file is empty.
    empty_run = _run_sync(
        db, FakeScryfallClient(sets=[{**set_payload, "name": "Renamed Set"}], cards=[])
    )

    assert empty_run.status is ScryfallSyncRunStatus.FAILED
    assert empty_run.safe_error_summary == "Scryfall sent a card file with no cards."
    assert empty_run.finished_at is not None
    assert (empty_run.cards_seen_count, empty_run.cards_upserted_count) == (0, 0)
    assert empty_run.metadata_json["card_bulk_updated_at"] == BULK_UPDATED_AT
    assert stored_set.name == "Renamed Set"
    assert (stored_card.name, stored_card.is_allowed_for_beta) == ("Stored Card", True)
    assert not any(isinstance(item, CardPrinting) for item in db.added)
    assert db.deleted == []

    retry_db = FakeSession(
        existing_sets=[stored_set],
        existing_cards=[stored_card],
        earlier_runs=[earlier_run, empty_run],
    )
    corrected_client = FakeScryfallClient(
        sets=[set_payload], cards=[stored_payload, _card_payload(name="New Card")]
    )

    corrected_run = _run_sync(retry_db, corrected_client)

    assert corrected_client.downloaded_uris == [BULK_DOWNLOAD_URI]
    assert corrected_run.status is ScryfallSyncRunStatus.SUCCEEDED
    assert corrected_run.safe_error_summary is None
    assert [item.name for item in retry_db.added if isinstance(item, CardPrinting)] == ["New Card"]


def test_sync_succeeds_when_a_new_bulk_files_cards_need_no_writing() -> None:
    set_payload = _set_payload()
    stored_payload = _card_payload()
    first = FakeSession()
    _run_sync(first, FakeScryfallClient(sets=[set_payload], cards=[stored_payload]))
    db = FakeSession(
        existing_sets=[item for item in first.added if isinstance(item, ScryfallSet)],
        existing_cards=[item for item in first.added if isinstance(item, CardPrinting)],
        earlier_runs=[_earlier_run(ScryfallSyncRunStatus.SUCCEEDED, OLDER_BULK_UPDATED_AT, day=30)],
    )
    # One card already stored as is, and one the card filter rejects.
    cards = [stored_payload, _card_payload(digital=True, games=["arena"], set="ydig")]

    sync_run = _run_sync(db, FakeScryfallClient(sets=[set_payload], cards=cards))

    assert sync_run.status is ScryfallSyncRunStatus.SUCCEEDED
    assert sync_run.safe_error_summary is None
    assert (sync_run.cards_seen_count, sync_run.cards_upserted_count) == (2, 0)


def test_sync_always_reads_a_bulk_file_without_an_updated_at() -> None:
    db = FakeSession(earlier_runs=[_earlier_run(ScryfallSyncRunStatus.SUCCEEDED, None, day=30)])
    client = FakeScryfallClient(
        sets=[_set_payload()],
        cards=[_card_payload()],
        bulk_file=ScryfallBulkFile(updated_at=None, download_uri=BULK_DOWNLOAD_URI),
    )

    sync_run = _run_sync(db, client)

    assert client.downloaded_uris == [BULK_DOWNLOAD_URI]
    assert sync_run.cards_upserted_count == 1


def test_scryfall_client_retries_transient_failures_with_safe_headers() -> None:
    attempts = 0
    delays: list[float] = []

    async def sleep(delay: float) -> None:
        delays.append(delay)

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal attempts
        attempts += 1
        assert request.headers["user-agent"].startswith("PSL/")
        assert "application/json" in request.headers["accept"]
        if attempts < 3:
            return httpx.Response(503, json={"details": "temporary provider internals"})
        return httpx.Response(200, json={"object": "list", "data": [_set_payload()]})

    async def run_client() -> list[Mapping[str, Any]]:
        transport = httpx.MockTransport(handler)
        async with httpx.AsyncClient(transport=transport) as http_client:
            client = ScryfallClient(http_client=http_client, sleep=sleep)
            return await client.fetch_sets()

    sets = asyncio.run(run_client())

    assert attempts == 3
    assert delays == [1.0, 2.0]
    assert sets == [_set_payload(id=sets[0]["id"])]


@pytest.mark.parametrize(
    "download_uri",
    [
        "https://data.scryfall.io/default-cards/default-cards-20260810210522.jsonl.gz",
        "https://data.scryfall.io:443/default-cards/default-cards-20260810210522.jsonl.gz",
    ],
)
@pytest.mark.parametrize("labelled_content_encoding", [False, True])
def test_scryfall_client_downloads_default_cards_bulk_file(
    download_uri: str,
    labelled_content_encoding: bool,
) -> None:
    seen_paths: list[str] = []
    expected_cards = [_card_payload(), _card_payload(name="Second Card")]

    async def no_sleep(delay: float) -> None:
        del delay

    def handler(request: httpx.Request) -> httpx.Response:
        seen_paths.append(request.url.path)
        if request.url.path == "/bulk-data/default-cards":
            # Scryfall's bulk metadata no longer has download_uri, only the gzipped JSON Lines link.
            return httpx.Response(
                200,
                json={
                    "object": "bulk_data",
                    "type": "default_cards",
                    "updated_at": "2026-08-10T21:05:22.415+00:00",
                    "jsonl_download_uri": download_uri,
                },
            )
        if request.url.path == "/default-cards/default-cards-20260810210522.jsonl.gz":
            # The file is gzip either way; a server labelling it Content-Encoding makes httpx gunzip it first.
            headers = {"Content-Encoding": "gzip"} if labelled_content_encoding else {}
            return httpx.Response(
                200, stream=httpx.ByteStream(_gzip_jsonl(expected_cards)), headers=headers
            )
        return httpx.Response(404, json={"details": "not found"})

    async def run_client() -> tuple[ScryfallBulkFile, list[Mapping[str, Any]]]:
        transport = httpx.MockTransport(handler)
        async with httpx.AsyncClient(transport=transport) as http_client:
            client = ScryfallClient(http_client=http_client, sleep=no_sleep)
            bulk_file = await client.fetch_default_cards_bulk()
            return bulk_file, [
                card async for card in client.iter_default_cards(bulk_file.download_uri)
            ]

    bulk_file, cards = asyncio.run(run_client())

    assert seen_paths == [
        "/bulk-data/default-cards",
        "/default-cards/default-cards-20260810210522.jsonl.gz",
    ]
    assert bulk_file == ScryfallBulkFile(
        updated_at="2026-08-10T21:05:22.415+00:00", download_uri=download_uri
    )
    assert cards == expected_cards


@pytest.mark.parametrize("updated_at", [None, 20260810, "", "yesterday"])
def test_scryfall_client_keeps_no_bulk_updated_at_that_is_not_a_timestamp(
    updated_at: object,
) -> None:
    download_uri = "https://data.scryfall.io/default-cards/default-cards-20260810210522.jsonl.gz"

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200, json={"updated_at": updated_at, "jsonl_download_uri": download_uri}
        )

    async def run_client() -> ScryfallBulkFile:
        transport = httpx.MockTransport(handler)
        async with httpx.AsyncClient(transport=transport) as http_client:
            return await ScryfallClient(http_client=http_client).fetch_default_cards_bulk()

    assert asyncio.run(run_client()) == ScryfallBulkFile(updated_at=None, download_uri=download_uri)


async def _read_default_cards(client: ScryfallClient) -> list[Mapping[str, Any]]:
    bulk_file = await client.fetch_default_cards_bulk()
    return [card async for card in client.iter_default_cards(bulk_file.download_uri)]


def _gzip_jsonl(cards: Sequence[Mapping[str, Any]]) -> bytes:
    return gzip.compress("".join(json.dumps(card) + "\n" for card in cards).encode())


def _read_bulk_download(
    body: bytes,
    *,
    labelled_content_encoding: bool,
) -> list[Mapping[str, Any]]:
    async def no_sleep(delay: float) -> None:
        del delay

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/bulk-data/default-cards":
            return httpx.Response(
                200,
                json={
                    "jsonl_download_uri": (
                        "https://data.scryfall.io/default-cards/"
                        "default-cards-20260810210522.jsonl.gz"
                    )
                },
            )
        headers = {"Content-Encoding": "gzip"} if labelled_content_encoding else {}
        # stream= keeps the body unread, as on the network; content= would pre-read it.
        return httpx.Response(200, stream=httpx.ByteStream(body), headers=headers)

    async def run_client() -> list[Mapping[str, Any]]:
        transport = httpx.MockTransport(handler)
        async with httpx.AsyncClient(transport=transport) as http_client:
            client = ScryfallClient(http_client=http_client, sleep=no_sleep)
            return await _read_default_cards(client)

    return asyncio.run(run_client())


@pytest.mark.parametrize("labelled_content_encoding", [False, True])
@pytest.mark.parametrize(
    "cut_bytes",
    # 8 drops only the gzip trailer, so every card still decodes; 12 also cuts card data.
    [8, 12],
)
def test_scryfall_client_rejects_truncated_bulk_download(
    labelled_content_encoding: bool,
    cut_bytes: int,
) -> None:
    truncated_file = _gzip_jsonl([_card_payload(), _card_payload()])[:-cut_bytes]

    with pytest.raises(ScryfallClientError) as exc_info:
        _read_bulk_download(truncated_file, labelled_content_encoding=labelled_content_encoding)

    assert str(exc_info.value) == "Scryfall request failed."


@pytest.mark.parametrize("labelled_content_encoding", [False, True])
def test_scryfall_client_reads_every_gzip_member_of_bulk_download(
    labelled_content_encoding: bool,
) -> None:
    first_card = _card_payload()
    second_card = _card_payload(name="Second Card")
    # gzip allows members back to back; a reader that stops after the first loses cards silently.
    body = _gzip_jsonl([first_card]) + _gzip_jsonl([second_card])

    cards = _read_bulk_download(body, labelled_content_encoding=labelled_content_encoding)

    assert cards == [first_card, second_card]


@pytest.mark.parametrize("content", [b"", b"\n \n\r\n"])
def test_scryfall_client_yields_no_cards_from_a_valid_bulk_download_without_records(
    content: bytes,
) -> None:
    # The file itself is valid gzip; the sync decides that a card file with no cards is a failure.
    assert _read_bulk_download(gzip.compress(content), labelled_content_encoding=False) == []


def test_scryfall_client_reads_a_last_card_without_a_trailing_newline() -> None:
    cards = [_card_payload(), _card_payload(name="Last Card")]
    body = gzip.compress("\n".join(json.dumps(card) for card in cards).encode())

    assert _read_bulk_download(body, labelled_content_encoding=False) == cards


def test_scryfall_client_rejects_unsupported_bulk_download_encoding() -> None:
    async def no_sleep(delay: float) -> None:
        del delay

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/bulk-data/default-cards":
            return httpx.Response(
                200,
                json={
                    "jsonl_download_uri": (
                        "https://data.scryfall.io/default-cards/"
                        "default-cards-20260810210522.jsonl.gz"
                    )
                },
            )
        assert request.headers["Accept-Encoding"] == "gzip"
        return httpx.Response(
            200,
            stream=httpx.ByteStream(_gzip_jsonl([_card_payload()])),
            headers={"Content-Encoding": "br"},
        )

    async def run_client() -> None:
        transport = httpx.MockTransport(handler)
        async with httpx.AsyncClient(transport=transport) as http_client:
            client = ScryfallClient(http_client=http_client, sleep=no_sleep)
            await _read_default_cards(client)

    with pytest.raises(ScryfallClientError) as exc_info:
        asyncio.run(run_client())

    assert str(exc_info.value) == "Scryfall request failed."


@pytest.mark.parametrize(
    "download_uri",
    [
        "http://data.scryfall.io/default-cards/default-cards.jsonl.gz",
        "https://127.0.0.1/default-cards/default-cards.jsonl.gz",
        "https://10.0.0.1/default-cards/default-cards.jsonl.gz",
        "https://169.254.169.254/default-cards/default-cards.jsonl.gz",
        "https://[::1]/default-cards/default-cards.jsonl.gz",
        "https://example.com/default-cards/default-cards.jsonl.gz",
        "https://data.scryfall.io.example.com/default-cards/default-cards.jsonl.gz",
        "https://user:secret@data.scryfall.io/default-cards/default-cards.jsonl.gz",
        "https://data.scryfall.io:8443/default-cards/default-cards.jsonl.gz",
        "https://data.scryfall.io:not-a-port/default-cards/default-cards.jsonl.gz",
        "data.scryfall.io/default-cards/default-cards.jsonl.gz",
        "https://data.scryfall.io/default-cards/default-cards.jsonl.gz?token=secret",
        "https://data.scryfall.io/default-cards/default-cards.jsonl.gz#fragment",
        "https://data.scryfall.io/other/default-cards.jsonl.gz",
    ],
)
def test_scryfall_client_rejects_invalid_bulk_download_urls(download_uri: str) -> None:
    seen_urls: list[str] = []

    async def no_sleep(delay: float) -> None:
        del delay

    def handler(request: httpx.Request) -> httpx.Response:
        seen_urls.append(str(request.url))
        if request.url.path == "/bulk-data/default-cards":
            return httpx.Response(200, json={"jsonl_download_uri": download_uri})
        pytest.fail("invalid bulk download target was requested")

    async def run_client() -> None:
        transport = httpx.MockTransport(handler)
        async with httpx.AsyncClient(transport=transport) as http_client:
            client = ScryfallClient(http_client=http_client, sleep=no_sleep)
            await _read_default_cards(client)

    async def stream_directly() -> None:
        transport = httpx.MockTransport(handler)
        async with httpx.AsyncClient(transport=transport) as http_client:
            client = ScryfallClient(http_client=http_client, sleep=no_sleep)
            async for _card in client.iter_default_cards(download_uri):
                pass

    with pytest.raises(ScryfallClientError) as exc_info:
        asyncio.run(run_client())

    assert str(exc_info.value) == "Scryfall bulk download target is invalid."
    assert "secret" not in str(exc_info.value)
    assert seen_urls == ["https://api.scryfall.com/bulk-data/default-cards"]

    with pytest.raises(ScryfallClientError, match="Scryfall bulk download target is invalid."):
        asyncio.run(stream_directly())
    assert seen_urls == ["https://api.scryfall.com/bulk-data/default-cards"]


def test_scryfall_client_does_not_follow_bulk_download_redirects() -> None:
    seen_urls: list[str] = []

    async def no_sleep(delay: float) -> None:
        del delay

    def handler(request: httpx.Request) -> httpx.Response:
        seen_urls.append(str(request.url))
        if request.url.path == "/bulk-data/default-cards":
            return httpx.Response(
                200,
                json={
                    "jsonl_download_uri": (
                        "https://data.scryfall.io/default-cards/"
                        "default-cards-20260810210522.jsonl.gz"
                    )
                },
            )
        if request.url.path == "/default-cards/default-cards-20260810210522.jsonl.gz":
            return httpx.Response(
                302,
                headers={"Location": "https://example.com/escaped.jsonl.gz"},
            )
        pytest.fail("redirect target was requested")

    async def run_client() -> None:
        transport = httpx.MockTransport(handler)
        async with httpx.AsyncClient(
            transport=transport,
            follow_redirects=True,
        ) as http_client:
            client = ScryfallClient(http_client=http_client, sleep=no_sleep)
            await _read_default_cards(client)

    with pytest.raises(ScryfallClientError) as exc_info:
        asyncio.run(run_client())

    assert "example.com" not in str(exc_info.value)
    assert seen_urls == [
        "https://api.scryfall.com/bulk-data/default-cards",
        "https://data.scryfall.io/default-cards/default-cards-20260810210522.jsonl.gz",
    ]


def test_scryfall_client_errors_hide_raw_provider_payloads() -> None:
    async def no_sleep(delay: float) -> None:
        del delay

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            400,
            json={"details": "raw provider payload with internal filtering detail"},
        )

    async def run_client() -> None:
        transport = httpx.MockTransport(handler)
        async with httpx.AsyncClient(transport=transport) as http_client:
            client = ScryfallClient(http_client=http_client, sleep=no_sleep)
            await client.fetch_sets()

    with pytest.raises(ScryfallClientError) as exc_info:
        asyncio.run(run_client())

    assert "Scryfall request failed." in str(exc_info.value)
    assert "raw provider payload" not in str(exc_info.value)


def test_sync_records_safe_failed_status_when_provider_fetch_fails() -> None:
    db = FakeSession()

    sync_run = _run_sync(db, FailingScryfallClient())

    assert sync_run.status is ScryfallSyncRunStatus.FAILED
    assert sync_run.safe_error_summary == "Scryfall request failed."
    assert sync_run.sets_seen_count == 0
    assert sync_run.cards_seen_count == 0
    assert not any(isinstance(item, ScryfallSet | CardPrinting) for item in db.added)
    assert db.deleted == []
    assert db.rollback_count == 1
    assert db.commit_count >= 1


def test_sync_preserves_safe_invalid_bulk_target_summary() -> None:
    db = FakeSession()

    sync_run = _run_sync(
        db,
        FailingScryfallClient(
            ScryfallClientError("Scryfall bulk download target is invalid.")
        ),
    )

    assert sync_run.status is ScryfallSyncRunStatus.FAILED
    assert sync_run.safe_error_summary == "Scryfall bulk download target is invalid."
    assert "secret" not in sync_run.safe_error_summary


def test_sync_hides_unexpected_exception_details_from_safe_status() -> None:
    db = FakeSession()

    sync_run = _run_sync(db, UnsafeFailingScryfallClient())

    assert sync_run.status is ScryfallSyncRunStatus.FAILED
    assert sync_run.safe_error_summary == "Scryfall sync failed."
    assert "raw provider payload" not in str(sync_run.safe_error_summary)


def test_sync_commits_valid_records_and_marks_run_failed_for_malformed_records() -> None:
    db = FakeSession()
    client = FakeScryfallClient(
        sets=[
            _set_payload(),
            _set_payload(id="not-a-uuid", code="bad"),
        ],
        cards=[
            _card_payload(),
            _card_payload(id="not-a-uuid", name="Malformed Card"),
        ],
    )

    sync_run = _run_sync(db, client)

    added_sets = [item for item in db.added if isinstance(item, ScryfallSet)]
    added_cards = [item for item in db.added if isinstance(item, CardPrinting)]
    assert sync_run.status is ScryfallSyncRunStatus.FAILED
    assert sync_run.sets_seen_count == 2
    assert sync_run.sets_upserted_count == 1
    assert sync_run.sets_failed_count == 1
    assert sync_run.cards_seen_count == 2
    assert sync_run.cards_upserted_count == 1
    assert sync_run.cards_failed_count == 1
    assert sync_run.safe_error_summary == "Some Scryfall records could not be imported."
    assert sync_run.metadata_json["card_bulk_updated_at"] == BULK_UPDATED_AT
    assert len(added_sets) == 1
    assert len(added_cards) == 1
    assert db.deleted == []
    assert db.rollback_count == 0


def test_sync_rejects_lock_conflict_without_provider_download() -> None:
    async def run_concurrent_syncs() -> None:
        started = asyncio.Event()
        release = asyncio.Event()
        lock = FakeScryfallSyncLock()

        class BlockingClient:
            async def fetch_default_cards_bulk(self) -> ScryfallBulkFile:
                return BULK_FILE

            async def fetch_sets(self) -> list[dict[str, object]]:
                started.set()
                await release.wait()
                return []

            async def iter_default_cards(
                self, download_uri: str
            ) -> AsyncIterator[dict[str, object]]:
                if False:
                    yield {}

        first_task = asyncio.create_task(
            sync_scryfall_cards(
                FakeSession(),
                client=BlockingClient(),
                lock=lock,
            )
        )
        await started.wait()
        with pytest.raises(ScryfallSyncAlreadyRunningError):
            await sync_scryfall_cards(
                FakeSession(),
                client=FakeScryfallClient(sets=[], cards=[]),
                lock=lock,
            )
        release.set()
        await first_task
        assert lock.release_count == 1

    asyncio.run(run_concurrent_syncs())


def test_sync_releases_lock_when_provider_fails() -> None:
    lock = FakeScryfallSyncLock()

    sync_run = asyncio.run(
        sync_scryfall_cards(
            FakeSession(),
            client=FailingScryfallClient(),
            lock=lock,
        )
    )

    assert sync_run.status is ScryfallSyncRunStatus.FAILED
    assert lock.release_count == 1


def test_sync_releases_lock_when_database_commit_fails() -> None:
    lock = FakeScryfallSyncLock()

    with pytest.raises(RuntimeError, match="database commit failed"):
        asyncio.run(
            sync_scryfall_cards(
                FailingCommitSession(),
                client=FakeScryfallClient(sets=[], cards=[]),
                lock=lock,
            )
        )

    assert lock.release_count == 1


def test_sync_does_not_start_provider_when_lock_is_unavailable() -> None:
    client = FakeScryfallClient(sets=[], cards=[])

    with pytest.raises(ScryfallSyncLockUnavailableError):
        asyncio.run(
            sync_scryfall_cards(
                FakeSession(),
                client=client,
                lock=FakeScryfallSyncLock(available=False),
            )
        )

    assert client.fetch_sets_called is False


def test_sync_releases_lock_when_cancelled() -> None:
    async def run_cancelled_sync() -> None:
        started = asyncio.Event()
        lock = FakeScryfallSyncLock()

        class BlockingClient:
            async def fetch_default_cards_bulk(self) -> ScryfallBulkFile:
                return BULK_FILE

            async def fetch_sets(self) -> list[dict[str, object]]:
                started.set()
                await asyncio.Event().wait()
                return []

            async def iter_default_cards(
                self, download_uri: str
            ) -> AsyncIterator[dict[str, object]]:
                if False:
                    yield {}

        task = asyncio.create_task(
            sync_scryfall_cards(
                FakeSession(),
                client=BlockingClient(),
                lock=lock,
            )
        )
        await started.wait()
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        assert lock.release_count == 1

    asyncio.run(run_cancelled_sync())


def test_scheduled_scryfall_sync_skips_when_already_running(
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    async def fake_run_scryfall_sync_job(
        *,
        started_by_user_id: uuid.UUID | None = None,
    ) -> ScryfallSyncRun:
        raise ScryfallSyncAlreadyRunningError()

    monkeypatch.setattr(scryfall_sync_job, "run_scryfall_sync_job", fake_run_scryfall_sync_job)

    with caplog.at_level("INFO"):
        result = asyncio.run(run_scheduled_scryfall_sync())

    assert result is None
    assert "skipped" in caplog.text
    assert "already running" in caplog.text


def test_scryfall_sync_loop_syncs_at_once_then_every_six_hours_and_outlives_a_failed_run(
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    events: list[str] = []

    async def fake_scheduled_sync(*, started_by_user_id: uuid.UUID | None = None) -> None:
        events.append("sync")
        if events.count("sync") == 1:
            raise RuntimeError("database unavailable at a secret host")

    async def fake_sleep(delay: float) -> None:
        events.append(f"sleep {delay:g}")
        if events.count("sync") == 2:
            raise asyncio.CancelledError

    monkeypatch.setattr(scryfall_sync_job, "run_scheduled_scryfall_sync", fake_scheduled_sync)

    with caplog.at_level("WARNING"), pytest.raises(asyncio.CancelledError):
        asyncio.run(scryfall_sync_job.run_scryfall_sync_loop(sleep=fake_sleep))

    assert events == ["sync", "sleep 21600", "sync", "sleep 21600"]
    assert "Scheduled Scryfall sync failed: RuntimeError" in caplog.text
    assert "secret host" not in caplog.text


def test_scryfall_sync_loop_logs_returned_failed_run_and_continues(
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    # sync_scryfall_cards records provider and import errors on the run and returns it.
    failed_run = ScryfallSyncRun(
        id=uuid.uuid4(),
        status=ScryfallSyncRunStatus.FAILED,
        safe_error_summary="Some Scryfall records could not be imported.",
        metadata_json={
            "card_bulk_updated_at": BULK_UPDATED_AT,
            "card_bulk_download_uri": BULK_DOWNLOAD_URI,
        },
    )
    events: list[str] = []

    async def fake_scheduled_sync(
        *, started_by_user_id: uuid.UUID | None = None
    ) -> ScryfallSyncRun | None:
        events.append("sync")
        return failed_run if events.count("sync") == 1 else None

    async def fake_sleep(delay: float) -> None:
        events.append(f"sleep {delay:g}")
        if events.count("sync") == 2:
            raise asyncio.CancelledError

    monkeypatch.setattr(scryfall_sync_job, "run_scheduled_scryfall_sync", fake_scheduled_sync)

    with caplog.at_level("WARNING"), pytest.raises(asyncio.CancelledError):
        asyncio.run(scryfall_sync_job.run_scryfall_sync_loop(sleep=fake_sleep))

    assert events == ["sync", "sleep 21600", "sync", "sleep 21600"]
    warnings = [record.getMessage() for record in caplog.records if record.levelname == "WARNING"]
    assert warnings == [f"Scheduled Scryfall sync run {failed_run.id} failed."]
    assert "could not be imported" not in caplog.text
    assert "data.scryfall.io" not in caplog.text


@pytest.mark.parametrize(
    ("sync_mode", "expected_events"),
    [("worker", ["started", "cancelled"]), ("manual", [])],
)
def test_app_runs_one_scryfall_sync_loop_only_in_worker_mode(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    sync_mode: Literal["manual", "worker"],
    expected_events: list[str],
) -> None:
    events: list[str] = []

    async def fake_sync_loop() -> None:
        events.append("started")
        try:
            await asyncio.Event().wait()
        except asyncio.CancelledError:
            events.append("cancelled")
            raise

    monkeypatch.setattr(app_main, "get_settings", lambda: Settings(scryfall_sync_mode=sync_mode))
    monkeypatch.setattr(app_main, "run_scryfall_sync_loop", fake_sync_loop)
    # The result auto-confirm loop always runs too (#498); it is covered on its own.
    monkeypatch.setattr(app_main, "run_result_auto_confirm_loop", asyncio.Event().wait)

    with TestClient(app_main.create_app(frontend_dist=tmp_path / "missing")) as client:
        assert client.get("/healthz").status_code == 200

    assert events == expected_events


_PRICE_FIELDS = (
    "price_usd",
    "price_usd_foil",
    "price_usd_etched",
    "price_eur",
    "price_eur_foil",
    "price_eur_etched",
)


def _prices(card: CardPrinting) -> tuple[Decimal | None, ...]:
    return tuple(getattr(card, field) for field in _PRICE_FIELDS)


def test_sync_stores_each_printings_usd_and_eur_prices_and_updates_them_on_a_later_sync() -> None:
    # #283: prices are only as fresh as the last sync, so each sync overwrites them.
    card_id = str(uuid.uuid4())
    set_payload = _set_payload()
    first_prices = {
        "usd": "1.50",
        "usd_foil": "3.25",
        "usd_etched": "4.00",
        "eur": "1.20",
        "eur_foil": "2.90",
        "eur_etched": "3.10",
        "tix": "0.02",
    }
    first = FakeSession()
    _run_sync(
        first,
        FakeScryfallClient(sets=[set_payload], cards=[_card_payload(id=card_id, prices=first_prices)]),
    )
    stored_set = next(item for item in first.added if isinstance(item, ScryfallSet))
    stored_card = next(item for item in first.added if isinstance(item, CardPrinting))

    assert _prices(stored_card) == (
        Decimal("1.50"),
        Decimal("3.25"),
        Decimal("4.00"),
        Decimal("1.20"),
        Decimal("2.90"),
        Decimal("3.10"),
    )

    later_prices = {"usd": "2.75", "usd_foil": None, "eur": "2.10"}
    _run_sync(
        FakeSession(existing_sets=[stored_set], existing_cards=[stored_card]),
        FakeScryfallClient(sets=[set_payload], cards=[_card_payload(id=card_id, prices=later_prices)]),
    )

    assert _prices(stored_card) == (Decimal("2.75"), None, None, Decimal("2.10"), None, None)


@pytest.mark.parametrize(
    "overrides",
    [
        {},
        {"prices": None},
        {"prices": "1.50"},
        {"prices": {}},
        {"prices": {"usd": None, "eur": None}},
        {"prices": {"usd": "not a price", "eur": ["1.20"], "usd_foil": True}},
        {"prices": {"usd": "NaN", "eur": "Infinity", "usd_foil": "-1.00", "eur_foil": "100000000"}},
    ],
)
def test_sync_stores_no_price_when_scryfall_has_none_or_sends_one_it_cannot_read(
    overrides: dict[str, object],
) -> None:
    db = FakeSession()

    sync_run = _run_sync(
        db, FakeScryfallClient(sets=[_set_payload()], cards=[_card_payload(**overrides)])
    )

    stored_card = next(item for item in db.added if isinstance(item, CardPrinting))
    assert _prices(stored_card) == (None,) * 6
    # A bad price never fails the card.
    assert (sync_run.status, sync_run.cards_failed_count) == (ScryfallSyncRunStatus.SUCCEEDED, 0)


def test_sync_rounds_a_price_to_cents_so_an_unchanged_price_is_not_rewritten() -> None:
    card_id = str(uuid.uuid4())
    set_payload = _set_payload()
    client = FakeScryfallClient(
        sets=[set_payload], cards=[_card_payload(id=card_id, prices={"usd": "1.239", "eur": 2})]
    )
    first = FakeSession()
    _run_sync(first, client)
    stored_set = next(item for item in first.added if isinstance(item, ScryfallSet))
    stored_card = next(item for item in first.added if isinstance(item, CardPrinting))

    assert (stored_card.price_usd, stored_card.price_eur) == (Decimal("1.24"), Decimal("2.00"))

    again = _run_sync(FakeSession(existing_sets=[stored_set], existing_cards=[stored_card]), client)

    assert again.cards_upserted_count == 0


@pytest.mark.parametrize(
    ("price", "stored"),
    [
        ("99999999.99", Decimal("99999999.99")),
        ("99999999.994", Decimal("99999999.99")),
        # Rounds up past what Numeric(10, 2) holds, so it is no price, not a failed sync.
        ("99999999.999", None),
        ("99999999.995", None),
        ("1E+40", None),
        # A negative is never a price, even one that rounds to zero.
        ("-0.001", None),
        ("0.001", Decimal("0.00")),
    ],
)
def test_sync_checks_a_price_fits_the_column_after_rounding_it_to_cents(
    price: str, stored: Decimal | None
) -> None:
    db = FakeSession()
    prices = {key: price for key in ("usd", "usd_foil", "usd_etched", "eur", "eur_foil", "eur_etched")}

    sync_run = _run_sync(
        db, FakeScryfallClient(sets=[_set_payload()], cards=[_card_payload(prices=prices)])
    )

    stored_card = next(item for item in db.added if isinstance(item, CardPrinting))
    assert _prices(stored_card) == (stored,) * 6
    assert all(value is None or not value.is_signed() for value in _prices(stored_card))
    assert (sync_run.status, sync_run.cards_failed_count) == (ScryfallSyncRunStatus.SUCCEEDED, 0)
