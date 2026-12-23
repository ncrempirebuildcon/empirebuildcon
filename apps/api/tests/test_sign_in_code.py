"""The emailed sign-in code, 24-hour sessions and one device at a time in production (D-063).

Guards: no session before the code; the code is checked and counted like a password, 5 wrong
codes end the sign-in; only the newest code works and resends are limited; the code never
lands in plain text in the database, audit log or events; a session lasts 24 hours from the
sign-in with no idle limit; production signs the other device out and says why; staging and
development don't.
"""

from __future__ import annotations

from datetime import timedelta

import pytest
from cryptography.fernet import Fernet
from fastapi import FastAPI
from pydantic import SecretStr
from sqlalchemy import select, text, update
from sqlalchemy.orm import Session

from conftest import SignedIn, make_user, new_client, sent_code, sign_in
from empire_api.config import get_settings
from empire_api.platform.models import AuditLog, OutboxEvent
from empire_api.timeutil import utcnow
from empire_api.users import sign_in as sign_in_module
from empire_api.users.models import SignInChallenge, UserSession
from empire_api.users.sessions import SIGNED_IN_ELSEWHERE
from mail_support import login

CODE = "/api/v1/auth/code"
RESEND = "/api/v1/auth/code/resend"


def wrong(code: str) -> str:
    return "000000" if code != "000000" else "111111"


def as_env(monkeypatch: pytest.MonkeyPatch, env: str) -> None:
    """Run the app as `env`. Staging and production need a real Fernet key (config.py)."""
    settings = get_settings()
    monkeypatch.setattr(settings, "app_env", env)
    monkeypatch.setattr(settings, "data_encryption_key", SecretStr(Fernet.generate_key().decode()))


def back_date_last_send(db: Session, user_id: object, minutes: int = 2) -> None:
    db.execute(
        update(SignInChallenge)
        .where(SignInChallenge.user_id == user_id)
        .values(code_sent_at=utcnow() - timedelta(minutes=minutes))
    )
    db.commit()


# --- The two steps ------------------------------------------------------------------------------


def test_a_right_password_sends_a_code_and_starts_no_session(app: FastAPI) -> None:
    user = make_user("sales", email="sales@example.com")
    client = new_client(app)
    r = login(client, user.email)
    assert r.status_code == 202
    body = r.json()
    assert body == {
        "status": "code_sent",
        "email": "sales@example.com",
        "expires_in_seconds": 600,
        "resend_after_seconds": 60,
    }
    cookie = r.headers["set-cookie"]
    assert cookie.startswith("__Host-empire_2fa=") and "HttpOnly" in cookie
    assert "SameSite=strict" in cookie and "Max-Age=600" in cookie
    assert "__Host-empire_session" not in cookie
    assert client.get("/api/v1/auth/me").status_code == 401


def test_the_code_finishes_the_sign_in_once(app: FastAPI) -> None:
    user = make_user("sales", email="sales@example.com")
    client = new_client(app)
    login(client, user.email)
    code = sent_code(user.id)
    r = client.post(CODE, json={"code": code})
    assert r.status_code == 200 and r.json()["email"] == user.email
    session_cookie = r.headers["set-cookie"]
    assert "__Host-empire_session=" in session_cookie and "Max-Age=86400" in session_cookie
    assert client.get("/api/v1/auth/me").status_code == 200
    assert client.post(CODE, json={"code": code}).status_code == 401  # single use


@pytest.mark.parametrize("bad", ["12345", "1234567", "abcdef", ""])
def test_a_code_must_be_six_digits(app: FastAPI, bad: str) -> None:
    user = make_user("sales", email="sales@example.com")
    client = new_client(app)
    login(client, user.email)
    assert client.post(CODE, json={"code": bad}).status_code == 422


def test_without_the_cookie_the_code_does_nothing(app: FastAPI) -> None:
    user = make_user("sales", email="sales@example.com")
    login(new_client(app), user.email)
    r = new_client(app).post(CODE, json={"code": sent_code(user.id)})
    assert r.status_code == 401 and r.json()["detail"] == sign_in_module.CHALLENGE_EXPIRED


