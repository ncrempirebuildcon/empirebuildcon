"""Signing in: the password step, then the 6-digit code emailed to the account (D-063).

Collaborators: users/lockout.py (counting), users/sessions.py (the real session),
users/passwords.py, platform/outbox.py (the code email, sent by mail/handlers.py),
users/routes_auth.py (HTTP, cookies).
Implements: D-009, D-027 (lockout), D-063 (email code, 24-hour session, one device in
production), SECURITY.md §1.

How a sign-in works:
  1. `login`: the network limit, then the account/network counter (counted BEFORE checking),
     then the password. Wrong → 401 with one generic message for unknown emails and wrong
     passwords alike.
  2. Correct → NO session yet. A sign-in challenge is stored (10 minutes, single use, bound to
     this account and network) and its token goes into the `__Host-empire_2fa` cookie. A
     6-digit code is made, only its keyed hash is stored, and the code itself goes to the
     account's email address through the outbox, encrypted (`user.sign_in_code`).
  3. `verify_code`: the challenge must still be open and come from the same network. Each try
     is counted BEFORE the code is checked, twice: on the challenge (5 tries, then it closes) and
     on the account's code cap (20 an hour across networks, lockout.py step 5). A right code
     claims the challenge with one conditional UPDATE, and only then does the session start
     (24 hours) and the account/network password counter clear.
  4. `resend_code`: a new code for the same challenge, at most once a minute and 3 times; only
     the newest code works.
  5. Production allows one device at a time: a completed sign-in revokes the account's other
     sessions as "replaced" (users/sessions.py step 4). Staging and development don't, so the
     team can test on a phone and a computer together.

SECURITY: a correct password with a pending code leaves the password counter as it is (lockout.py
step 4), so "password, 5 wrong codes, password, …" is held to 5 passwords per 15 minutes per
network, at most 5 codes each, and 20 codes an hour in all: about 20 guesses an hour at a
one-in-a-million code that changes with every sign-in. WHY codes don't count on the password
counter: a person who mistyped the password 4 times and then got it right must still be able
to enter the code.
Challenge tokens are stored only as SHA-256 hashes and codes only as keyed hashes; codes and
tokens never reach logs, audit rows or plain-text event data.
"""

from __future__ import annotations

import secrets
import uuid
from dataclasses import dataclass
from datetime import timedelta
from typing import Final

from sqlalchemy import select, update
from sqlalchemy.orm import Session

from empire_api.config import get_settings
from empire_api.db import rows_affected
from empire_api.errors import ApiProblem
from empire_api.platform import audit, outbox
from empire_api.platform.crypto import (
    constant_time_equals,
    data_digest,
    hash_token,
    new_token,
)
from empire_api.timeutil import utcnow
from empire_api.users import lockout, passwords
from empire_api.users.models import SignInChallenge, User
from empire_api.users.service import (
    GENERIC_LOGIN_ERROR,
    RequestMeta,
    find_user_by_email,
)
from empire_api.users.sessions import REPLACED, revoke_sessions, start_session

STEP: Final = "email"
CHALLENGE_TTL: Final = timedelta(minutes=10)
CODE_DIGITS: Final = 6
MAX_CODE_TRIES: Final = 5
RESEND_AFTER: Final = timedelta(seconds=60)
MAX_CODES_SENT: Final = 4  # the first code and 3 resends
CODE_EVENT: Final = "user.sign_in_code"
_DIGEST_PURPOSE: Final = "sign_in_code"

CHALLENGE_EXPIRED: Final = "Your sign-in timed out. Enter your email and password again."
WRONG_CODE: Final = "That code isn't right. Check the latest email and try again."
TOO_MANY_WRONG: Final = "Too many wrong codes. Enter your email and password again for a new code."
RESEND_TOO_SOON: Final = "A new code can be sent a minute after the last one."
RESEND_LIMIT: Final = "No more codes for this sign-in. Enter your email and password again."


@dataclass(frozen=True)
class SignedIn:
    """A completed sign-in: the session cookie's token and its id."""

    user: User
    token: str
    session_id: uuid.UUID


@dataclass(frozen=True)
class CodeSent:
    """A correct password: the code is on its way by email (no session yet)."""

    user: User
    challenge_token: str
    expires_in_seconds: int
    resend_after_seconds: int


