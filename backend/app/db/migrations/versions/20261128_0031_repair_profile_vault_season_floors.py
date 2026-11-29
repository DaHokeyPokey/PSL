"""repair profile vault season floors

Revision ID: 20261128_0031
Revises: 20261125_0029
Create Date: 2026-11-28 00:00:00.000000

Cancelling a season deleted its season card pool rows without recalculating the
players' profile Vault floors, so those copies stayed locked in the Vault (#277).
upgrade() sets every profile_vault_entries.season_floor_quantity to the sum of the
player's remaining season_card_pool_entries rows for that card printing (all
finishes, the same key the app's floor sync uses), then deletes entries left with
no personal and no season copies. personal_quantity is never changed, correct
floors are left alone, and running it again changes nothing.

downgrade() does nothing: the repair changes no schema, the old floor values were
wrong and are not kept anywhere, and the previous revision's code works with the
repaired data.
"""

from collections.abc import Sequence

from alembic import op

revision: str = "20261128_0031"
down_revision: str | None = "20261125_0029"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # Held until commit, so no pool or Vault write can land between the recount and the fix.
    op.execute("LOCK TABLE season_card_pool_entries, profile_vault_entries IN EXCLUSIVE MODE")
    op.execute(
        """
        UPDATE profile_vault_entries AS entry
        SET season_floor_quantity = pool.season_floor_quantity, updated_at = now()
        FROM (
            SELECT vault.id, COALESCE(SUM(season_pool.quantity), 0) AS season_floor_quantity
            FROM profile_vault_entries AS vault
            LEFT JOIN season_card_pool_entries AS season_pool
                ON season_pool.user_id = vault.user_id
                AND season_pool.card_printing_id = vault.card_printing_id
            GROUP BY vault.id
        ) AS pool
        WHERE entry.id = pool.id
            AND entry.season_floor_quantity <> pool.season_floor_quantity
        """
    )
    op.execute(
        "DELETE FROM profile_vault_entries "
        "WHERE personal_quantity = 0 AND season_floor_quantity = 0"
    )


def downgrade() -> None:
    pass
