"""create scryfall card schema

Revision ID: 20260524_0002
Revises: 20260523_0001
Create Date: 2026-05-24 00:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "20260524_0002"
down_revision: str | None = "20260523_0001"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


sync_run_status = postgresql.ENUM(
    "pending",
    "running",
    "succeeded",
    "failed",
    name="sync_run_status",
    create_type=False,
)


def upgrade() -> None:
    bind = op.get_bind()
    sync_run_status.create(bind, checkfirst=True)

    op.create_table(
        "scryfall_sets",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("scryfall_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("code", sa.String(length=16), nullable=False),
        sa.Column("mtgo_code", sa.String(length=16), nullable=True),
        sa.Column("arena_code", sa.String(length=16), nullable=True),
        sa.Column("name", sa.String(length=255), nullable=False),
        sa.Column("set_type", sa.String(length=64), nullable=False),
        sa.Column("released_at", sa.Date(), nullable=True),
        sa.Column("card_count", sa.Integer(), nullable=True),
        sa.Column("digital", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column("icon_svg_uri", sa.Text(), nullable=True),
        sa.Column("scryfall_uri", sa.Text(), nullable=True),
        sa.Column("search_uri", sa.Text(), nullable=True),
        sa.Column(
            "is_allowed_for_beta",
            sa.Boolean(),
            server_default=sa.text("true"),
            nullable=False,
        ),
        sa.Column(
            "imported_at",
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
        sa.CheckConstraint(
            "card_count IS NULL OR card_count >= 0",
            name="scryfall_sets_card_count_ck",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_scryfall_sets")),
        sa.UniqueConstraint("code", name="scryfall_sets_code_uq"),
        sa.UniqueConstraint("scryfall_id", name="scryfall_sets_scryfall_id_uq"),
    )
    op.create_index("scryfall_sets_name_idx", "scryfall_sets", ["name"])
    op.create_index(
        "scryfall_sets_allowed_released_idx",
        "scryfall_sets",
        ["is_allowed_for_beta", "released_at"],
    )

    op.create_table(
        "card_printings",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("scryfall_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("oracle_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("set_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("name", sa.String(length=255), nullable=False),
        sa.Column("search_name", sa.String(length=255), nullable=False),
        sa.Column("lang", sa.String(length=16), server_default="en", nullable=False),
        sa.Column("collector_number", sa.String(length=32), nullable=False),
        sa.Column("rarity", sa.String(length=32), nullable=True),
        sa.Column("mana_cost", sa.String(length=120), nullable=True),
        sa.Column("cmc", sa.Numeric(), nullable=True),
        sa.Column("type_line", sa.Text(), nullable=True),
        sa.Column("oracle_text", sa.Text(), nullable=True),
        sa.Column("power", sa.String(length=32), nullable=True),
        sa.Column("toughness", sa.String(length=32), nullable=True),
        sa.Column(
            "colors",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'[]'::jsonb"),
            nullable=False,
        ),
        sa.Column(
            "color_identity",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'[]'::jsonb"),
            nullable=False,
        ),
        sa.Column(
            "keywords",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'[]'::jsonb"),
            nullable=False,
        ),
        sa.Column("layout", sa.String(length=64), nullable=True),
        sa.Column(
            "image_uris",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'{}'::jsonb"),
            nullable=False,
        ),
        sa.Column(
            "legalities",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'{}'::jsonb"),
            nullable=False,
        ),
        sa.Column(
            "games",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'[]'::jsonb"),
            nullable=False,
        ),
        sa.Column(
            "finishes",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'[]'::jsonb"),
            nullable=False,
        ),
        sa.Column("digital", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column("oversized", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column("promo", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column(
            "is_allowed_for_beta",
            sa.Boolean(),
            server_default=sa.text("true"),
            nullable=False,
        ),
        sa.Column("scryfall_updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "imported_at",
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
        sa.ForeignKeyConstraint(
            ["set_id"],
            ["scryfall_sets.id"],
            name=op.f("fk_card_printings_set_id_scryfall_sets"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_card_printings")),
        sa.UniqueConstraint("scryfall_id", name="card_printings_scryfall_id_uq"),
    )
    op.create_index("card_printings_oracle_id_idx", "card_printings", ["oracle_id"])
    op.create_index("card_printings_set_id_idx", "card_printings", ["set_id"])
    op.create_index("card_printings_search_name_idx", "card_printings", ["search_name"])
    op.create_index(
        "card_printings_set_collector_idx",
        "card_printings",
        ["set_id", "collector_number"],
    )
    op.create_index(
        "card_printings_allowed_search_idx",
        "card_printings",
        ["is_allowed_for_beta", "search_name"],
    )

    op.create_table(
        "scryfall_sync_runs",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("status", sync_run_status, server_default="pending", nullable=False),
        sa.Column("started_by_user_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column(
            "started_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("finished_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("sets_seen_count", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("sets_upserted_count", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("sets_failed_count", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("cards_seen_count", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column(
            "cards_upserted_count",
            sa.Integer(),
            server_default=sa.text("0"),
            nullable=False,
        ),
        sa.Column("cards_failed_count", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("safe_error_summary", sa.Text(), nullable=True),
        sa.Column(
            "metadata_json",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'{}'::jsonb"),
            nullable=False,
        ),
        sa.CheckConstraint("sets_seen_count >= 0", name="scryfall_sync_runs_sets_seen_count_ck"),
        sa.CheckConstraint(
            "sets_upserted_count >= 0",
            name="scryfall_sync_runs_sets_upserted_count_ck",
        ),
        sa.CheckConstraint(
            "sets_failed_count >= 0",
            name="scryfall_sync_runs_sets_failed_count_ck",
        ),
        sa.CheckConstraint("cards_seen_count >= 0", name="scryfall_sync_runs_cards_seen_count_ck"),
        sa.CheckConstraint(
            "cards_upserted_count >= 0",
            name="scryfall_sync_runs_cards_upserted_count_ck",
        ),
        sa.CheckConstraint(
            "cards_failed_count >= 0",
            name="scryfall_sync_runs_cards_failed_count_ck",
        ),
        sa.ForeignKeyConstraint(
            ["started_by_user_id"],
            ["users.id"],
            name=op.f("fk_scryfall_sync_runs_started_by_user_id_users"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_scryfall_sync_runs")),
    )
    op.create_index("scryfall_sync_runs_status_idx", "scryfall_sync_runs", ["status"])
    op.create_index("scryfall_sync_runs_started_at_idx", "scryfall_sync_runs", ["started_at"])
    op.create_index(
        "scryfall_sync_runs_started_by_idx",
        "scryfall_sync_runs",
        ["started_by_user_id"],
    )


def downgrade() -> None:
    op.drop_index("scryfall_sync_runs_started_by_idx", table_name="scryfall_sync_runs")
    op.drop_index("scryfall_sync_runs_started_at_idx", table_name="scryfall_sync_runs")
    op.drop_index("scryfall_sync_runs_status_idx", table_name="scryfall_sync_runs")
    op.drop_table("scryfall_sync_runs")

    op.drop_index("card_printings_allowed_search_idx", table_name="card_printings")
    op.drop_index("card_printings_set_collector_idx", table_name="card_printings")
    op.drop_index("card_printings_search_name_idx", table_name="card_printings")
    op.drop_index("card_printings_set_id_idx", table_name="card_printings")
    op.drop_index("card_printings_oracle_id_idx", table_name="card_printings")
    op.drop_table("card_printings")

    op.drop_index("scryfall_sets_allowed_released_idx", table_name="scryfall_sets")
    op.drop_index("scryfall_sets_name_idx", table_name="scryfall_sets")
    op.drop_table("scryfall_sets")

    bind = op.get_bind()
    sync_run_status.drop(bind, checkfirst=True)