def test_five_wrong_codes_end_the_sign_in(app: FastAPI, db: Session) -> None:
    user = make_user("sales", email="sales@example.com")
    client = new_client(app)
    login(client, user.email)
    code = sent_code(user.id)
    for _ in range(4):
        r = client.post(CODE, json={"code": wrong(code)})
        assert r.status_code == 401 and r.json()["detail"] == sign_in_module.WRONG_CODE
    r = client.post(CODE, json={"code": wrong(code)})
    assert r.status_code == 401 and r.json()["detail"] == sign_in_module.TOO_MANY_WRONG
    assert client.post(CODE, json={"code": code}).status_code == 401
    failed = db.scalars(select(AuditLog).where(AuditLog.action == "auth.sign_in_code_failed")).all()
    assert len(failed) == 5


def test_four_wrong_passwords_then_the_right_one_can_still_finish(app: FastAPI) -> None:
    """D-063: codes don't count on the password counter, so a person who mistyped the password
    four times can still enter the code; after a wrong code too."""
    user = make_user("sales", email="sales@example.com")
    client = new_client(app)
    for _ in range(4):
        assert login(client, user.email, "a wrong password!").status_code == 401
    assert login(client, user.email).status_code == 202
    code = sent_code(user.id)
    assert client.post(CODE, json={"code": wrong(code)}).status_code == 401
    assert client.post(CODE, json={"code": code}).status_code == 200
    # The completed sign-in cleared the password counter.
    for _ in range(4):
        assert login(new_client(app), user.email, "a wrong password!").status_code == 401


