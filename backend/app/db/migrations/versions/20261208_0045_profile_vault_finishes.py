"""a finish for every profile Vault card

Revision ID: 20261208_0045
Revises: 20261208_0044
Create Date: 2026-12-08 18:00:00.000000

The Vault keeps each card's finish (#577, D-170, D-172): profile_vault_entries gets finish
(card_finish, default 'nonfoil'), and one row per player, printing and finish replaces the row per
player and printing. Existing rows get their finish so every printing keeps its total (D-146):

- The player's own copies (personal_quantity) take the printing's only finish; a printing with
  several finishes, or none, gives nonfoil (D-173). Copies moved in from seasons that already ended
  are the player's own; their old pool finish isn't rebuilt from history.
- Season-held copies (season_floor_quantity) split by finish as the running seasons' Season Pool
  rows hold them (D-174). A stored floor those rows don't add up to stays on the own-copies row,
  so no copy is lost; the next pool sync of that card sets it per finish.

The downgrade drops the finish and restores the key per printing. It loses no finish (D-146,
AID-497): while any row isn't nonfoil, it refuses; restore a backup taken before this revision
instead. With nonfoil rows only, each printing has one row, so the old key fits.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "20261208_0045"
down_revision: str | None = "20261208_0044"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_TABLE = "profile_vault_entries"
_PRINTING_KEY = "profile_vault_entries_user_card_printing_uq"
_FINISH_KEY = "profile_vault_entries_user_card_finish_uq"
# The running seasons' pool copies per player, printing and finish: the Vault floor's source.
_HELD = """
    SELECT pool.user_id, pool.card_printing_id, pool.finish, SUM(pool.quantity) AS quantity
    FROM season_card_pool_entries AS pool
    JOIN seasons AS season ON season.id = pool.season_id
    WHERE season.status NOT IN ('completed', 'archived')
    GROUP BY pool.user_id, pool.card_printing_id, pool.finish
    HAVING SUM(pool.quantity) > 0
"""


def upgrade() -> None:
    # Held until commit, so no season end, pool or Vault write can land mid-split.
    op.execute(
        "LOCK TABLE seasons, season_card_pool_entries, profile_vault_entries IN EXCLUSIVE MODE"
    )
    op.add_column(
        _TABLE,
        sa.Column(
            "finish",
            postgresql.ENUM(name="card_finish", create_type=False),
            nullable=False,
            server_default="nonfoil",
        ),
    )
    op.drop_constraint(_PRINTING_KEY, _TABLE, type_="unique")
    op.create_unique_constraint(_FINISH_KEY, _TABLE, ["user_id", "card_printing_id", "finish"])
    # The player's own copies: the printing's only finish, else nonfoil (the column default).
    op.execute(
        """
        UPDATE profile_vault_entries AS entry
        SET finish = (card.finishes ->> 0)::card_finish
        FROM card_printings AS card
        WHERE card.id = entry.card_printing_id
            AND jsonb_array_length(card.finishes) = 1
            AND card.finishes ->> 0 IN ('foil', 'etched')
        """
    )
    # Rows whose floor is exactly their running pools' copies split by those pools' finishes. A row
    # the pools hold only in its own finish is already right, and stays untouched.
    op.execute(
        f"""
        CREATE TEMPORARY TABLE vault_finish_split ON COMMIT DROP AS
        SELECT entry.id, entry.user_id, entry.card_printing_id, entry.finish
        FROM profile_vault_entries AS entry
        JOIN ({_HELD}) AS held
            ON held.user_id = entry.user_id AND held.card_printing_id = entry.card_printing_id
        GROUP BY entry.id
        HAVING SUM(held.quantity) = entry.season_floor_quantity
            AND bool_or(held.finish <> entry.finish)
        """
    )
    op.execute(
        f"""
        INSERT INTO profile_vault_entries (
            id, user_id, card_printing_id, finish, personal_quantity, season_floor_quantity,
            created_at, updated_at
        )
        SELECT gen_random_uuid(), split.user_id, split.card_printing_id, held.finish, 0,
            held.quantity, now(), now()
        FROM vault_finish_split AS split
        JOIN ({_HELD}) AS held
            ON held.user_id = split.user_id
            AND held.card_printing_id = split.card_printing_id
            AND held.finish <> split.finish
        """
    )
    op.execute(
        f"""
        UPDATE profile_vault_entries AS entry
        SET season_floor_quantity = COALESCE(held.quantity, 0), updated_at = now()
        FROM vault_finish_split AS split
        LEFT JOIN ({_HELD}) AS held
            ON held.user_id = split.user_id
            AND held.card_printing_id = split.card_printing_id
            AND held.finish = split.finish
        WHERE entry.id = split.id
        """
    )
    # An own-copies row whose season copies all moved to other finishes, with no copies left.
    op.execute(
        "DELETE FROM profile_vault_entries AS entry USING vault_finish_split AS split "
        "WHERE entry.id = split.id "
        "AND entry.personal_quantity = 0 AND entry.season_floor_quantity = 0"
    )


def downgrade() -> None:
    # Held until commit, so no Vault write can slip in between the check and the drops.
    op.execute("LOCK TABLE profile_vault_entries IN ACCESS EXCLUSIVE MODE")
    other_finish = op.get_bind().scalar(
        sa.text(f"SELECT EXISTS (SELECT 1 FROM {_TABLE} WHERE finish <> 'nonfoil')")
    )
    if other_finish:
        raise RuntimeError(
            "Refusing to drop the Vault finish: Vault cards are foil or etched, and the downgrade "
            "would lose those finishes (D-146). "
            "Restore a database backup taken before 20261208_0045 instead."
        )
    op.drop_constraint(_FINISH_KEY, _TABLE, type_="unique")
    op.create_unique_constraint(_PRINTING_KEY, _TABLE, ["user_id", "card_printing_id"])
    op.drop_column(_TABLE, "finish")
