"""Publish blockers: the one place that decides whether a project may go on the website.

Collaborators: service.publish_project (409 when the list isn't empty)
and present.project_admin. D-068 makes number and QR independently optional.
COMPLIANCE: keep configuration and production sample checks.
"""

from __future__ import annotations

import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Final

from sqlalchemy import select
from sqlalchemy.orm import Session

from empire_api.config import get_settings
from empire_api.media import queries as media_queries
from empire_api.projects.models import Configuration, Project

SAMPLE_ON_LIVE_SITE: Final = "Sample data can't be published on the live site"
NO_CONFIGURATION: Final = "Add at least one configuration"


@dataclass(frozen=True)
class Blocker:
    """`field` is where the CMS shows the message; `message` is the checklist line."""

    field: str
    message: str


def projects_with_rera_qr(db: Session, project_ids: Sequence[uuid.UUID]) -> set[uuid.UUID]:
    """Of these projects, the ones that show their RERA QR code: a *visible* `rera_qr` image link.

    COMPLIANCE: hidden doesn't count, because the website wouldn't show it (D-002).
    """
    return media_queries.rera_qr_projects(db, project_ids)


def publish_blockers(db: Session, project: Project) -> list[Blocker]:
    """Every reason the project can't be published now, in checklist order (empty = ready)."""
    return publish_blockers_for(db, [project])[project.id]


def publish_blockers_for(
    db: Session, projects: Sequence[Project]
) -> dict[uuid.UUID, list[Blocker]]:
    """`publish_blockers` for many projects at once: project id → its blockers.

    PERF: one configuration query for the whole list.
    INVARIANT: the one rule set. `publish_blockers` calls this, so a single project and the
    dashboard can't disagree.
    """
    ids = [project.id for project in projects]
    with_configurations: set[uuid.UUID] = (
        set(
            db.scalars(
                select(Configuration.project_id).where(Configuration.project_id.in_(ids)).distinct()
            )
        )
        if ids
        else set()
    )
    production = get_settings().app_env == "production"
    found: dict[uuid.UUID, list[Blocker]] = {}
    for project in projects:
        blockers: list[Blocker] = []
        if project.is_sample and production:
            blockers.append(Blocker("is_sample", SAMPLE_ON_LIVE_SITE))
        if project.id not in with_configurations:
            blockers.append(Blocker("configurations", NO_CONFIGURATION))
        found[project.id] = blockers
    return found
