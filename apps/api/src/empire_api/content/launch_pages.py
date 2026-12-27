"""The launch pages' wording (`empire-api load-launch-pages`, D-065): the legal pages exactly as
the company approved them, and the Home and About pages for a launch with company pages (D-060).

Collaborators: cli.py; content/seed.py (creates the empty pages); content/blocks.py (validates).
Implements: D-017 (Claude drafts legal text, the owner approves it), D-060, D-065.

How it works:
  1. The pages must exist (`empire-api seed`). Each one is filled only while nobody has worked on
     it: still a draft, never published, and holding just the seed's placeholder (legal pages) or
     no blocks (Home, About). Any other page is left alone and reported.
  2. Nothing is published here. The owner reads each page in the CMS and publishes it there, so
     the publish is a named person's action in the audit log.

COMPLIANCE (D-017): the legal wording below is the text the company approved in December 2026
(privacy policy, terms of use, disclaimer; version 1). Don't edit it here. A change needs a new
approval and is made in the CMS with a new version number.
COMPLIANCE: Home and About name no project and make no claim about size, awards or past work.
A project may be advertised only with its UP-RERA registration (D-002).
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date
from typing import Any, Final, Literal

from sqlalchemy import select
from sqlalchemy.orm import Session

from empire_api.content.blocks import ColumnsData, CtaData, HeroData, RichTextData
from empire_api.content.models import Page, PageBlock
from empire_api.content.vocab import LEGAL_DRAFT_MARK
from empire_api.platform import audit

LEGAL_VERSION: Final = "1"
Block = tuple[str, dict[str, Any]]
Outcome = Literal["filled", "kept", "missing"]

_ADDRESS: Final = (
    "C-340, Sector-03, Greater Noida West, Noida, Gautam Buddha Nagar, Uttar Pradesh 201301"
)


def _text(body: str, heading: str | None = None) -> Block:
    data = RichTextData(heading=heading, body=body.strip())
    return "rich_text", data.model_dump(mode="json")


def _updated(approved_on: date) -> str:
    return f"*Last updated:* {approved_on.day} {approved_on:%B %Y} · Version {LEGAL_VERSION}"


def _privacy(approved_on: date) -> list[Block]:
    return [
        _text(f"""
{_updated(approved_on)}

This website, empirebuildcon.com, is run by *Elite Model Home Infra Pvt Ltd* ("Empire Buildcon", "we"), a private limited company with its registered office at {_ADDRESS}. This policy explains what personal information we collect through the website, why, and what you can do about it.
"""),
        _text(
            """
- *What you type into a form:* your name, mobile number, email address (if you give it), the project you are interested in, a preferred day for a site visit, and any message.
- *Your consent choices:* whether you ticked the optional marketing box, and which version of the consent text you saw.
- *How you reached us:* the page you sent the form from and, if you came from an advert or a link, the campaign name in that link.
- *Technical information:* your device's IP address and browser type, used only to keep the site secure and stop spam. We don't use advertising or tracking cookies on this website at present. If we add them, we will ask you first.

We do not ask for sensitive information such as bank details, passwords or health information through this website, and you should not send it.
""",
            "What we collect",
        ),
        _text(
            """
- To answer your enquiry, call or message you about it, and arrange a site visit you asked for.
- If you ticked the optional marketing box: to tell you about our projects and offers by phone call, SMS or WhatsApp. You can withdraw this at any time (see below).
- To keep the website safe and working, and to meet our legal obligations.
""",
            "Why we use it",
        ),
        _text(
            """
Only our *sales team* sees enquiries. We do *not* sell your information, and we do *not* share enquiries with brokers or channel partners.

We use these service providers to run the website. They process information only on our instructions:

- *Google Cloud:* Runs the website's server and stores enquiries
- *Neon:* Database that stores enquiries and website content
- *Netlify:* Delivers the website pages
- *Cloudinary:* Stores photos, videos and brochures
- *Resend:* Sends system emails, such as enquiry alerts to our team
- *Google Workspace:* Our company email
- *Cloudflare:* Domain, security and protection against attacks
- *Sentry:* Error reports, with personal details removed

