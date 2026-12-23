"""Staff sessions: a signed JWT in the `__Host-empire_session` cookie, backed by a database row.

How it works:
  1. Login creates a `user_session` row (sid) and a JWT {sub=user id, sid, iat, exp}.
  2. Each request verifies the JWT signature and expiry, then loads the row: it must exist,
     belong to `sub`, not be revoked and be within its 24 hours. Only then is the user signed
     in. There is no idle limit (D-063): a session ends 24 hours after the sign-in, and the next
     sign-in asks for a new emailed code.
  3. Sign-out, password change and "revoke sessions" set `revoked_at`, which takes effect on the
     very next request (the reason for the row; a bare JWT can't be revoked).
  4. Production allows one device at a time (D-063): a completed sign-in revokes the account's
     other sessions with `revoked_reason = "replaced"` (users/sign_in.py). The next request from
     the old browser gets 401 with SIGNED_IN_ELSEWHERE as its problem type (users/deps.py), so
     the CMS can tell the person why they were signed out.

Implements: D-009, D-063, SECURITY.md §1 (cookie, lifetime, rotation), §3 (CSRF).

DO NOT CHANGE the cookie name or flags without owner approval: `__Host-` + Secure + Path=/ and no
Domain guarantee the cookie is first-party and can't be set by a sub-domain; HttpOnly keeps it
away from scripts; SameSite=Lax is the second CSRF layer.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any, Final

import jwt
from fastapi import Response
from sqlalchemy import update
from sqlalchemy.orm import Session

from empire_api.config import get_settings
from empire_api.db import rows_affected
from empire_api.platform.crypto import constant_time_equals, keyed_digest
from empire_api.timeutil import utcnow
from empire_api.users.models import SignInChallenge, User, UserSession

COOKIE_NAME = "__Host-empire_session"
ABSOLUTE_LIMIT = timedelta(hours=24)
REPLACED: Final = "replaced"
SIGNED_IN_ELSEWHERE: Final = "/problems/signed-in-elsewhere"
SIGNED_IN_ELSEWHERE_MESSAGE: Final = (
    "You were signed out because your account signed in on another device."
)
# PERF: refresh `last_seen_at` at most once a minute instead of writing on every request.
_TOUCH_EVERY = timedelta(minutes=1)
_ALGORITHM = "HS256"


@dataclass(frozen=True)
class SessionInfo:
    user: User
    session: UserSession

    @property
    def csrf_token(self) -> str:
        return csrf_token_for(self.session.id)


def csrf_token_for(sid: uuid.UUID) -> str:
    """CSRF token bound to one session: HMAC(SESSION_SECRET, sid). Nothing extra to store."""
    return keyed_digest("csrf", str(sid))


def csrf_matches(sid: uuid.UUID, presented: str | None) -> bool:
    return bool(presented) and constant_time_equals(csrf_token_for(sid), presented or "")


def start_session(
    db: Session, user: User, *, ip_hash: str | None, user_agent: str | None
) -> tuple[UserSession, str]:
    """Create a new session row and its signed token. Caller commits."""
    now = utcnow()
    row = UserSession(
        user_id=user.id,
        last_seen_at=now,
        expires_at=now + ABSOLUTE_LIMIT,
        ip_hash=ip_hash,
        user_agent=(user_agent or "")[:200] or None,
    )
    db.add(row)
    db.flush()
    token = jwt.encode(
        {
            "sub": str(user.id),
            "sid": str(row.id),
            "iat": int(now.timestamp()),
            "exp": int(row.expires_at.timestamp()),
            "typ": "session",
        },
        get_settings().session_secret.get_secret_value(),
        algorithm=_ALGORITHM,
    )
    return row, token


def _claims(token: str) -> tuple[uuid.UUID, uuid.UUID] | None:
    """(user id, session id) from a validly signed, unexpired token, else None."""
    try:
        claims: dict[str, Any] = jwt.decode(
            token,
            get_settings().session_secret.get_secret_value(),
            algorithms=[_ALGORITHM],
            options={"require": ["exp", "iat", "sub", "sid"]},
        )
        return uuid.UUID(claims["sub"]), uuid.UUID(claims["sid"])
    except jwt.PyJWTError, ValueError, KeyError:
        return None


def resolve_session(db: Session, token: str | None) -> SessionInfo | None:
    """Validate a cookie token against the session table. None = not signed in."""
    if not token:
        return None
    ids = _claims(token)
    if ids is None:
        return None
    sub, sid = ids
    row = db.get(UserSession, sid)
    now = utcnow()
    if row is None or row.user_id != sub or row.revoked_at is not None or now >= row.expires_at:
        return None
    user = row.user
    if not user.is_active:
        return None
    if now - row.last_seen_at >= _TOUCH_EVERY:
        row.last_seen_at = now
        db.commit()
    return SessionInfo(user=user, session=row)


def was_replaced(db: Session, token: str | None) -> bool:
    """True when this cookie's session ended because the account signed in on another device
    (and its 24 hours aren't over yet; after that, "please sign in" is the honest answer)."""
    ids = _claims(token) if token else None
    if ids is None:
        return False
    row = db.get(UserSession, ids[1])
    return (
        row is not None
        and row.user_id == ids[0]
        and row.revoked_reason == REPLACED
        and utcnow() < row.expires_at
    )


def revoke_sessions(
    db: Session,
    user_id: uuid.UUID,
    *,
    keep: uuid.UUID | None = None,
    now: datetime | None = None,
    reason: str | None = None,
) -> int:
    """Revoke every live session of a user (optionally keeping one), and close every open
    sign-in challenge of theirs. Returns how many sessions were revoked. Caller commits.
    `reason` is stored on the revoked rows ("replaced": a sign-in on another device, D-063).

    SECURITY (part 5 review M1): a sign-in challenge (users/sign_in.py) is a session in waiting:
    whoever holds its cookie can finish it with the emailed code. So every path that signs
    someone out everywhere (password reset or change, "sign out everywhere", deactivation, role
    change) closes those too.
    """
    when = now or utcnow()
    stmt = (
        update(UserSession)
        .where(UserSession.user_id == user_id, UserSession.revoked_at.is_(None))
        .values(revoked_at=when, revoked_reason=reason)
    )
    if keep is not None:
        stmt = stmt.where(UserSession.id != keep)
    revoked = rows_affected(db.execute(stmt))
    db.execute(
        update(SignInChallenge)
        .where(SignInChallenge.user_id == user_id, SignInChallenge.used_at.is_(None))
        .values(used_at=when)
    )
    return revoked


def set_session_cookie(response: Response, token: str) -> None:
    response.set_cookie(
        COOKIE_NAME,
        token,
        max_age=int(ABSOLUTE_LIMIT.total_seconds()),
        path="/",
        secure=True,
        httponly=True,
        samesite="lax",
    )


def clear_session_cookie(response: Response) -> None:
    response.delete_cookie(COOKIE_NAME, path="/", secure=True, httponly=True, samesite="lax")
