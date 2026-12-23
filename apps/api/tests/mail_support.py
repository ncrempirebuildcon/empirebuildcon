"""Helpers for sign-in and email tests: the password step on its own, and reading the dev
mailbox (after draining the outbox)."""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient

from conftest import GOOD_PASSWORD
from empire_api.integrations.outbox_drain import drain
from empire_api.mail.dev import DevMessage, DevTransport


def login(client: TestClient, email: str, password: str = GOOD_PASSWORD) -> Any:
    """The password step only (202 and the code email, or an error)."""
    return client.post("/api/v1/auth/login", json={"email": email, "password": password})


def mailbox() -> DevTransport:
    return DevTransport(Path(os.environ["MAIL_DEV_DIR"]))


def mail_to(address: str, template: str | None = None) -> list[DevMessage]:
    """Every dev-mailbox message to `address` (optionally one template), after a drain."""
    drain()
    return [
        m
        for m in mailbox().messages()
        if m.to == address.lower() and (template is None or m.template == template)
    ]


def all_mail() -> list[dict[str, Any]]:
    """Every stored message with its HTML, oldest first, for "never in any email" scans."""
    drain()
    root = Path(os.environ["MAIL_DEV_DIR"])
    if not root.is_dir():
        return []
    messages = [json.loads(p.read_text()) for p in root.glob("*.json")]
    return sorted(messages, key=lambda m: str(m.get("sent_at", "")))


def last_mail_except_sign_in() -> dict[str, Any]:
    """The newest stored message that isn't a sign-in code (D-063: every sign-in sends one)."""
    return [m for m in all_mail() if m.get("template") != "sign_in_code"][-1]
