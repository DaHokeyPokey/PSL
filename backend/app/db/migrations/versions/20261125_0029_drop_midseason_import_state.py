"""drop midseason import state

Revision ID: 20261125_0029
Revises: 20260808_0028
Create Date: 2026-11-25 00:00:00.000000

downgrade() recreates the season_imports and season_import_players tables empty
and the seasons.is_hidden_import column with its false default. It does not
restore any dropped rows or flag values; restore a backup for that.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "20261125_0029"
down_revision: str | None = "20260808_0028"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    bind = op.get_bind()
    # Held until commit, so no write can slip in between the counts and the drops.
    op.execute("LOCK TABLE seasons, season_imports, season_import_players IN ACCESS EXCLUSIVE MODE")
    unfinished_imports = bind.scalar(
        sa.text("SELECT count(*) FROM season_imports WHERE status <> 'finalized'")
    )
    hidden_seasons = bind.scalar(
        sa.text("SELECT count(*) FROM seasons WHERE is_hidden_import = true")
    )
    if unfinished_imports or hidden_seasons:
        # Dropping the flag would make hidden import seasons visible to everyone.
        raise RuntimeError(
            "Refusing to drop the midseason import schema: "
            f"{unfinished_imports} unfinished import(s) and {hidden_seasons} hidden "
            "season(s) remain. Resolve them before upgrading."
        )

    op.drop_index(
        "season_import_players_import_id_idx",
        table_name="season_import_players",
    )
    op.drop_table("season_import_players")
    op.drop_index("season_imports_status_idx", table_name="season_imports")
    op.drop_table("season_imports")
    op.drop_column("seasons", "is_hidden_import")


def downgrade() -> None:
    op.add_column(
        "seasons",
        sa.Column(
            "is_hidden_import",
            sa.Boolean(),
            server_default=sa.text("false"),
            nullable=False,
        ),
    )
    op.create_table(
        "season_imports",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("season_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("source_digest", sa.String(length=64), nullable=False),
        sa.Column(
            "status",
            sa.String(length=24),
            server_default="awaiting_pools",
            nullable=False,
        ),
        sa.Column("additional_pack_count", sa.Integer(), nullable=False),
        sa.Column("card_pool_as_of_week", sa.Integer(), nullable=False),
        sa.Column("created_by_user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("finalized_by_user_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("finalized_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint(
            "status IN ('awaiting_pools', 'ready', 'finalized')",
            name="season_imports_status_ck",
        ),
        sa.CheckConstraint(
            "additional_pack_count >= 0",
            name="season_imports_additional_pack_count_ck",
        ),
        sa.CheckConstraint(
            "card_pool_as_of_week >= 1",
            name="season_imports_card_pool_week_ck",
        ),
        sa.CheckConstraint(
            "(status = 'finalized' AND finalized_at IS NOT NULL "
            "AND finalized_by_user_id IS NOT NULL) OR "
            "(status <> 'finalized' AND finalized_at IS NULL "
            "AND finalized_by_user_id IS NULL)",
            name="season_imports_finalization_ck",
        ),
        sa.ForeignKeyConstraint(["season_id"], ["seasons.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["created_by_user_id"], ["users.id"]),
        sa.ForeignKeyConstraint(["finalized_by_user_id"], ["users.id"]),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("season_id", name="season_imports_season_id_uq"),
        sa.UniqueConstraint("source_digest", name="season_imports_source_digest_uq"),
    )
    op.create_index("season_imports_status_idx", "season_imports", ["status"])

    op.create_table(
        "season_import_players",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("import_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("participant_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("player_key", sa.String(length=100), nullable=False),
        sa.Column("display_name", sa.String(length=120), nullable=False),
        sa.Column("placeholder_user_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("pool_digest", sa.String(length=64), nullable=True),
        sa.Column("pool_uploaded_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("pool_uploaded_by_user_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("mapped_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("mapped_by_user_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.CheckConstraint(
            "(pool_digest IS NULL AND pool_uploaded_at IS NULL "
            "AND pool_uploaded_by_user_id IS NULL) OR "
            "(pool_digest IS NOT NULL AND pool_uploaded_at IS NOT NULL "
            "AND pool_uploaded_by_user_id IS NOT NULL)",
            name="season_import_players_pool_upload_ck",
        ),
        sa.CheckConstraint(
            "(mapped_at IS NULL AND mapped_by_user_id IS NULL) OR "
            "(mapped_at IS NOT NULL AND mapped_by_user_id IS NOT NULL)",
            name="season_import_players_mapping_ck",
        ),
        sa.ForeignKeyConstraint(["import_id"], ["season_imports.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(
            ["participant_id"],
            ["season_participants.id"],
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(["placeholder_user_id"], ["users.id"]),
        sa.ForeignKeyConstraint(["pool_uploaded_by_user_id"], ["users.id"]),
        sa.ForeignKeyConstraint(["mapped_by_user_id"], ["users.id"]),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "import_id",
            "participant_id",
            name="season_import_players_import_participant_uq",
        ),
        sa.UniqueConstraint(
            "import_id",
            "player_key",
            name="season_import_players_import_player_key_uq",
        ),
        sa.UniqueConstraint(
            "placeholder_user_id",
            name="season_import_players_placeholder_user_id_uq",
        ),
    )
    op.create_index(
        "season_import_players_import_id_idx",
        "season_import_players",
        ["import_id"],
    )
