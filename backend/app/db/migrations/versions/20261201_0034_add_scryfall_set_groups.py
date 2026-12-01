"""add scryfall set groups

Revision ID: 20261201_0034
Revises: 20261201_0033
Create Date: 2026-12-01 00:00:00.000000

The set filters group sets the way Scryfall does (#350): each set sits under the top of its
parent_set_code chain. The card sync fills group_code and group_name; until an admin runs it
after this migration, both are null and every set shows on its own. No backfill here.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "20261201_0034"
down_revision: str | None = "20261201_0033"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("scryfall_sets", sa.Column("group_code", sa.String(length=16), nullable=True))
    op.add_column("scryfall_sets", sa.Column("group_name", sa.String(length=255), nullable=True))


def downgrade() -> None:
    op.drop_column("scryfall_sets", "group_name")
    op.drop_column("scryfall_sets", "group_code")
