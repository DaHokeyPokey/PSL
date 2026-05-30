"""replace global roles with rbac roles and permissions

Revision ID: 20260530_0007
Revises: 20260528_0006
Create Date: 2026-05-30 00:00:00.000000
"""

from __future__ import annotations

import uuid
from collections.abc import Iterable, Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "20260530_0007"
down_revision: str | None = "20260528_0006"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

GLOBAL_ROLE = postgresql.ENUM("admin", name="global_role", create_type=False)

ROLE_DEFINITIONS = (
    {
        "slug": "admin",
        "display_name": "Admin",
        "description": "Protected recovery role with all catalog permissions.",
        "is_protected": True,
        "is_system": True,
        "is_default": False,
        "is_admin_role": True,
    },
    {
        "slug": "member",
        "display_name": "Member",
        "description": "Protected default role for active verified users.",
        "is_protected": True,
        "is_system": True,
        "is_default": True,
        "is_admin_role": False,
    },
    {
        "slug": "commissioner",
        "display_name": "Commissioner",
        "description": "Global season-management role assigned by Admin.",
        "is_protected": False,
        "is_system": True,
        "is_default": False,
        "is_admin_role": False,
    },
)

MODULE_DEFINITIONS = (
    ("user_dashboard", "User dashboard access.", False),
    ("profile_vault", "Profile vault access.", False),
    ("season_vault", "Season vault access.", False),
    ("profile_decks", "Profile deck access.", False),
    ("season_decks", "Season deck access.", False),
    ("season_overview", "Season overview access.", False),
    ("season_settings", "Season settings access.", False),
    ("season_lifecycle", "Season lifecycle access.", False),
    ("season_invites", "Season invite access.", False),
    ("schedule", "Schedule access.", False),
    ("matches", "Match access.", False),
    ("results", "Result access.", False),
    ("playoffs", "Playoff access.", False),
    ("standings", "Standings access.", False),
    ("scryfall_sync", "Scryfall sync administration.", True),
    ("user_management", "User management administration.", True),
    ("role_management", "Role and permission administration.", True),
    ("audit", "Audit log administration.", True),
    ("site_health", "Site health administration.", True),
)

MEMBER_BASELINE_PERMISSIONS = frozenset(
    {
        "matches.read",
        "playoffs.read",
        "profile_decks.read",
        "profile_decks.write",
        "profile_vault.read",
        "profile_vault.write",
        "results.read",
        "results.write",
        "schedule.read",
        "season_decks.read",
        "season_decks.write",
        "season_invites.read",
        "season_overview.read",
        "season_vault.read",
        "season_vault.write",
        "standings.read",
        "user_dashboard.read",
    }
)

COMMISSIONER_BASELINE_PERMISSIONS = frozenset(
    {
        "matches.write",
        "playoffs.write",
        "results.write",
        "schedule.write",
        "season_decks.read",
        "season_invites.write",
        "season_lifecycle.write",
        "season_overview.write",
        "season_settings.write",
        "season_vault.read",
        "standings.read",
    }
)


def _stable_uuid(key: str) -> uuid.UUID:
    return uuid.uuid5(uuid.NAMESPACE_URL, f"psl-rbac:{key}")


def _permission_key(module_name: str, action: str) -> str:
    return f"{module_name}.{action}"


def _permission_display_name(module_name: str, action: str) -> str:
    module_label = module_name.replace("_", " ").title()
    action_label = "All" if action == "*" else action.title()
    return f"{module_label} {action_label}"


def _role_id(slug: str) -> uuid.UUID:
    return _stable_uuid(f"role:{slug}")


def _permission_id(permission_key: str) -> uuid.UUID:
    return _stable_uuid(f"permission:{permission_key}")


def _role_permission_id(role_slug: str, permission_key: str) -> uuid.UUID:
    return _stable_uuid(f"role-permission:{role_slug}:{permission_key}")


