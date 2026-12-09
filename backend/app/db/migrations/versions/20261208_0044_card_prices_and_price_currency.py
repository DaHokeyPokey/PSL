"""card prices and the profile's price currency

Revision ID: 20261208_0044
Revises: 20261207_0043
Create Date: 2026-12-08 12:00:00.000000

Collections show their value from Scryfall's prices in the player's currency (#283, D-168).
card_printings gets six nullable prices, one per finish in USD and EUR; the card sync fills them,
so there is no backfill and every price is null until the next sync writes it. users gets
price_currency, 'usd' for every account, limited to 'usd' or 'eur'.

The downgrade drops only these columns and the check. The prices come back with the next sync;
a saved EUR choice doesn't, so after a new upgrade every account shows USD again.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "20261208_0044"
down_revision: str | None = "20261207_0043"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_PRICE_COLUMNS = (
    "price_usd",
    "price_usd_foil",
    "price_usd_etched",
    "price_eur",
    "price_eur_foil",
    "price_eur_etched",
)


def upgrade() -> None:
    for column in _PRICE_COLUMNS:
        op.add_column("card_printings", sa.Column(column, sa.Numeric(10, 2), nullable=True))
    # A constant default, so PostgreSQL adds the column without rewriting users.
    op.add_column(
        "users",
        sa.Column("price_currency", sa.String(length=3), nullable=False, server_default="usd"),
    )
    op.create_check_constraint(
        "users_price_currency_ck", "users", "price_currency IN ('usd', 'eur')"
    )


def downgrade() -> None:
    op.drop_constraint("users_price_currency_ck", "users", type_="check")
    op.drop_column("users", "price_currency")
    for column in reversed(_PRICE_COLUMNS):
        op.drop_column("card_printings", column)
