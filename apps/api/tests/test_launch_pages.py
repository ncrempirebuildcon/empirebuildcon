"""`empire-api load-launch-pages` (D-065): the approved wording goes in as drafts, once, and never
over someone's work; after the owner publishes the pages, golive-check has nothing to say."""

from __future__ import annotations

from datetime import date

import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session
from typer.testing import CliRunner

from conftest import SignedIn
from content_support import block, publish_page, put_blocks, seed_site_pages
from empire_api import golive
from empire_api.cli import app as cli_app
from empire_api.content import page_rules
from empire_api.content.launch_pages import launch_blocks, load_launch_pages
from empire_api.content.models import Page
from empire_api.platform.models import AuditLog
from projects_support import ok

SLUGS = {"privacy", "terms", "disclaimer", "home", "about"}
APPROVED = date(2026, 12, 27)


def page(db: Session, slug: str) -> Page:
    return db.scalars(select(Page).where(Page.slug == slug)).one()


def test_fills_the_pages_as_drafts_once(db: Session) -> None:
    seed_site_pages()
    assert {(r.slug, r.outcome) for r in load_launch_pages(db, APPROVED)} == {
        (slug, "filled") for slug in SLUGS
    }
    db.commit()
    for slug in SLUGS:
        row = page(db, slug)
        assert row.publish_state == "draft" and row.published_at is None
        assert not page_rules.is_draft_text(row)
        assert golive._placeholders(str([b.data for b in row.blocks])) == []
    for slug in ("privacy", "terms", "disclaimer"):
        row = page(db, slug)
        assert row.legal_version == "1"
        first = row.blocks[0].data["body"]
        assert first.startswith("*Last updated:* 27 December 2026 · Version 1")
    assert len(db.scalars(select(AuditLog).where(AuditLog.action == "page.updated")).all()) == 5
    # A second run changes nothing.
    assert {r.outcome for r in load_launch_pages(db, APPROVED)} == {"kept"}


def test_leaves_a_page_someone_edited_alone(owner: SignedIn, db: Session) -> None:
    seed_site_pages()
    ok(put_blocks(owner, str(page(db, "about").id), [block("rich_text", {"body": "Our words."})]))
    db.expire_all()
    results = {r.slug: r.outcome for r in load_launch_pages(db, APPROVED)}
    assert results["about"] == "kept" and results["home"] == "filled"
    assert page(db, "about").blocks[0].data["body"] == "Our words."


def test_published_launch_pages_satisfy_golive_check(owner: SignedIn, db: Session) -> None:
    seed_site_pages()
    load_launch_pages(db, APPROVED)
    db.commit()
    for slug in SLUGS:
        ok(publish_page(owner, str(page(db, slug).id)))
    db.expire_all()
    checks = golive.check_pages_and_posts(db)
    assert [(c.status, c.name) for c in checks] == [("PASS", "pages")]


def test_the_wording_names_no_project() -> None:
    """COMPLIANCE (D-002, D-060): a project may be advertised only with its UP-RERA number."""
    everything = str(launch_blocks(APPROVED)).lower()
    assert "signature" not in everything and "bhk" not in everything and "₹" not in everything


def test_the_command(db: Session) -> None:
    runner = CliRunner()
    missing = runner.invoke(cli_app, ["load-launch-pages", "--approved-on", "2026-12-27"])
    assert missing.exit_code == 1 and "run `empire-api seed` first" in missing.output
    seed_site_pages()
    done = runner.invoke(cli_app, ["load-launch-pages", "--approved-on", "2026-12-27"])
    assert done.exit_code == 0 and done.output.count("still a draft") == 5
    assert runner.invoke(cli_app, ["load-launch-pages"]).exit_code != 0


@pytest.mark.parametrize("slug", sorted(SLUGS))
def test_every_block_has_a_stored_shape(slug: str) -> None:
    for type_, data in launch_blocks(APPROVED)[slug]:
        assert type_ in {"rich_text", "hero", "columns", "cta"} and data
