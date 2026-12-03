"""move bye picks to bye week

Revision ID: 20261203_0038
Revises: 20261202_0037
Create Date: 2026-12-03 00:00:00.000000

A round N bye pack moves from stored week N to stored week N + 1, its own Weekly Add week
(#451). The old rules added it to stored week N once round N started, so a player may have
saved it there. upgrade() takes every bye (any round, published regular-season schedule, not
cancelled) whose round has started on New York's date, and moves the player's stored week N
player_add picks above that week's new allowance, one pack (14 cards) at most, to stored week
N + 1 (D-114, D-116). The last-saved picks move first. Each move is a pair of player_add ledger
rows, a removal in week N and an add in week N + 1, so the ledger keeps its history and no
pool or Vault total changes. No schema change.

The new allowance mirrors _weekly_intake_allowance_for_owner: stored week 1 is the initial
packs; week N >= 2 is 1 pack after a confirmed or forfeit round N - 1 win, 2 after a loss, none
without a final result, plus the bye pack when round N - 1 was itself a bye. Commissioner
adjustments do not count toward a week's picks there, so they are not read here. The season
cap is left out: it never lowers a week's allowance below the picks saved in it while the pool
is within the cap.

Rounds run in order, so picks moved into a week that is itself a bye week move on with that
bye. Each row's id comes from the move it records (season, player, week, card, finish and
direction), so running it again over its own moves records none of them twice.

The table is locked ACCESS EXCLUSIVE until commit. A Weekly Add save reads a week's picks with
a plain SELECT and writes its change later; a weaker lock lets that read through, so a save
that read before the move would write its stale change after it and leave the week below zero.

downgrade() deletes exactly the rows upgrade() wrote, found by their ids, so the picks are back
in the weeks they were saved in and an upgrade after it moves them by the results it finds
then. Picks saved after the upgrade stay as saved.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "20261203_0038"
down_revision: str | None = "20261202_0037"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_LOCK_WEEKLY_PICKS = sa.text(
    "LOCK TABLE season_card_pool_weekly_intake_entries IN ACCESS EXCLUSIVE MODE"
)

# The id of a row this migration writes, from the row's own columns.
_MOVE_ROW_ID = """
    md5(concat_ws(
        ':', '20261203_0038', season_id, user_id, week_number, card_printing_id, finish,
        CASE WHEN quantity_delta < 0 THEN 'out' ELSE 'in' END
    ))::uuid