def _iter_permission_rows() -> Iterable[dict[str, object]]:
    for module_name, description, is_admin_only in MODULE_DEFINITIONS:
        for action in ("read", "write", "*"):
            permission_key = _permission_key(module_name, action)
            is_wildcard = action == "*"
            yield {
                "id": _permission_id(permission_key),
                "module_name": module_name,
                "action": action,
                "permission_key": permission_key,
                "display_name": _permission_display_name(module_name, action),
                "description": description,
                "is_wildcard": is_wildcard,
                "is_admin_only": is_admin_only,
                "is_assignable": not is_wildcard and not is_admin_only,
            }


def _iter_role_permission_rows() -> Iterable[dict[str, object]]:
    admin_permissions = {
        _permission_key(module_name, "*")
        for module_name, _description, _is_admin_only in MODULE_DEFINITIONS
    }
    for role_slug, permission_keys in (
        ("admin", admin_permissions),
        ("member", MEMBER_BASELINE_PERMISSIONS),
        ("commissioner", COMMISSIONER_BASELINE_PERMISSIONS),
    ):
        for permission_key in sorted(permission_keys):
            yield {
                "id": _role_permission_id(role_slug, permission_key),
                "role_id": _role_id(role_slug),
                "permission_id": _permission_id(permission_key),
            }


