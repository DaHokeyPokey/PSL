"""allow playoff brackets of every field from 2 to 17 players

Revision ID: 20261128_0030
Revises: 20261125_0029
Create Date: 2026-11-28 00:00:00.000000

Every active player now makes the playoffs, so a bracket holds the whole field: 2 to 17
players, with a play-in when the count is odd. downgrade() restores the 2, 4, 6 or 8 check
and refuses while any bracket has another size; delete or regenerate those brackets first.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "20261128_0030"
down_revision: str | None = "20261125_0029"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.drop_constraint("season_playoff_brackets_size_ck", "season_playoff_brackets", type_="check")
    op.create_check_constraint(
        "season_playoff_brackets_size_ck",
        "season_playoff_brackets",
        "size BETWEEN 2 AND 17",
    )


def downgrade() -> None:
    bind = op.get_bind()
    # Held until commit, so no new bracket can slip in between the count and the new check.
    op.execute("LOCK TABLE season_playoff_brackets IN ACCESS EXCLUSIVE MODE")
    other_sizes = bind.scalar(
        sa.text("SELECT count(*) FROM season_playoff_brackets WHERE size NOT IN (2, 4, 6, 8)")
    )
    if other_sizes:
        raise RuntimeError(
            "Refusing to restore the 2, 4, 6 or 8 playoff bracket sizes: "
            f"{other_sizes} bracket(s) have another size. Delete or regenerate them before "
            "downgrading."
        )
    op.drop_constraint("season_playoff_brackets_size_ck", "season_playoff_brackets", type_="check")
    op.create_check_constraint(
        "season_playoff_brackets_size_ck",
        "season_playoff_brackets",
        "size IN (2, 4, 6, 8)",
    )