Some of these providers may store information on servers outside India. We may also share information when the law requires it, for example with a court or a government authority.
""",
            "Who sees it",
        ),
        _text(
            """
We keep enquiries for as long as we need them to deal with you. After three years, we remove your name and contact details from the record and keep only anonymous figures.
""",
            "How long we keep it",
        ),
        _text(
            """
The website uses an encrypted connection (HTTPS). Only staff who need enquiries can see them, and each of them signs in with their own account. No system is perfectly secure, but we take reasonable steps to protect your information.
""",
            "How we protect it",
        ),
        _text(
            """
You can ask us to:

- tell you what information we hold about you;
- correct it;
- delete it, unless the law requires us to keep it;
- stop marketing calls and messages (withdrawing consent doesn't affect anything we did before).

Write to our Grievance Officer at the address below. We reply within *30 days*.
""",
            "Your choices and rights",
        ),
        _text(
            f"""
*Name:* Binod, Grievance Officer
*Email:* info@empirebuildcon.com
*Address:* Elite Model Home Infra Pvt Ltd, {_ADDRESS}
""",
            "Grievance Officer",
        ),
        _text(
            """
If we change this policy, we will update the date at the top. If a change affects what you agreed to, we will ask again.
""",
            "Changes to this policy",
        ),
    ]


def _terms(approved_on: date) -> list[Block]:
    return [
        _text(f"""
{_updated(approved_on)}

empirebuildcon.com is run by Elite Model Home Infra Pvt Ltd ("Empire Buildcon", "we"). By using this website you agree to these terms.

*1. Information only.* The website gives general information about Empire Buildcon and its projects. It is not an offer, an invitation to buy, or a contract. Any booking or sale happens only through a written agreement signed by both sides, and that agreement is what counts.

*2. Pictures and plans.* Photos, 3D views, floor plans and site plans are artist's impressions unless they say otherwise. Furniture, fittings and landscaping shown in them are for illustration and are not part of the home unless the agreement says so.

*3. Prices and areas.* Prices are indicative and exclude GST, stamp duty, registration and other charges. Areas are super area unless stated otherwise. Prices, plans, specifications and availability can change without notice. Please confirm the current details with our sales team before you decide.

*4. Distances and times* to nearby places are approximate and can change with traffic and road work.

*5. Your enquiry.* When you send a form, please give your own correct details. We handle them as described in our Privacy policy.

*6. Using the website.* Don't misuse the website: no attempts to break into it, overload it, send spam through its forms, or copy its content for commercial use. The text, pictures and logo belong to Empire Buildcon and may not be reused without our written permission.

*7. Other websites.* Links to other websites, such as Google Maps or YouTube, are for convenience. We are not responsible for their content.

*8. Our responsibility.* We try to keep the website accurate and available, but we can't promise it will always be error-free or online. To the extent the law allows, we are not liable for any loss from relying on the website alone without confirming with us.

*9. Changes.* We may update these terms. The date at the top shows the latest version.

*10. Law and courts.* These terms are governed by the laws of India. Any dispute is subject to the courts at Gautam Buddha Nagar (Surajpur), Uttar Pradesh.

*Contact:* info@empirebuildcon.com · Elite Model Home Infra Pvt Ltd, {_ADDRESS}
"""),
    ]


def _disclaimer(approved_on: date) -> list[Block]:
    return [
        _text(f"""
{_updated(approved_on)}

The content on this website is for general information only. It is not an offer, an advertisement for sale, or a part of any agreement.

- Images, 3D views, floor plans, site plans and maps are artist's impressions and may differ from the final construction.
- Areas are super area unless stated otherwise. Prices are indicative and exclude GST, stamp duty, registration and other charges.
- Specifications, amenities, plans, prices and possession timelines may change. The terms of the signed agreement for sale apply.
- Distances and travel times are approximate. Facilities described as "proposed", such as a proposed metro station, are planned by others and may change or be delayed.
- Please visit the site and confirm all details with our sales team before making any decision. Empire Buildcon does not ask for payments into any personal bank account; pay only into the company's official account.
"""),
    ]


def _home() -> list[Block]:
    hero = HeroData.model_validate(
        {
            "eyebrow": "Empire Buildcon",
            "heading": "Delivering Happiness",
            "subheading": "A real-estate developer based in Greater Noida West. Each project "
            "appears on this website once it has its UP-RERA registration.",
            "cta": {"label": "Contact us", "href": "/contact"},
            "secondary_cta": {"label": "About us", "href": "/about"},
        }
    )
    promises = ColumnsData.model_validate(
        {
            "heading": "What you can expect from us",
            "columns": [
                {
                    "heading": "Registered projects only",
                    "body": "A project is shown here only with its UP-RERA registration number, "
                    "which you can check yourself on up-rera.in.",
                },
                {
                    "heading": "Clear prices",
                    "body": "Every price says what it leaves out, such as GST, stamp duty and "
                    "registration.",
                },
                {
                    "heading": "Your details stay with us",
                    "body": "Only our sales team sees your enquiry. We don't share it with brokers.",
                },
            ],
        }
    )
    cta = CtaData.model_validate(
        {
            "heading": "Have a question?",
            "text": "Call, message or write to us. We are open all 7 days, 10:30 to 20:30.",
            "label": "Talk to us",
            "href": "/contact",
        }
    )
    return [
        ("hero", hero.model_dump(mode="json")),
        ("columns", promises.model_dump(mode="json")),
        ("cta", cta.model_dump(mode="json")),
    ]


def _about() -> list[Block]:
    cta = CtaData.model_validate(
        {
            "heading": "Visit or call us",
            "text": f"{_ADDRESS}. Open all 7 days, 10:30 to 20:30.",
            "label": "Contact us",
            "href": "/contact",
        }
    )
    return [
        _text(
            """
Empire Buildcon is the brand of Elite Model Home Infra Private Limited, a private limited company with its registered office in Greater Noida West, Uttar Pradesh. We develop and sell our own projects.
""",
            "Who we are",
        ),
        _text(
            """
- *Registration first.* A project goes on this website only with its UP-RERA registration number and QR code.
- *Straight answers.* Prices say what they leave out, and pictures that are artist's impressions say so.
- *Your privacy.* Only our sales team sees your enquiry, and we don't share it with brokers.
""",
            "How we work",
        ),
        _text(
            """
Our only website is empirebuildcon.com. We never ask for a payment into a personal bank account; pay only into the company's official account.
""",
            "Official channels only",
        ),
        ("cta", cta.model_dump(mode="json")),
    ]


def launch_blocks(approved_on: date) -> dict[str, list[Block]]:
    """Every launch page's blocks by slug, validated like blocks saved in the CMS."""
    return {
        "privacy": _privacy(approved_on),
        "terms": _terms(approved_on),
        "disclaimer": _disclaimer(approved_on),
        "home": _home(),
        "about": _about(),
    }


@dataclass(frozen=True)
class PageOutcome:
    slug: str
    outcome: Outcome


def _untouched(page: Page) -> bool:
    if page.publish_state != "draft" or page.published_at is not None or page.publish_at:
        return False
    if page.kind != "legal":
        return not page.blocks
    return (
        len(page.blocks) == 1
        and page.blocks[0].type == "rich_text"
        and page.blocks[0].data.get("body") == LEGAL_DRAFT_MARK
    )


def load_launch_pages(db: Session, approved_on: date) -> list[PageOutcome]:
    """Fill the launch pages nobody has worked on yet (module header). Caller commits."""
    results: list[PageOutcome] = []
    for slug, blocks in launch_blocks(approved_on).items():
        page = db.scalar(select(Page).where(Page.slug == slug))
        if page is None:
            results.append(PageOutcome(slug, "missing"))
            continue
        if not _untouched(page):
            results.append(PageOutcome(slug, "kept"))
            continue
        page.blocks[:] = [
            PageBlock(type=type_, data=data, sort_order=order, is_visible=True)
            for order, (type_, data) in enumerate(blocks)
        ]
        if page.kind == "legal":
            page.legal_version = LEGAL_VERSION
        audit.record(
            db,
            action="page.updated",
            entity_type="page",
            entity_id=page.id,
            actor_id=None,
            changes={"launch_text": [None, f"approved {approved_on.isoformat()}"]},
        )
        results.append(PageOutcome(slug, "filled"))
    db.flush()
    return results