"""

# One bye round: :round_number is N.
_MOVE_BYE_PICKS = sa.text(
    f"""
    WITH bye_players AS (
        SELECT DISTINCT
            season.id AS season_id,
            match.bye_user_id AS user_id,
            season.initial_pack_count
        FROM season_matches AS match
        JOIN season_schedule_rounds AS round ON round.id = match.round_id
        JOIN season_schedules AS schedule
            ON schedule.id = round.schedule_id AND schedule.id = match.schedule_id
        JOIN seasons AS season ON season.id = schedule.season_id
        WHERE schedule.kind = 'regular_season'
            AND schedule.status = 'published'
            AND round.round_number = CAST(:round_number AS integer)
            AND match.is_bye
            AND match.status <> 'cancelled'
            -- The old rules gave the bye pack once round N started.
            AND season.season_start_date + (CAST(:round_number AS integer) - 1) * 7
                <= (now() AT TIME ZONE 'America/New_York')::date
    ),
    allowances AS (
        SELECT
            bye.season_id,
            bye.user_id,
            CASE
                WHEN CAST(:round_number AS integer) = 1 THEN bye.initial_pack_count * 14
                ELSE
                    -- _load_post_match_allowance_cards
                    COALESCE(
                        (
                            SELECT
                                CASE WHEN result.winner_user_id = bye.user_id THEN 14 ELSE 28 END
                            FROM season_match_results AS result
                            JOIN season_matches AS prior ON prior.id = result.match_id
                            JOIN season_schedule_rounds AS prior_round
                                ON prior_round.id = prior.round_id
                            JOIN season_schedules AS prior_schedule
                                ON prior_schedule.id = prior_round.schedule_id
                            WHERE prior_schedule.season_id = bye.season_id
                                AND prior_schedule.kind = 'regular_season'
                                AND prior_schedule.status = 'published'
                                AND result.schedule_id = prior_schedule.id
                                AND prior.schedule_id = prior_schedule.id
                                AND result.season_id = bye.season_id
                                AND prior_round.round_number = CAST(:round_number AS integer) - 1
                                AND result.status IN ('confirmed', 'forfeit')
                                AND bye.user_id IN (prior.player_one_user_id, prior.player_two_user_id)
                            LIMIT 1
                        ),
                        0
                    )
                    -- _has_regular_season_bye: the round N - 1 bye pack now lands in week N.
                    + CASE
                        WHEN EXISTS (
                            SELECT 1
                            FROM season_matches AS prior
                            JOIN season_schedule_rounds AS prior_round
                                ON prior_round.id = prior.round_id
                            JOIN season_schedules AS prior_schedule
                                ON prior_schedule.id = prior_round.schedule_id
                            WHERE prior_schedule.season_id = bye.season_id
                                AND prior_schedule.kind = 'regular_season'
                                AND prior_schedule.status = 'published'
                                AND prior.schedule_id = prior_schedule.id
                                AND prior_round.round_number = CAST(:round_number AS integer) - 1
                                AND prior.is_bye
                                AND prior.bye_user_id = bye.user_id
                                AND prior.status <> 'cancelled'
                        )
                        THEN 14
                        ELSE 0
                    END
            END AS cards
        FROM bye_players AS bye
    ),
    picks AS (
        SELECT
            entry.season_id,
            entry.user_id,
            entry.card_printing_id,
            entry.finish,
            SUM(entry.quantity_delta) AS quantity,
            MAX(entry.created_at) AS last_saved_at
        FROM season_card_pool_weekly_intake_entries AS entry
        JOIN allowances AS allowance
            ON allowance.season_id = entry.season_id AND allowance.user_id = entry.user_id
        WHERE entry.week_number = CAST(:round_number AS integer)
            AND entry.entry_type = 'player_add'
        GROUP BY entry.season_id, entry.user_id, entry.card_printing_id, entry.finish
        HAVING SUM(entry.quantity_delta) > 0
    ),
    -- The cards over the new allowance, one bye pack at most.
    extra AS (
        SELECT picks.season_id, picks.user_id, LEAST(SUM(picks.quantity) - allowance.cards, 14) AS cards
        FROM picks
        JOIN allowances AS allowance
            ON allowance.season_id = picks.season_id AND allowance.user_id = picks.user_id
        GROUP BY picks.season_id, picks.user_id, allowance.cards
        HAVING SUM(picks.quantity) > allowance.cards
    ),
    ranked AS (
        SELECT
            picks.*,
            extra.cards,
            SUM(picks.quantity) OVER (
                PARTITION BY picks.season_id, picks.user_id
                ORDER BY picks.last_saved_at DESC, picks.card_printing_id, picks.finish
            ) AS through_this_pick
        FROM picks
        JOIN extra ON extra.season_id = picks.season_id AND extra.user_id = picks.user_id
    ),
    moves AS (
        SELECT
            season_id,
            user_id,
            card_printing_id,
            finish,
            LEAST(quantity, cards - (through_this_pick - quantity)) AS quantity
        FROM ranked
        WHERE through_this_pick - quantity < cards
    ),
    moved_rows AS (
        SELECT
            moves.season_id,
            moves.user_id,
            CAST(:round_number AS integer) + week.shift AS week_number,
            moves.card_printing_id,
            moves.finish,
            week.sign * moves.quantity AS quantity_delta
        FROM moves
        CROSS JOIN (VALUES (0, -1), (1, 1)) AS week (shift, sign)
    )
    INSERT INTO season_card_pool_weekly_intake_entries (
        id, season_id, user_id, week_number, card_printing_id, finish, quantity_delta,
        entry_type, created_by_user_id, created_at
    )
    SELECT
        {_MOVE_ROW_ID},
        season_id,
        user_id,
        week_number,
        card_printing_id,
        finish,
        quantity_delta,
        'player_add',
        user_id,
        now()
    FROM moved_rows
    ON CONFLICT (id) DO NOTHING
    """
)


def upgrade() -> None:
    bind = op.get_bind()
    bind.execute(_LOCK_WEEKLY_PICKS)
    last_round = bind.execute(
        sa.text("SELECT COALESCE(MAX(round_number), 0) FROM season_schedule_rounds")
    ).scalar_one()
    for round_number in range(1, last_round + 1):
        bind.execute(_MOVE_BYE_PICKS, {"round_number": round_number})


def downgrade() -> None:
    bind = op.get_bind()
    bind.execute(_LOCK_WEEKLY_PICKS)
    bind.execute(
        sa.text(
            "DELETE FROM season_card_pool_weekly_intake_entries "
            f"WHERE entry_type = 'player_add' AND id = {_MOVE_ROW_ID}"
        )
    )
