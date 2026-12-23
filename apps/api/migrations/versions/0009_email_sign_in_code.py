"""Sign-in with an emailed code; 24-hour sessions; one device at a time in production (D-063).

Revision ID: 0009
Revises: 0008
Created: 2026-12-23 21:00:00.000000+00:00

What changes and why: the owner chose a 6-digit code emailed at every sign-in over the
authenticator app (D-063). `sign_in_challenge` now holds the code's keyed hash, when it was
sent, how many were sent and how many were tried; its only step is `email`. Open
challenges of the old steps are closed first (they live 5 minutes anyway). `user_session`
gains `revoked_reason`, so a browser signed out by a sign-in on another device can be told why.
Live sessions are cut to 24 hours from their start. The authenticator-app tables
(`user_two_factor`, `two_factor_recovery_code`) and the `admin_2fa` flag are removed.
Downgrade: recreates the two tables empty and the old step rule; it can't bring back
authenticator secrets or recovery codes (none were in use when this shipped), and sessions
keep their shortened end.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0009"
down_revision: str | None = "0008"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute("DELETE FROM sign_in_challenge")
    op.drop_constraint(op.f("ck_sign_in_challenge_step_valid"), "sign_in_challenge", type_="check")
    op.create_check_constraint(
        op.f("ck_sign_in_challenge_step_valid"), "sign_in_challenge", "step IN ('email')"
    )
    op.add_column("sign_in_challenge", sa.Column("code_hash", sa.String(length=64), nullable=True))
    op.add_column(
        "sign_in_challenge", sa.Column("code_sent_at", sa.DateTime(timezone=True), nullable=True)
    )
    op.add_column(
        "sign_in_challenge",
        sa.Column("codes_sent", sa.SmallInteger(), server_default=sa.text("0"), nullable=False),
    )
    op.add_column(
        "sign_in_challenge",
        sa.Column("codes_tried", sa.SmallInteger(), server_default=sa.text("0"), nullable=False),
    )
    op.add_column("user_session", sa.Column("revoked_reason", sa.String(length=16), nullable=True))
    op.execute(
        "UPDATE user_session SET expires_at = LEAST(expires_at, created_at + interval '24 hours') "
        "WHERE revoked_at IS NULL"
    )
    op.drop_index(
        op.f("ix_two_factor_recovery_code_user_id"), table_name="two_factor_recovery_code"
    )
    op.drop_table("two_factor_recovery_code")
    op.drop_table("user_two_factor")
    op.execute("DELETE FROM feature_flag WHERE key = 'admin_2fa'")


def downgrade() -> None:
    op.create_table(
        "user_two_factor",
        sa.Column("user_id", sa.UUID(), nullable=False),
        sa.Column("secret_encrypted", sa.Text(), nullable=False),
        sa.Column("confirmed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_used_step", sa.BigInteger(), nullable=True),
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
            ["user_id"],
            ["app_user.id"],
            name=op.f("fk_user_two_factor_user_id_app_user"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("user_id", name=op.f("pk_user_two_factor")),
    )
    op.create_table(
        "two_factor_recovery_code",
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column("user_id", sa.UUID(), nullable=False),
        sa.Column("code_hash", sa.String(length=64), nullable=False),
        sa.Column("used_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["app_user.id"],
            name=op.f("fk_two_factor_recovery_code_user_id_app_user"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_two_factor_recovery_code")),
        sa.UniqueConstraint("code_hash", name=op.f("uq_two_factor_recovery_code_code_hash")),
    )
    op.create_index(
        op.f("ix_two_factor_recovery_code_user_id"),
        "two_factor_recovery_code",
        ["user_id"],
        unique=False,
    )
    op.drop_column("user_session", "revoked_reason")
    op.execute("DELETE FROM sign_in_challenge")
    op.drop_column("sign_in_challenge", "codes_tried")
    op.drop_column("sign_in_challenge", "codes_sent")
    op.drop_column("sign_in_challenge", "code_sent_at")
    op.drop_column("sign_in_challenge", "code_hash")
    op.drop_constraint(op.f("ck_sign_in_challenge_step_valid"), "sign_in_challenge", type_="check")
    op.create_check_constraint(
        op.f("ck_sign_in_challenge_step_valid"), "sign_in_challenge", "step IN ('verify', 'setup')"
    )
