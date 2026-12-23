"""Auth endpoints: /api/v1/auth/* (design contract tag "Auth").

Collaborators: users/sign_in.py and users/service.py do the work; this module only maps HTTP to
service calls, sets and clears the cookies, and shapes responses.

Contract change (D-063): `login` always answers 202 with SignInCodeSent (and the
`__Host-empire_2fa` cookie, no session): a 6-digit code goes to the account's email, and
`POST /auth/code` with it starts the session. `POST /auth/code/resend` sends a new one.
"""

from __future__ import annotations

from typing import Annotated, Any, Final

from fastapi import APIRouter, BackgroundTasks, Cookie, Depends, Request, Response
from fastapi.responses import JSONResponse
from sqlalchemy.orm import Session

from empire_api.db import get_db
from empire_api.errors import problem_responses
from empire_api.integrations.outbox_drain import drain_soon
from empire_api.platform.crypto import client_ip
from empire_api.users import schemas, service, sign_in
from empire_api.users.challenge_cookie import (
    CHALLENGE_COOKIE,
    clear_challenge_cookie,
    set_challenge_cookie,
)
from empire_api.users.deps import PUBLIC, CurrentSession, signed_in_route
from empire_api.users.models import User as UserRow
from empire_api.users.roles import permissions_for
from empire_api.users.schemas import (
    LoginRequest,
    Me,
    PasswordChange,
    PasswordForgot,
    PasswordReset,
    SignInCode,
    SignInCodeSent,
)
from empire_api.users.sessions import (
    SessionInfo,
    clear_session_cookie,
    csrf_token_for,
    set_session_cookie,
)

router = APIRouter(
    prefix="/api/v1/auth", tags=["Auth"], responses=problem_responses(401, 403, 422, 429)
)
Db = Annotated[Session, Depends(get_db)]
ChallengeToken = Annotated[str | None, Cookie(alias=CHALLENGE_COOKIE, include_in_schema=False)]
CODE_RATE: Final = (
    "5 tries per sign-in (then it ends), and 20 codes per account per hour across networks "
    "(429 after). A new code at most once a minute, 3 times per sign-in."
)


def request_meta(request: Request) -> service.RequestMeta:
    return service.RequestMeta(ip=client_ip(request), user_agent=request.headers.get("user-agent"))


def me_for(db: Session, user: UserRow, csrf_token: str) -> Me:
    """`Me` for a signed-in account (also the answer of a completed sign-in)."""
    base = schemas.User.model_validate(user).model_dump()
    return Me(**base, permissions=permissions_for(user.role), csrf_token=csrf_token)


def me_payload(db: Session, info: SessionInfo) -> Me:
    return me_for(db, info.user, info.csrf_token)


def signed_in_answer(db: Session, done: sign_in.SignedIn, response: Response) -> Me:
    """Set the session cookie on `response` and answer with `Me`."""
    set_session_cookie(response, done.token)
    return me_for(db, done.user, csrf_token_for(done.session_id))


def _code_sent(result: sign_in.CodeSent) -> JSONResponse:
    sent = SignInCodeSent(
        email=result.user.email,
        expires_in_seconds=result.expires_in_seconds,
        resend_after_seconds=result.resend_after_seconds,
    )
    answer = JSONResponse(sent.model_dump(), status_code=202)
    set_challenge_cookie(answer, result.challenge_token)
    return answer


def _second_step() -> dict[str, Any]:
    marker = dict(PUBLIC["openapi_extra"])
    return {"openapi_extra": {**marker, "x-rate-limit": CODE_RATE, "x-cookie": CHALLENGE_COOKIE}}


@router.post(
    "/login",
    status_code=202,
    response_model=SignInCodeSent,
    operation_id="login",
    responses={
        202: {
            "description": "Password right; a 6-digit code was emailed to the account (no "
            "session yet). Sets the __Host-empire_2fa cookie (HttpOnly, SameSite=Strict, "
            "10 minutes)."
        }
    },
    **PUBLIC,
)
def login(
    body: LoginRequest, request: Request, background: BackgroundTasks, db: Db
) -> JSONResponse:
    """Sign in, step 1. 5 failed passwords lock the account for 15 minutes on that network. A
    right password emails a code; the session starts only after it (POST /auth/code)."""
    result = sign_in.login(db, body.email, body.password, request_meta(request))
    drain_soon(background)  # the code email goes out straight away
    return _code_sent(result)


@router.post(
    "/code",
    response_model=Me,
    operation_id="sign_in_code",
    summary="Sign-in step 2: the 6-digit code from the email",
    **_second_step(),
)
def sign_in_code(
    body: SignInCode,
    request: Request,
    response: Response,
    db: Db,
    challenge: ChallengeToken = None,
) -> Me:
    """Completes the sign-in started by `login`'s 202: sets the session cookie (24 hours) and
    clears the challenge cookie. In production every other session of the account ends (one
    device at a time). A wrong code answers 401; the 5th ends the sign-in."""
    done = sign_in.verify_code(db, challenge, body.code, request_meta(request))
    clear_challenge_cookie(response)
    return signed_in_answer(db, done, response)


@router.post(
    "/code/resend",
    status_code=202,
    response_model=SignInCodeSent,
    operation_id="sign_in_code_resend",
    summary="Email a new sign-in code (the old one stops working)",
    **_second_step(),
)
def sign_in_code_resend(
    request: Request, background: BackgroundTasks, db: Db, challenge: ChallengeToken = None
) -> JSONResponse:
    """At most once a minute and 3 times per sign-in (429 otherwise)."""
    result = sign_in.resend_code(db, challenge, request_meta(request))
    drain_soon(background)
    return _code_sent(result)


@router.post("/logout", status_code=204, operation_id="logout", **signed_in_route(write=True))
def logout(info: CurrentSession, request: Request, db: Db) -> Response:
    """Sign out (revokes this session)."""
    service.logout(db, info.user, info.session, request_meta(request))
    response = Response(status_code=204)
    clear_session_cookie(response)
    return response


@router.get("/me", response_model=Me, operation_id="me", **signed_in_route())
def me(info: CurrentSession, db: Db) -> Me:
    """Current user, permissions and CSRF token."""
    return me_payload(db, info)


@router.post("/password/forgot", status_code=204, operation_id="password_forgot", **PUBLIC)
def password_forgot(
    body: PasswordForgot, request: Request, background: BackgroundTasks, db: Db
) -> Response:
    """Email a reset link (same reply whether or not the email exists)."""
    service.forgot_password(db, body.email, request_meta(request))
    drain_soon(background)
    return Response(status_code=204)


@router.post("/password/reset", status_code=204, operation_id="password_reset", **PUBLIC)
def password_reset(
    body: PasswordReset, request: Request, background: BackgroundTasks, db: Db
) -> Response:
    """Set a new password with a reset or account-setup token. Signs out everywhere."""
    service.reset_password(db, body.token, body.new_password, request_meta(request))
    drain_soon(background)  # the "password was reset" notice
    return Response(status_code=204)


@router.post(
    "/password/change",
    status_code=204,
    operation_id="password_change",
    **signed_in_route(write=True),
)
def password_change(
    body: PasswordChange,
    info: CurrentSession,
    request: Request,
    background: BackgroundTasks,
    db: Db,
) -> Response:
    """Change own password (other sessions are signed out)."""
    service.change_password(
        db,
        info.user,
        info.session,
        body.current_password,
        body.new_password,
        request_meta(request),
    )
    drain_soon(background)  # the "password was changed" notice
    return Response(status_code=204)