def login(db: Session, email: str, password: str, meta: RequestMeta) -> CodeSent:
    """Steps 1–2 of the module header. Commits."""
    ip_key = lockout.network_hash(meta.ip)
    lockout.guard_network(ip_key)
    attempt = lockout.guard_attempt(email, ip_key)
    user = find_user_by_email(db, email)
    ok = passwords.verify_password(user.password_hash if user else None, password)
    if user is None or not ok or not user.is_active:
        lockout.note_failure(db, user, attempt, meta.ip, action="auth.login_failed")
        db.commit()
        raise ApiProblem(401, GENERIC_LOGIN_ERROR)
    assert user.password_hash is not None  # noqa: S101 — verify_password returned True
    if passwords.needs_rehash(user.password_hash):
        user.password_hash = passwords.hash_password(password)
    token = new_token(32)
    challenge = SignInChallenge(
        user_id=user.id,
        token_hash=hash_token(token),
        step=STEP,
        network_hash=ip_key,
        expires_at=utcnow() + CHALLENGE_TTL,
    )
    db.add(challenge)
    db.flush()
    _send_code(db, user, challenge)
    audit.record(
        db,
        action="auth.sign_in_code_sent",
        entity_type="user",
        entity_id=user.id,
        actor_id=user.id,
        ip=meta.ip,
    )
    db.commit()
    return CodeSent(
        user=user,
        challenge_token=token,
        expires_in_seconds=int(CHALLENGE_TTL.total_seconds()),
        resend_after_seconds=int(RESEND_AFTER.total_seconds()),
    )


def finish(db: Session, user: User, meta: RequestMeta, ip_key: str) -> SignedIn:
    """Start the real session: counter cleared, new sid, audit row; in production, every other
    session of the account ends as "replaced" (one device at a time). Commits."""
    lockout.clear(user.email, ip_key)
    user.locked_until = None
    user.last_login_at = utcnow()
    session_row, token = start_session(db, user, ip_hash=ip_key, user_agent=meta.user_agent)
    changes: dict[str, object] = {"second_step": [None, "email_code"]}
    if get_settings().app_env == "production":
        ended = revoke_sessions(db, user.id, keep=session_row.id, reason=REPLACED)
        if ended:
            changes["other_sessions_ended"] = [None, ended]
    audit.record(
        db,
        action="auth.login",
        entity_type="user",
        entity_id=user.id,
        actor_id=user.id,
        ip=meta.ip,
        changes=changes,
    )
    db.commit()
    return SignedIn(user=user, token=token, session_id=session_row.id)


# --- The code step ------------------------------------------------------------------------------


def open_challenge(db: Session, token: str | None, meta: RequestMeta) -> SignInChallenge:
    """The challenge this cookie names, if it is open and from this network.

    Raises:
        ApiProblem: 401 CHALLENGE_EXPIRED otherwise: also for an account deactivated meanwhile,
            and for a challenge opened before the account's last password change.
    """
    if not token:
        raise ApiProblem(401, CHALLENGE_EXPIRED)
    row = db.scalar(select(SignInChallenge).where(SignInChallenge.token_hash == hash_token(token)))
    now = utcnow()
    if (
        row is None
        or row.used_at is not None
        or row.expires_at <= now
        or row.network_hash != lockout.network_hash(meta.ip)
    ):
        raise ApiProblem(401, CHALLENGE_EXPIRED)
    user = db.get(User, row.user_id)
    if user is None or not user.is_active:
        raise ApiProblem(401, CHALLENGE_EXPIRED)
    if user.password_changed_at is not None and row.created_at < user.password_changed_at:
        # SECURITY (review M1, belt and braces): a challenge opened with an older password never
        # finishes, even if a path forgot to close it (users/sessions.revoke_sessions).
        raise ApiProblem(401, CHALLENGE_EXPIRED)
    return row


def verify_code(db: Session, token: str | None, code: str, meta: RequestMeta) -> SignedIn:
    """Step 3: the emailed code completes the sign-in."""
    challenge = open_challenge(db, token, meta)
    user = _challenge_user(db, challenge)
    lockout.guard_code_rate(user)
    tries = _count_try(db, challenge)
    if tries > MAX_CODE_TRIES:
        raise ApiProblem(401, TOO_MANY_WRONG)
    if not code_matches(challenge, code):
        audit.record(
            db,
            action="auth.sign_in_code_failed",
            entity_type="user",
            entity_id=user.id,
            actor_id=None,
            ip=meta.ip,
        )
        if tries >= MAX_CODE_TRIES:
            challenge.used_at = utcnow()
            db.commit()
            raise ApiProblem(401, TOO_MANY_WRONG)
        db.commit()
        raise ApiProblem(401, WRONG_CODE)
    _claim(db, challenge)
    return finish(db, user, meta, challenge.network_hash)


