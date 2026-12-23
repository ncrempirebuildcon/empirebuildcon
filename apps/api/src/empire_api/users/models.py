"""Staff accounts, their sessions, one-time password tokens, and the emailed sign-in code (D-009,
D-063, SECURITY.md §1).

INVARIANT: `password_hash` is NULL until the person sets a password through their one-time
setup link. No account ever has a password chosen by someone else.

Sign-in code (D-063, users/sign_in.py): `sign_in_challenge` is the short-lived second step of a
sign-in, the 6-digit code emailed to the account (the `__Host-empire_2fa` cookie names one row).
D-063 removed the authenticator-app two-factor and its tables.
"""

from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import CheckConstraint, ForeignKey, Index, SmallInteger, String, func, text
from sqlalchemy.orm import Mapped, mapped_column, relationship

from empire_api.db import Base, created_at_column, uuid_pk
from empire_api.timeutil import utcnow


class User(Base):
    __tablename__ = "app_user"  # WHY: "user" is a reserved word in PostgreSQL

    id: Mapped[uuid.UUID] = uuid_pk()
    email: Mapped[str] = mapped_column(String(254))  # stored lower-case; unique index below
    name: Mapped[str] = mapped_column(String(80))
    phone: Mapped[str | None] = mapped_column(String(20))
    role: Mapped[str] = mapped_column(String(32))
    is_active: Mapped[bool] = mapped_column(server_default=text("true"))
    password_hash: Mapped[str | None] = mapped_column(String(255))
    password_changed_at: Mapped[datetime | None] = mapped_column()
    locked_until: Mapped[datetime | None] = mapped_column()
    last_login_at: Mapped[datetime | None] = mapped_column()
    created_at: Mapped[datetime] = created_at_column()
    updated_at: Mapped[datetime] = mapped_column(server_default=func.now(), onupdate=func.now())

    sessions: Mapped[list[UserSession]] = relationship(
        back_populates="user", cascade="all, delete-orphan", passive_deletes=True
    )

    __table_args__ = (
        Index("uq_app_user_email_lower", func.lower(email), unique=True),
        CheckConstraint(
            "role IN ('super_admin', 'admin', 'sales', 'marketing', 'content_editor')",
            name="role_valid",
        ),
    )

    @property
    def status(self) -> str:
        """For the CMS list: deactivated, invited (no password yet), locked (from at least one
        network, until `locked_until`) or active, in that order of precedence."""
        if not self.is_active:
            return "deactivated"
        if self.password_hash is None:
            return "invited"
        if self.locked_until is not None and self.locked_until > utcnow():
            return "locked"
        return "active"


class UserSession(Base):
    """A signed-in browser. The JWT in the cookie names this row (`sid`); revoking it signs out.

    Lasts 24 hours from the sign-in (`expires_at`), with no idle limit (D-063); `last_seen_at`
    only records activity. `revoked_reason` is "replaced" when a sign-in on another device ended
    it (production allows one device at a time, D-063), so that browser can say why.
    """

    __tablename__ = "user_session"

    id: Mapped[uuid.UUID] = uuid_pk()
    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("app_user.id", ondelete="CASCADE"), index=True
    )
    created_at: Mapped[datetime] = created_at_column()
    last_seen_at: Mapped[datetime] = mapped_column()
    expires_at: Mapped[datetime] = mapped_column(index=True)
    revoked_at: Mapped[datetime | None] = mapped_column()
    revoked_reason: Mapped[str | None] = mapped_column(String(16))
    ip_hash: Mapped[str | None] = mapped_column(String(64))
    user_agent: Mapped[str | None] = mapped_column(String(200))

    user: Mapped[User] = relationship(back_populates="sessions")


class PasswordResetToken(Base):
    """A single-use link to set a password: `reset` (30 min) or `setup` for new accounts (24 h).

    SECURITY: only the SHA-256 of the token is stored (platform/crypto.py hash_token).
    """

    __tablename__ = "password_reset_token"

    id: Mapped[uuid.UUID] = uuid_pk()
    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("app_user.id", ondelete="CASCADE"), index=True
    )
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    purpose: Mapped[str] = mapped_column(String(16))
    expires_at: Mapped[datetime] = mapped_column(index=True)
    used_at: Mapped[datetime | None] = mapped_column()
    created_at: Mapped[datetime] = created_at_column()

    __table_args__ = (CheckConstraint("purpose IN ('reset', 'setup')", name="purpose_valid"),)


class SignInChallenge(Base):
    """The second step of a sign-in: a correct password that still needs the 6-digit code emailed
    to the account (D-063). Named by the `__Host-empire_2fa` cookie.

    SECURITY:
      - Only the SHA-256 of the cookie's token is stored, and only a keyed hash of the code
        (`code_hash`, platform/crypto.py data_digest, bound to this row's id), so a database copy
        holds neither.
      - A challenge lives 10 minutes, is bound to the network the password came from
        (`network_hash`), and is claimed once (`used_at`, one conditional UPDATE) when the real
        session starts.
      - Only the newest code works (a resend replaces `code_hash`). `codes_tried` is counted
        before each check (one atomic UPDATE) and closes the challenge after 5 tries; `codes_sent`
        caps resends at 3 more.
    """

    __tablename__ = "sign_in_challenge"

    id: Mapped[uuid.UUID] = uuid_pk()
    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("app_user.id", ondelete="CASCADE"), index=True
    )
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    step: Mapped[str] = mapped_column(String(8))
    network_hash: Mapped[str] = mapped_column(String(64))
    code_hash: Mapped[str | None] = mapped_column(String(64))
    code_sent_at: Mapped[datetime | None] = mapped_column()
    codes_sent: Mapped[int] = mapped_column(SmallInteger, default=0, server_default=text("0"))
    codes_tried: Mapped[int] = mapped_column(SmallInteger, default=0, server_default=text("0"))
    expires_at: Mapped[datetime] = mapped_column(index=True)
    used_at: Mapped[datetime | None] = mapped_column()
    created_at: Mapped[datetime] = created_at_column()

    __table_args__ = (CheckConstraint("step IN ('email')", name="step_valid"),)
