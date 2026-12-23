"""Request and response models for auth and user administration (design contract schemas
LoginRequest, Me, User, UserInput, Role, PasswordForgot/Reset/Change, AuditEntry, PageMeta).

Contract additions (Phase 4 part 5): `User.status` and `invite_sent_at`; `Role.summary` and
`user_count`; `Permission` (the role table's rows); `AuditEntry.actor` gains `role`.
D-063: the emailed sign-in code (SignInCodeSent, SignInCode) replaced the authenticator-app
two-factor shapes, and `User.two_factor_enabled` and Me's two-factor fields are gone.

SECURITY: staff request bodies use `extra="forbid"` so unknown fields are rejected
(SECURITY.md §5), and every string has a length limit. Passwords and codes are hidden from
`repr` (SECURITY.md §8: error reports never carry them).
"""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, EmailStr, Field, StringConstraints

from empire_api.users.passwords import MAX_LENGTH, MIN_LENGTH
from empire_api.users.roles import RoleKey

UserStatus = Literal["active", "invited", "locked", "deactivated"]

Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
Phone = Annotated[str, StringConstraints(strip_whitespace=True, max_length=20)]


class StrictModel(BaseModel):
    # SECURITY: request bodies here carry passwords and codes; hide_input_in_errors keeps the
    # value out of a ValidationError's text, in case one is ever logged or reported.
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)


class LoginRequest(StrictModel):
    email: EmailStr
    password: str = Field(min_length=1, max_length=MAX_LENGTH, repr=False)


class PasswordForgot(StrictModel):
    email: EmailStr


class PasswordReset(StrictModel):
    token: str = Field(min_length=16, max_length=200)
    new_password: str = Field(min_length=MIN_LENGTH, max_length=MAX_LENGTH, repr=False)


class PasswordChange(StrictModel):
    current_password: str = Field(min_length=1, max_length=MAX_LENGTH, repr=False)
    new_password: str = Field(min_length=MIN_LENGTH, max_length=MAX_LENGTH, repr=False)


class User(BaseModel):
    """`User` in the design contract, plus status (part 5)."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    email: str
    name: str
    phone: str | None = None
    role: RoleKey
    is_active: bool
    locked_until: datetime | None = None
    last_login_at: datetime | None = Field(
        default=None, description="Last completed sign-in (the board's 'Last sign-in')."
    )
    created_at: datetime
    status: UserStatus = Field(
        description="deactivated (is_active false), invited (no password set yet), locked "
        "(locked_until is in the future: locked from at least one network) or active."
    )
    invite_sent_at: datetime | None = Field(
        default=None, description="When the newest setup link was sent (invited accounts only)."
    )


class Me(User):
    model_config = ConfigDict(from_attributes=True)

    permissions: list[str]
    csrf_token: str


# --- The emailed sign-in code (D-063) ----------------------------------------------------------

Code = Annotated[str, StringConstraints(strip_whitespace=True, pattern=r"^[0-9]{6}$")]


class OutShape(BaseModel):
    """Response shapes added in part 5: every field listed as required in the spec, so the
    generated web client never guesses whether a key is present (like projects' OutModel)."""

    model_config = ConfigDict(json_schema_serialization_defaults_required=True)


class SignInCodeSent(OutShape):
    """202 from `login` (and `code/resend`): the password was right and a 6-digit code is on its
    way to the account's email (no session yet). The `__Host-empire_2fa` cookie (HttpOnly,
    10 minutes) carries the sign-in; POST /auth/code with the code finishes it."""

    status: Literal["code_sent"] = "code_sent"
    email: str = Field(description="Where the code was sent: the account's own address.")
    expires_in_seconds: int = Field(description="How long the code and this sign-in stay open.")
    resend_after_seconds: int = Field(description="Wait this long before asking for a new code.")


class SignInCode(StrictModel):
    """The 6-digit code from the sign-in email."""

    code: Code = Field(repr=False)


class UserInput(StrictModel):
    email: EmailStr
    name: Name
    phone: Phone | None = None
    role: RoleKey
    is_active: bool = True


class UserUpdate(StrictModel):
    """PATCH body: send only the fields to change."""

    email: EmailStr | None = None
    name: Name | None = None
    phone: Phone | None = None
    role: RoleKey | None = None
    is_active: bool | None = None


class PageMeta(BaseModel):
    page: int
    per_page: int
    total: int
    pages: int


class UserList(BaseModel):
    items: list[User]
    meta: PageMeta


class Role(BaseModel):
    key: RoleKey
    name: str
    permissions: list[str]
    summary: str = Field(description="What the role is for, in a sentence (the role table)")
    user_count: int = Field(description="Active accounts with this role")


class Permission(OutShape):
    """One row of the role table: a permission, what it allows, and which roles have it."""

    key: str
    group: str
    allows: str
    roles: list[RoleKey]


class UserRef(BaseModel):
    id: uuid.UUID
    name: str


class AuditActor(UserRef):
    """`UserRef` plus the role the person has now (null for a removed account)."""

    role: RoleKey | None


class AuditEntry(BaseModel):
    id: int
    actor: AuditActor | None = Field(description="Null: done by the system (no person)")
    action: str
    entity_type: str
    entity_id: str
    changes: dict[str, Any]
    ip: str | None = Field(
        description="Masked: the first two parts of an IPv4 address (49.36.xxx.xxx) or the /32 "
        "of an IPv6 address. The full address is never stored."
    )
    created_at: datetime


class AuditList(BaseModel):
    items: list[AuditEntry]
    meta: PageMeta