def resend_code(db: Session, token: str | None, meta: RequestMeta) -> CodeSent:
    """Step 4: a new code for the same challenge (the old one stops working). Commits."""
    challenge = open_challenge(db, token, meta)
    user = _challenge_user(db, challenge)
    now = utcnow()
    if challenge.codes_sent >= MAX_CODES_SENT:
        raise ApiProblem(429, RESEND_LIMIT)
    if challenge.code_sent_at is not None and now - challenge.code_sent_at < RESEND_AFTER:
        wait = RESEND_AFTER - (now - challenge.code_sent_at)
        raise ApiProblem(
            429, RESEND_TOO_SOON, headers={"Retry-After": str(int(wait.total_seconds()) + 1)}
        )
    _send_code(db, user, challenge)
    audit.record(
        db,
        action="auth.sign_in_code_sent",
        entity_type="user",
        entity_id=user.id,
        actor_id=user.id,
        ip=meta.ip,
        changes={"resent": [None, True]},
    )
    db.commit()
    assert token is not None  # noqa: S101 — open_challenge refused a missing token
    left = challenge.expires_at - now
    return CodeSent(
        user=user,
        challenge_token=token,
        expires_in_seconds=max(int(left.total_seconds()), 0),
        resend_after_seconds=int(RESEND_AFTER.total_seconds()),
    )


def code_matches(challenge: SignInChallenge, code: str) -> bool:
    """Constant-time check of a code against the challenge's newest code."""
    if challenge.code_hash is None:
        return False
    return constant_time_equals(challenge.code_hash, _code_hash(challenge.id, code.strip()))


def code_is_current(db: Session, challenge_id: uuid.UUID, code: str) -> bool:
    """For the mail handler: the challenge is still open and this is its newest code, so a
    retried or late event never emails a code that can't be used."""
    row = db.get(SignInChallenge, challenge_id)
    return (
        row is not None
        and row.used_at is None
        and row.expires_at > utcnow()
        and code_matches(row, code)
    )


def _code_hash(challenge_id: uuid.UUID, code: str) -> str:
    # WHY bound to the challenge id: the same six digits on two challenges hash differently.
    return data_digest(_DIGEST_PURPOSE, f"{challenge_id}:{code}")


def _new_code() -> str:
    return f"{secrets.randbelow(10**CODE_DIGITS):0{CODE_DIGITS}d}"


def _send_code(db: Session, user: User, challenge: SignInChallenge) -> None:
    """A new code for the challenge: its keyed hash on the row, the code itself encrypted in
    the outbox event that the mail handler sends. Caller commits."""
    code = _new_code()
    challenge.code_hash = _code_hash(challenge.id, code)
    challenge.code_sent_at = utcnow()
    challenge.codes_sent += 1
    outbox.emit(
        db,
        type_=CODE_EVENT,
        aggregate_type="user",
        aggregate_id=user.id,
        actor_id=user.id,
        data={
            "user_id": str(user.id),
            "challenge_id": str(challenge.id),
            "code_encrypted": get_settings().fernet().encrypt(code.encode()).decode(),
            "expires_in_minutes": int(CHALLENGE_TTL.total_seconds() // 60),
        },
        contains_personal_data=True,
    )


def _challenge_user(db: Session, challenge: SignInChallenge) -> User:
    user = db.get(User, challenge.user_id)
    assert user is not None  # noqa: S101 — open_challenge checked it
    return user


def _count_try(db: Session, challenge: SignInChallenge) -> int:
    """SECURITY: count this try BEFORE checking the code, with one atomic UPDATE and a commit, so
    parallel requests can't squeeze in more than 5 tries. Returns the count including this one."""
    tries = db.execute(
        update(SignInChallenge)
        .where(SignInChallenge.id == challenge.id)
        .values(codes_tried=SignInChallenge.codes_tried + 1)
        .returning(SignInChallenge.codes_tried)
    ).scalar_one()
    db.commit()
    db.refresh(challenge)
    return int(tries)


def _claim(db: Session, challenge: SignInChallenge) -> None:
    """SECURITY: one conditional UPDATE, so two right codes sent at once start one session."""
    claimed = db.execute(
        update(SignInChallenge)
        .where(SignInChallenge.id == challenge.id, SignInChallenge.used_at.is_(None))
        .values(used_at=utcnow())
    )
    if rows_affected(claimed) != 1:
        db.rollback()
        raise ApiProblem(401, CHALLENGE_EXPIRED)
