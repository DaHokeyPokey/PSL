"""move ended season cards to profile vaults

Revision ID: 20261129_0032
Revises: 20261128_0031
Create Date: 2026-11-29 00:00:00.000000

Only running seasons lock cards in the profile Vault now: when a season ends (its playoffs
are finalized or it is archived), its pool copies become the players' own Vault copies
(#277). upgrade() brings existing data in line, per player and card printing (all
finishes, the key the app's floor sync uses):

- The copies the stored floor still holds for completed or archived seasons move into
  personal_quantity: LEAST(GREATEST(stored floor - running total, 0), ended total), where
  the totals are the player's pool quantities in seasons that have not ended (running)
  and in completed or archived ones (ended).
- season_floor_quantity becomes the running total.
- Ended-season copies with no Vault entry get one, holding the ended total.
- Entries left with no personal and no season copies are deleted.

Why this is "add the ended seasons' pool total to personal_quantity": 20261128_0031 runs
just before this and sets every stored floor to the player's whole pool total, running
plus ended, and the code it ships with keeps it there. So the stored floor minus the
running total is the ended total, and the formula adds exactly that. The cap only matters
for a floor still above the pool total; those extra copies came from cancelled seasons
and must not become personal ones.

Why running it again moves nothing a second time: afterwards every stored floor equals
the running total, so the formula adds 0, and the entries it inserted now exist. Correct
entries are left alone, and pool rows are never changed.

downgrade() refuses (#315): the moved copies are indistinguishable from the players' own, so
it cannot undo the move, and doing nothing would let a downgrade past 20261128_0031 and an
upgrade refill the stored floors and move the ended seasons' copies a second time. Restore a
backup instead. The repair changes no schema, and the previous revision's code works with
the repaired data, so rolling back only the image needs no downgrade.
"""

from collections.abc import Sequence

from alembic import op

revision: str = "20261129_0032"
down_revision: str | None = "20261128_0031"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_ENDED = "season.status IN ('completed', 'archived')"


def upgrade() -> None:
    # Held until commit, so no season end, pool or Vault write can land mid-repair.
    op.execute(
        "LOCK TABLE seasons, season_card_pool_entries, profile_vault_entries IN EXCLUSIVE MODE"
    )
    op.execute(
        f"""
        UPDATE profile_vault_entries AS entry
        SET personal_quantity = entry.personal_quantity
                + LEAST(GREATEST(entry.season_floor_quantity - pool.running, 0), pool.ended),
            season_floor_quantity = pool.running,
            updated_at = now()
        FROM (
            SELECT
                vault.id,
                COALESCE(SUM(season_pool.quantity) FILTER (WHERE {_ENDED}), 0) AS ended,
                COALESCE(SUM(season_pool.quantity) FILTER (WHERE NOT {_ENDED}), 0) AS running
            FROM profile_vault_entries AS vault
            LEFT JOIN season_card_pool_entries AS season_pool
                ON season_pool.user_id = vault.user_id
                AND season_pool.card_printing_id = vault.card_printing_id
            LEFT JOIN seasons AS season ON season.id = season_pool.season_id
            GROUP BY vault.id
        ) AS pool
        WHERE entry.id = pool.id
            AND entry.season_floor_quantity <> pool.running
        """
    )
    op.execute(
        f"""
        INSERT INTO profile_vault_entries (
            id, user_id, card_printing_id, personal_quantity, season_floor_quantity,
            created_at, updated_at
        )
        SELECT
            gen_random_uuid(),
            season_pool.user_id,
            season_pool.card_printing_id,
            COALESCE(SUM(season_pool.quantity) FILTER (WHERE {_ENDED}), 0),
            COALESCE(SUM(season_pool.quantity) FILTER (WHERE NOT {_ENDED}), 0),
            now(),
            now()
        FROM season_card_pool_entries AS season_pool
        JOIN seasons AS season ON season.id = season_pool.season_id
        WHERE NOT EXISTS (
            SELECT 1
            FROM profile_vault_entries AS vault
            WHERE vault.user_id = season_pool.user_id
                AND vault.card_printing_id = season_pool.card_printing_id
        )
        GROUP BY season_pool.user_id, season_pool.card_printing_id
        HAVING COALESCE(SUM(season_pool.quantity) FILTER (WHERE {_ENDED}), 0) > 0
        """
    )
    op.execute(
        "DELETE FROM profile_vault_entries "
        "WHERE personal_quantity = 0 AND season_floor_quantity = 0"
    )


def downgrade() -> None:
    raise RuntimeError(
        "Refusing to undo the Vault season-end repair: the copies it moved can't be told apart "
        "from the players' own, and rerunning 20261128_0031 and this repair would move them a "
        "second time. Restore a database backup taken before 20261129_0032 instead."
    )