def test_codes_are_capped_per_account_across_sign_ins(
    app: FastAPI, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(sign_in_module.lockout, "CODE_LIMIT_PER_HOUR", 3)
    user = make_user("sales", email="sales@example.com")
    first = new_client(app)
    login(first, user.email)
    for _ in range(3):
        assert first.post(CODE, json={"code": wrong(sent_code(user.id))}).status_code == 401
    second = new_client(app)
    login(second, user.email)
    r = second.post(CODE, json={"code": sent_code(user.id)})
    assert r.status_code == 429 and "about an hour" in r.json()["detail"]


def test_the_code_is_bound_to_the_network(app: FastAPI, db: Session) -> None:
    user = make_user("sales", email="sales@example.com")
    client = new_client(app)
    login(client, user.email)
    db.execute(update(SignInChallenge).values(network_hash="another network"))
    db.commit()
    assert client.post(CODE, json={"code": sent_code(user.id)}).status_code == 401


def test_the_sign_in_times_out(app: FastAPI, db: Session) -> None:
    user = make_user("sales", email="sales@example.com")
    client = new_client(app)
    login(client, user.email)
    db.execute(update(SignInChallenge).values(expires_at=utcnow() - timedelta(seconds=1)))
    db.commit()
    r = client.post(CODE, json={"code": sent_code(user.id)})
    assert r.status_code == 401 and r.json()["detail"] == sign_in_module.CHALLENGE_EXPIRED


# --- Resending ----------------------------------------------------------------------------------


def test_resend_waits_a_minute_and_only_the_newest_code_works(app: FastAPI, db: Session) -> None:
    user = make_user("sales", email="sales@example.com")
    client = new_client(app)
    login(client, user.email)
    first = sent_code(user.id)
    soon = client.post(RESEND)
    assert soon.status_code == 429 and soon.json()["detail"] == sign_in_module.RESEND_TOO_SOON
    assert 1 <= int(soon.headers["retry-after"]) <= 61
    back_date_last_send(db, user.id)
    again = client.post(RESEND)
    assert again.status_code == 202 and again.json()["status"] == "code_sent"
    newest = sent_code(user.id)
    if newest != first:
        assert client.post(CODE, json={"code": first}).status_code == 401
    assert client.post(CODE, json={"code": newest}).status_code == 200


def test_at_most_three_resends(app: FastAPI, db: Session) -> None:
    user = make_user("sales", email="sales@example.com")
    client = new_client(app)
    login(client, user.email)
    for _ in range(3):
        back_date_last_send(db, user.id)
        assert client.post(RESEND).status_code == 202
    back_date_last_send(db, user.id)
    r = client.post(RESEND)
    assert r.status_code == 429 and r.json()["detail"] == sign_in_module.RESEND_LIMIT
    sends = db.scalars(select(OutboxEvent).where(OutboxEvent.type == "user.sign_in_code")).all()
    assert len(sends) == 4


# --- Secrets stay secret ------------------------------------------------------------------------


def test_the_code_is_never_stored_in_plain_text(app: FastAPI, db: Session) -> None:
    user = make_user("sales", email="sales@example.com")
    client = new_client(app)
    login(client, user.email)
    code = sent_code(user.id)
    client.post(CODE, json={"code": wrong(code)})
    client.post(CODE, json={"code": code})
    challenge = db.scalars(select(SignInChallenge)).one()
    assert challenge.code_hash and code not in challenge.code_hash
    for table in ("sign_in_challenge", "audit_log", "outbox_event"):
        dump = str(db.execute(text(f"SELECT * FROM {table}")).all())  # noqa: S608 — fixed names
        assert code not in dump, table


# --- 24-hour sessions ---------------------------------------------------------------------------


def test_a_session_lasts_24_hours_with_no_idle_limit(app: FastAPI, db: Session) -> None:
    person = sign_in(new_client(app), make_user("sales", email="sales@example.com"))
    row = db.scalars(select(UserSession)).one()
    lifetime = row.expires_at - row.created_at
    assert abs(lifetime - timedelta(hours=24)) < timedelta(seconds=5)
    # Ten quiet hours used to end it (the 8-hour idle limit); now only the 24 hours count.
    db.execute(update(UserSession).values(last_seen_at=utcnow() - timedelta(hours=10)))
    db.commit()
    assert person.client.get("/api/v1/auth/me").status_code == 200
    db.execute(update(UserSession).values(expires_at=utcnow() - timedelta(seconds=1)))
    db.commit()
    r = person.client.get("/api/v1/auth/me")
    assert r.status_code == 401 and r.json()["type"] == "about:blank"


# --- One device at a time (production only) -----------------------------------------------------


def test_production_signs_the_other_device_out_and_says_why(
    app: FastAPI, db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    as_env(monkeypatch, "production")
    user = make_user("super_admin", email="owner@example.com")
    laptop = sign_in(new_client(app), user)
    phone = sign_in(new_client(app), user)
    r = laptop.client.get("/api/v1/auth/me")
    assert r.status_code == 401
    assert r.json()["type"] == SIGNED_IN_ELSEWHERE
    assert r.json()["detail"] == (
        "You were signed out because your account signed in on another device."
    )
    assert phone.client.get("/api/v1/auth/me").status_code == 200
    login_rows = db.scalars(
        select(AuditLog).where(AuditLog.action == "auth.login").order_by(AuditLog.id)
    ).all()
    assert login_rows[-1].changes["other_sessions_ended"] == [None, 1]
    # Another account's session is untouched.
    other = sign_in(new_client(app), make_user("sales", email="sales@example.com"))
    assert phone.client.get("/api/v1/auth/me").status_code == 200
    assert other.client.get("/api/v1/auth/me").status_code == 200


def test_a_plain_sign_out_is_not_called_another_device(
    app: FastAPI, monkeypatch: pytest.MonkeyPatch
) -> None:
    as_env(monkeypatch, "production")
    person = sign_in(new_client(app), make_user("sales", email="sales@example.com"))
    stale_cookie = person.client.cookies.get("__Host-empire_session")
    person.client.post("/api/v1/auth/logout", headers=person.headers())
    person.client.cookies.set("__Host-empire_session", stale_cookie or "")
    r = person.client.get("/api/v1/auth/me")
    assert r.status_code == 401 and r.json()["type"] == "about:blank"


@pytest.mark.parametrize("env", ["staging", "test"])
def test_staging_keeps_several_devices(
    app: FastAPI, monkeypatch: pytest.MonkeyPatch, env: str
) -> None:
    as_env(monkeypatch, env)
    user = make_user("super_admin", email="owner@example.com")
    laptop = sign_in(new_client(app), user)
    phone = sign_in(new_client(app), user)
    assert laptop.client.get("/api/v1/auth/me").status_code == 200
    assert phone.client.get("/api/v1/auth/me").status_code == 200


def test_signed_in_owner_fixture_still_works(owner: SignedIn) -> None:
    assert owner.client.get("/api/v1/auth/me").json()["role"] == "super_admin"