def _create_rbac_tables() -> None:
    op.create_table(
        "roles",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("slug", sa.String(length=80), nullable=False),
        sa.Column("display_name", sa.String(length=120), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("is_protected", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column("is_system", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column("is_default", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column("is_admin_role", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column("created_by_user_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("updated_by_user_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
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
        sa.ForeignKeyConstraint(
            ["created_by_user_id"],
            ["users.id"],
            name=op.f("fk_roles_created_by_user_id_users"),
        ),
        sa.ForeignKeyConstraint(
            ["updated_by_user_id"],
            ["users.id"],
            name=op.f("fk_roles_updated_by_user_id_users"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_roles")),
        sa.UniqueConstraint("slug", name="roles_slug_uq"),
    )
    op.create_index("roles_deleted_at_idx", "roles", ["deleted_at"])
    op.create_index("roles_is_protected_idx", "roles", ["is_protected"])

    op.create_table(
        "module_permissions",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("module_name", sa.String(length=80), nullable=False),
        sa.Column("action", sa.String(length=80), nullable=False),
        sa.Column("permission_key", sa.String(length=160), nullable=False),
        sa.Column("display_name", sa.String(length=160), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("is_wildcard", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column("is_admin_only", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column("is_assignable", sa.Boolean(), server_default=sa.text("true"), nullable=False),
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
        sa.PrimaryKeyConstraint("id", name=op.f("pk_module_permissions")),
        sa.UniqueConstraint(
            "module_name",
            "action",
            name="module_permissions_module_action_uq",
        ),
        sa.UniqueConstraint("permission_key", name="module_permissions_permission_key_uq"),
    )
    op.create_index("module_permissions_module_idx", "module_permissions", ["module_name"])
    op.create_index(
        "module_permissions_admin_only_idx",
        "module_permissions",
        ["is_admin_only"],
    )
    op.create_index(
        "module_permissions_assignable_idx",
        "module_permissions",
        ["is_assignable"],
    )

    op.create_table(
        "role_permissions",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("role_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("permission_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("granted_by_user_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column(
            "granted_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("revoked_by_user_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.ForeignKeyConstraint(
            ["granted_by_user_id"],
            ["users.id"],
            name=op.f("fk_role_permissions_granted_by_user_id_users"),
        ),
        sa.ForeignKeyConstraint(
            ["permission_id"],
            ["module_permissions.id"],
            name=op.f("fk_role_permissions_permission_id_module_permissions"),
        ),
        sa.ForeignKeyConstraint(
            ["revoked_by_user_id"],
            ["users.id"],
            name=op.f("fk_role_permissions_revoked_by_user_id_users"),
        ),
        sa.ForeignKeyConstraint(
            ["role_id"],
            ["roles.id"],
            name=op.f("fk_role_permissions_role_id_roles"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_role_permissions")),
        sa.UniqueConstraint("role_id", "permission_id", name="role_permissions_role_permission_uq"),
    )
    op.create_index("role_permissions_role_id_idx", "role_permissions", ["role_id"])
    op.create_index("role_permissions_permission_id_idx", "role_permissions", ["permission_id"])
    op.create_index("role_permissions_revoked_at_idx", "role_permissions", ["revoked_at"])

    op.create_table(
        "user_roles",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("role_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("granted_by_user_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column(
            "granted_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("revoked_by_user_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.ForeignKeyConstraint(
            ["granted_by_user_id"],
            ["users.id"],
            name=op.f("fk_user_roles_granted_by_user_id_users"),
        ),
        sa.ForeignKeyConstraint(
            ["revoked_by_user_id"],
            ["users.id"],
            name=op.f("fk_user_roles_revoked_by_user_id_users"),
        ),
        sa.ForeignKeyConstraint(
            ["role_id"],
            ["roles.id"],
            name=op.f("fk_user_roles_role_id_roles"),
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_user_roles_user_id_users"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_user_roles")),
        sa.UniqueConstraint("user_id", "role_id", name="user_roles_user_role_uq"),
    )
    op.create_index("user_roles_user_id_idx", "user_roles", ["user_id"])
    op.create_index("user_roles_role_id_idx", "user_roles", ["role_id"])
    op.create_index("user_roles_revoked_at_idx", "user_roles", ["revoked_at"])


def _seed_rbac_catalog() -> None:
    role_table = sa.table(
        "roles",
        sa.column("id", postgresql.UUID(as_uuid=True)),
        sa.column("slug", sa.String()),
        sa.column("display_name", sa.String()),
        sa.column("description", sa.Text()),
        sa.column("is_protected", sa.Boolean()),
        sa.column("is_system", sa.Boolean()),
        sa.column("is_default", sa.Boolean()),
        sa.column("is_admin_role", sa.Boolean()),
    )
    role_rows: list[dict[str, object]] = []
    for role in ROLE_DEFINITIONS:
        role_slug = str(role["slug"])
        role_rows.append({"id": _role_id(role_slug), **role})
    op.bulk_insert(role_table, role_rows)

    permission_table = sa.table(
        "module_permissions",
        sa.column("id", postgresql.UUID(as_uuid=True)),
        sa.column("module_name", sa.String()),
        sa.column("action", sa.String()),
        sa.column("permission_key", sa.String()),
        sa.column("display_name", sa.String()),
        sa.column("description", sa.Text()),
        sa.column("is_wildcard", sa.Boolean()),
        sa.column("is_admin_only", sa.Boolean()),
        sa.column("is_assignable", sa.Boolean()),
    )
    op.bulk_insert(permission_table, list(_iter_permission_rows()))

    role_permission_table = sa.table(
        "role_permissions",
        sa.column("id", postgresql.UUID(as_uuid=True)),
        sa.column("role_id", postgresql.UUID(as_uuid=True)),
        sa.column("permission_id", postgresql.UUID(as_uuid=True)),
    )
    op.bulk_insert(role_permission_table, list(_iter_role_permission_rows()))


def _convert_legacy_admins() -> None:
    bind = op.get_bind()
    existing_admins = bind.execute(
        sa.text(
            """
            SELECT user_id, granted_by_user_id, granted_at
            FROM user_global_roles
            WHERE role = 'admin' AND revoked_at IS NULL
            """
        )
    ).mappings()
    for assignment in existing_admins:
        bind.execute(
            sa.text(
                """
                INSERT INTO user_roles (id, user_id, role_id, granted_by_user_id, granted_at)
                VALUES (:id, :user_id, :role_id, :granted_by_user_id, :granted_at)
                ON CONFLICT (user_id, role_id) DO NOTHING
                """
            ),
            {
                "id": uuid.uuid4(),
                "user_id": assignment["user_id"],
                "role_id": _role_id("admin"),
                "granted_by_user_id": assignment["granted_by_user_id"],
                "granted_at": assignment["granted_at"],
            },
        )


def _backfill_members() -> None:
    bind = op.get_bind()
    active_verified_users = bind.execute(
        sa.text(
            """
            SELECT id
            FROM users
            WHERE status = 'active' AND email_verified_at IS NOT NULL
            """
        )
    ).mappings()
    for user in active_verified_users:
        bind.execute(
            sa.text(
                """
                INSERT INTO user_roles (id, user_id, role_id, granted_at)
                VALUES (:id, :user_id, :role_id, now())
                ON CONFLICT (user_id, role_id) DO NOTHING
                """
            ),
            {
                "id": uuid.uuid4(),
                "user_id": user["id"],
                "role_id": _role_id("member"),
            },
        )


def upgrade() -> None:
    _create_rbac_tables()
    _seed_rbac_catalog()
    _convert_legacy_admins()
    _backfill_members()

    op.drop_index("user_global_roles_role_idx", table_name="user_global_roles")
    op.drop_table("user_global_roles")
    GLOBAL_ROLE.drop(op.get_bind(), checkfirst=True)


def _restore_legacy_global_roles_table() -> None:
    bind = op.get_bind()
    GLOBAL_ROLE.create(bind, checkfirst=True)
    op.create_table(
        "user_global_roles",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("role", GLOBAL_ROLE, nullable=False),
        sa.Column("granted_by_user_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column(
            "granted_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(
            ["granted_by_user_id"],
            ["users.id"],
            name=op.f("fk_user_global_roles_granted_by_user_id_users"),
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_user_global_roles_user_id_users"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_user_global_roles")),
        sa.UniqueConstraint("user_id", "role", name="user_global_roles_user_role_uq"),
    )
    op.create_index("user_global_roles_role_idx", "user_global_roles", ["role"])


def _convert_admins_back_to_legacy() -> None:
    bind = op.get_bind()
    admin_assignments = bind.execute(
        sa.text(
            """
            SELECT ur.user_id, ur.granted_by_user_id, ur.granted_at, ur.revoked_at
            FROM user_roles ur
            JOIN roles r ON r.id = ur.role_id
            WHERE r.slug = 'admin'
            """
        )
    ).mappings()
    for assignment in admin_assignments:
        bind.execute(
            sa.text(
                """
                INSERT INTO user_global_roles
                    (id, user_id, role, granted_by_user_id, granted_at, revoked_at)
                VALUES
                    (:id, :user_id, 'admin', :granted_by_user_id, :granted_at, :revoked_at)
                ON CONFLICT (user_id, role) DO NOTHING
                """
            ),
            {
                "id": uuid.uuid4(),
                "user_id": assignment["user_id"],
                "granted_by_user_id": assignment["granted_by_user_id"],
                "granted_at": assignment["granted_at"],
                "revoked_at": assignment["revoked_at"],
            },
        )


def downgrade() -> None:
    _restore_legacy_global_roles_table()
    _convert_admins_back_to_legacy()

    op.drop_index("user_roles_revoked_at_idx", table_name="user_roles")
    op.drop_index("user_roles_role_id_idx", table_name="user_roles")
    op.drop_index("user_roles_user_id_idx", table_name="user_roles")
    op.drop_table("user_roles")

    op.drop_index("role_permissions_revoked_at_idx", table_name="role_permissions")
    op.drop_index("role_permissions_permission_id_idx", table_name="role_permissions")
    op.drop_index("role_permissions_role_id_idx", table_name="role_permissions")
    op.drop_table("role_permissions")

    op.drop_index("module_permissions_assignable_idx", table_name="module_permissions")
    op.drop_index("module_permissions_admin_only_idx", table_name="module_permissions")
    op.drop_index("module_permissions_module_idx", table_name="module_permissions")
    op.drop_table("module_permissions")

    op.drop_index("roles_is_protected_idx", table_name="roles")
    op.drop_index("roles_deleted_at_idx", table_name="roles")
    op.drop_table("roles")
