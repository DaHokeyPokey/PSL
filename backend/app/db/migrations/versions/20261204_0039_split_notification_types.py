"""split notification types

Revision ID: 20261204_0039
Revises: 20261203_0038
Create Date: 2026-12-04 00:00:00.000000

Each kind of notification gets its own type, so the app shows each with its own heading and
action (#272). The app sent most of them as system before. The upgrade adds the new types and
moves the system notifications the app sent onto them, matched by their exact titles, the older
wordings included. Rules notices that 20261201_0035's downgrade left as system move back to
season_rules_updated. A system notification with any other title stays system, and nothing else
in a row changes.

The downgrade turns the new types back into system ones, so code from before this revision can
read every inbox. PostgreSQL can't drop an enum value, so the values stay, as 20261201_0035
does. Upgrading again moves those rows by title again.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "20261204_0039"
down_revision: str | None = "20261203_0038"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# Every title the app has sent as a system notification, and its type now.
_SYSTEM_TITLE_TYPES = {
    "Agreed match time updated": "match_time_updated",
    "Match result confirmed": "match_result",
    "Match result resolved": "match_result",
    "Match result updated": "match_result",
    "Match result reset": "match_result_reset",
    "Match cancelled": "match_cancelled",
    "Playoff bracket generated": "playoffs",
    "Playoff seeds adjusted": "playoffs",
    "Playoffs approved": "playoffs",
    "Playoff approval reopened": "playoffs",
    # The approve and reopen titles before July 2026.
    "Playoff bracket published": "playoffs",
    "Season reopened": "playoffs",
    "Season finalized": "season_finalized",
    "Pack totals changed": "season_settings_updated",
    # 20261201_0035's downgrade turned rules notices into system ones. Code from before this
    # revision already reads season_rules_updated, so the downgrade below leaves it alone.
    "Season rules updated": "season_rules_updated",
}
_NEW_TYPES = tuple(
    kind for kind in dict.fromkeys(_SYSTEM_TITLE_TYPES.values()) if kind != "season_rules_updated"
)

_RELABEL = sa.text(
    "UPDATE notifications SET type = CAST(:new_type AS notification_type)"
    " WHERE type = 'system' AND title = :title"
)


def upgrade() -> None:
    # A new enum value can be used only once the transaction that added it commits.
    with op.get_context().autocommit_block():
        for new_type in _NEW_TYPES:
            op.execute(f"ALTER TYPE notification_type ADD VALUE IF NOT EXISTS '{new_type}'")
    bind = op.get_bind()
    for title, new_type in _SYSTEM_TITLE_TYPES.items():
        bind.execute(_RELABEL, {"new_type": new_type, "title": title})


def downgrade() -> None:
    bind = op.get_bind()
    bind.execute(
        sa.text(
            "UPDATE notifications SET type = 'system' WHERE type::text IN :new_types"
        ).bindparams(sa.bindparam("new_types", expanding=True)),
        {"new_types": list(_NEW_TYPES)},
    )
