# Empire website and CMS: security plan

**Phase 1 deliverable** · 18 Oct 2026 · Status: for review
Applies from Phase 3. Each item lists where it is enforced and how it is tested. Related: [ARCHITECTURE.md](ARCHITECTURE.md), [DECISIONS.md](DECISIONS.md) D-009.

---

## 1. Authentication

| Control | Design | Test |
|---|---|---|
| Passwords | Argon2id (`argon2-cffi`, library defaults or stronger), minimum 12 characters, no maximum below 200, checked against a list of common passwords. No composition rules. | Unit tests on hashing, policy |
| Session | Signed JWT (HS256, `SESSION_SECRET` ≥ 32 random bytes) carrying `sub` (user id), `sid` (session id), `iat`, `exp`. The `session` table is checked on every request, so logout, password change and "sign out everywhere" take effect at once. | API tests: revoked session → 401 |
| Cookie | `__Host-empire_session`; `HttpOnly; Secure; SameSite=Lax; Path=/`; no `Domain`. Nothing in localStorage or sessionStorage. | Playwright checks cookie flags |
| Lifetime | 24 hours from the sign-in, with no idle limit (D-063); then a new sign-in with a new emailed code. Rotated (new `sid`) at login and on privilege change. | API tests |
| One device at a time | Production only (D-063): a completed sign-in revokes the account's other sessions (`revoked_reason = "replaced"`). The old browser's next request gets 401 with the problem type `/problems/signed-in-elsewhere`, and the CMS says on the sign-in page that the account signed in on another device. Staging and development keep several devices, so the team can test. | API tests |
| Lockout | Every sign-in attempt is counted per **account and network (IP)** before the password is checked; the 6th attempt in a 15-minute window gets 429 until the window ends. A stranger can't lock the owner out from another network, parallel requests can't get past 5 guesses, and unknown emails behave exactly like real ones (same 401, same 429). Super-admin unlock clears every network's counter. Same error message for unknown email and wrong password. (D-027) | API tests incl. parallel guesses |
| Rate limits | Login: 10 per 15 min per network; password-reset requests: 3 per hour and 5 per UTC day per email, and 10 per hour per network (the daily cap keeps one targeted address from using up the email quota). A "network" is the IPv4 address, or the /64 for IPv6 (IPv4-mapped addresses count as their IPv4), so rotating addresses inside one IPv6 allocation doesn't help. Counters in PostgreSQL (`rate_limit_bucket`), shared by every API instance. | API tests incl. two app instances and IPv6 /64 |
| Client IP and edge key | Only our web proxy may call the API: it adds `X-Empire-Edge-Key` (`EDGE_PROXY_KEY`, required in staging and production) and the visitor's IP as seen by the host in `X-Empire-Client-IP` (on Netlify from its per-request context, D-061), after removing any `X-Empire-*` header the visitor sent. The API refuses calls without the key (403), except health checks and the scheduler's internal calls, and never reads `X-Forwarded-For`. `/api/v1/internal/*` is not reachable through the website. (D-027) | API tests, Playwright |
| Password reset | Single-use random token (32 bytes), stored hashed, valid 30 minutes, claimed with one conditional update so two requests can't both use it; a reset or password change burns every other open link and revokes all sessions. | API tests |
| Super-admin bootstrap | First super-admin is created by a one-time CLI command (`empire-api create-superadmin --email admin@empirebuildcon.com`) that prints a one-time setup link, never a password. No default credentials exist. | Manual check at deploy |
| Emailed sign-in code | Every sign-in, for every role, needs a 6-digit code emailed to the account's own address (D-063, which replaced the authenticator-app two-factor of D-036). The code comes from `secrets`, only a keyed hash of it is stored (key derived from `DATA_ENCRYPTION_KEY`, bound to the sign-in), and it travels Fernet-encrypted in the outbox until the mail handler sends it; it never reaches logs or audit rows. Only the newest code works; a new one can be asked for after a minute, 3 times per sign-in. The mail handler skips a code whose sign-in finished, ended or got a newer code. WHY the email is a real second factor here: someone with only the password can't sign in; the account's mailbox must be protected too (Google 2-Step Verification on the inbox), because the code and the password-reset link both go there. | API and browser tests |
| Two-step sign-in | A correct password creates **no** session: the API answers 202 and sets `__Host-empire_2fa` (HttpOnly, Secure, SameSite=Strict, 10 minutes, single use, bound to the account and network). The code then creates the real session. Wrong codes count on the same per-account-and-network lockout as passwords, 5 wrong codes end the sign-in, a correct password with a code still pending doesn't reset the counter, and codes are also capped at 20 per account per hour across networks. | API and browser tests |
| Account proof | Changing the password counts a wrong current password on the sign-in lockout and audits it. Revoking sessions (reset, change, sign out everywhere, deactivate, role change) also closes open sign-in challenges, and a challenge opened before the last password change is refused. | API tests |
| Setup and reset pages | Links carry the token in the URL fragment (`/admin/setup#token=…`), which browsers never send to the server, so it can't reach request logs. Issuing a link burns older open links, and so do an email change and deactivate/reactivate. `/admin/setup` and `/admin/reset` read the token once, remove it from the address bar, send it only in the request body, set `Referrer-Policy: no-referrer` and load nothing from other sites. The API never returns a link; links travel only by email, encrypted in the outbox. | Browser tests |

## 2. Authorisation

- Every staff route declares its permission (`x-permission` in the OpenAPI spec). A test walks all routes and fails if one has no permission or public marker.
- Object-level checks: sales users without `leads.read_all` only see their own leads, in lists, detail, notes, activity, site visits, exports, reports and the dashboard. Requests for someone else's lead answer 404, so lead ids can't be probed (`leads/access.py`).
- The CMS hides controls a role cannot use, but the API is the only gate.
- A route's permission marker and its check come from one helper (`staff()`), so a route can't advertise a permission it doesn't enforce.
- There is always at least one active super-admin who can sign in; demoting or deactivating the last one is refused (rows locked against races).

## 3. CSRF and CORS

- Staff writes (`POST/PATCH/PUT/DELETE`) need the `X-CSRF-Token` header matching the token bound to the session (returned by `/auth/me`). SameSite=Lax is the second layer.
- Public lead endpoints accept no cookies' authority (they don't read the session), so CSRF does not apply; rate limits and the honeypot do.
- The website assistant (`POST /api/v1/ai/chat`, D-059) is the same: no session, no CSRF, 12 messages per 10 minutes per address (hashed; not per /24, because mobile carriers share networks). It has no tools and changes nothing but a daily counter. Phone numbers and emails are removed before the message reaches Cloudflare, and nothing typed is stored or logged.
- CORS is closed in production (same-origin through the proxy). Allowed origins come from settings only for local development.

## 4. HTTP security headers

Set by the web app (pages) and the API (JSON responses):

| Header | Value |
|---|---|
| `Strict-Transport-Security` | `max-age=31536000; includeSubDomains` (add `preload` one month after go-live if nothing breaks) |
| `Content-Security-Policy` | Nonce-based `script-src` for Next.js; `img-src 'self' https://res.cloudinary.com data: blob: https://tile.openstreetmap.org` (the map tiles, task 5.3); `media-src 'self' https://res.cloudinary.com blob:`; `connect-src 'self' https://api.cloudinary.com` (the CMS uploads videos and documents straight to Cloudinary) plus Sentry ingest host; `frame-ancestors 'none'`; `form-action 'self'`; `object-src 'none'`; `base-uri 'self'`; `report-uri /_internal/csp-report`. Ad and analytics hosts (Google's tag, Ads and Tag Manager; Meta's Pixel) and a `frame-src` for Google are added only for the platforms listed in `TRACKING_CSP`, and never on `/admin`. `TRACKING_CSP` is empty by default, so the launch CSP is unchanged (task 6.3, D-058; `lib/tracking/platforms.ts`). Enforced in production (`APP_ENV=production`) unless `CSP_ENFORCE=false` is set on purpose; report-only elsewhere until `CSP_ENFORCE=true`, so staging collects reports first (D-039, L2 review D-052). Dynamic pages receive nonce-based `script-src`. The static auth pages (`/admin/setup`, `/admin/reset`, `/admin/forgot`) receive `'unsafe-inline'` script-src so they can remain pre-rendered static pages, preventing query tokens from being serialized into the server HTML RSC payload. |
| `Content-Security-Policy` on `/projects/<slug>/3d/<view>` | The 3D pages' own policy (D-066): `sandbox allow-scripts`, `default-src 'none'`, one script by hash, `frame-ancestors 'self'`. Always enforced; `proxy.ts` leaves it alone |
| `X-Content-Type-Options` | `nosniff` |
| `Referrer-Policy` | `strict-origin-when-cross-origin` |
| `Permissions-Policy` | camera, microphone, geolocation, payment all `()` |
| `Cross-Origin-Opener-Policy` | `same-origin` |
| `Cache-Control` on `/admin/**` and API staff routes | `no-store` |

Tested by a Playwright check and a header assertion in API tests.

## 5. Input, output and injection

- Pydantic models with strict types and length limits on every request body; unknown fields rejected on staff routes.
- SQL only through SQLAlchemy with bound parameters; no string-built SQL.
- Formatted text is parsed by our own renderer into React elements; `dangerouslySetInnerHTML` is banned by lint rules (on DOM elements, components and `createElement`) in the web app and the UI package, except for JSON-LD, which is serialised with escaping.
- **No HTML in content.** Every content text field refuses HTML (a tag, `<!--`, `<!doctype`) with a plain-text message; `a < b` is fine. Page blocks are typed per block type, so no free-form data is stored.
- **Links in content** (block buttons, offer buttons and terms links): a site path starting with one `/`, or `https://` with a host. Refused: `javascript:`, `data:`, `vbscript:`, `http:`, `mailto:`, protocol-relative `//host`, spaces and `user@host` tricks. Videos are YouTube/Vimeo links from a host allowlist, stored as provider and id, so the page only ever embeds that provider's player.
- **Redirects:** `from_path` is a site path (not `/`, and never under `/admin`, `/api`, `/_next` or `/_internal`, in any letter case). `to_path` is a site path or `https://` on one of our own domains, stored as its path, so there are no open redirects. The stored path never starts with `//` and never holds a backslash (`https://empirebuildcon.com//evil.example` is refused), and a database CHECK backs that up. Loops are refused and chains collapse to one hop.
- **Site paths** (`seo.canonical_path`, CTA links, redirect targets) refuse every whitespace and control character: browsers drop tabs and newlines, which would turn `/<tab>/evil.example` into another host.
- **SSRF:** the maps resolver (`apps/api/src/empire_api/projects/maps.py`) follows short links only:
  - Hosts: an explicit list (google.com, www.google.com, maps.google.com, google.co.in, www.google.co.in, maps.google.co.in, goo.gl, maps.app.goo.gl). There are no wildcards.
  - Paths: the `www.` and `goo.gl` hosts must also be on a `/maps` path, which keeps Google's open redirect out.
  - Every hop must be `https://`, with at most 5 redirects. Only headers are read, never a body.
  - The whole lookup has a hard 5 s limit, DNS included.
  - Each user may make 30 lookups per 10 minutes (D-031). Webhook URLs must be `https://`, and are refused if they resolve to private, loopback or link-local addresses (checked at save and at each delivery).

## 6. Uploads

- **Photos:**
  - Magic-byte check: JPEG, PNG, WebP and AVIF only. SVG, HEIC, GIF and anything else get 415.
  - Size: at most 10 MB, counted while streaming, not just from Content-Length.
  - Pixels: at most 25 MP. The image is decoded with Pillow.
  - The filename is discarded; the public id is generated.
  - EXIF, GPS, XMP, IPTC and comments are stripped on the server before upload, so the stored original carries no location data (D-033, `media/scrub.py`).
    - A photo with no metadata passes through byte for byte.
    - Otherwise the orientation is applied and the file is re-encoded in the same format. The ICC colour profile is kept, because it describes colours, not people.
  - Animated images are refused.
  - Data appended after the image's real end is cut off.
- **Videos:** container metadata (phones can record GPS) isn't stripped yet. This is checked on staging in Phase 9 (D-033).
- **SVG uploads are refused** (script risk). The logo kit SVGs ship in the code, not through uploads.
- **Videos and documents:**
  - Allowed types: MP4, MOV and WebM; PDF, DOC, DOCX, PPT and PPTX.
  - The upload signature is scoped to one public id and folder, and signs `overwrite=false`.
  - The API's `upload_intent` limits it to 60 minutes (Cloudinary's own signature lifetime), the requesting user and one use.
  - Refused, expired and never-confirmed uploads are destroyed under every resource type, and again after the hour has passed, so nothing is left behind at the store.
  - The reply signature covers only `public_id` and `version`. That is why the API also re-reads the asset from the Admin API (type, bytes, format) before saving, and destroys it if anything is off.
- **Delivery:**
  - PDFs open in the browser.
  - Office files download.
  - Cloudinary strips metadata from transformed images, and every image URL we build carries a transformation.
- **Rate limit:** uploads and signatures share one budget of 120 per 10 minutes per user.
- **Fake store:** only `FakeStore` serves `/api/v1/dev-media/**`. Staging and production refuse to start with it.

## 7. Secrets

- Only in environment variables on each host. The repo has `.env.example` with names and placeholder values only.
- CI runs a secret scan (gitleaks) on every push and blocks the build on a hit.
- Webhook signing secrets are stored encrypted (Fernet, key `DATA_ENCRYPTION_KEY` from the environment) because they must be readable to sign; they are shown once at creation.
- Third-party API keys (Cloudinary, email, Meta, Google) never reach the browser, except Cloudinary's public cloud name and API key needed for signed direct upload (the secret stays on the server).
- If a secret is ever pasted in chat, committed or logged: rotate it at the provider, update the host env var, redeploy, and note it in the decisions log (without the value).

| Variable | Used by |
|---|---|
| `DATABASE_URL` | API, worker |
| `SESSION_SECRET`, `DATA_ENCRYPTION_KEY`, `INTERNAL_API_KEY`, `REVALIDATE_SECRET` | API, worker, web (revalidate only) |
| `CLOUDINARY_URL` | API |
| `EMAIL_API_KEY`, `EMAIL_FROM` (Resend, D-007; staging and production refuse to start without them or with the dev mailbox) | API, worker |
| `CLOUDFLARE_AI_TOKEN` (the AI assistant, D-059; optional, off when empty; only Workers AI Read + Edit; sent only to api.cloudflare.com in the Authorization header) | API, worker |
| `META_CAPI_ACCESS_TOKEN`, `GOOGLE_DM_CLIENT_SECRET`, `GOOGLE_DM_REFRESH_TOKEN` (server-side conversions, D-057; optional, off when empty; each is sent only to its own platform: graph.facebook.com in the request body, oauth2.googleapis.com) | API, worker |
| `SENTRY_DSN_API`, `NEXT_PUBLIC_SENTRY_DSN` | API, web |
| `API_ORIGIN` | Web (rewrite target) |

## 8. Personal data (leads)

India's Digital Personal Data Protection Act applies to lead data. The design supports it; the legal texts are Claude drafts approved by the owner (D-017).

- Collect only what the form needs: name, phone, optional email and message.
- Consent recorded per lead with the exact text version; marketing use (ad platforms) needs its own consent.
- IP addresses are stored only as a salted hash, for abuse checks. IPv6 addresses are keyed by their /64 network for rate limits and lockout. Rate-limit keys use a keyed hash of the phone.
- Visitor enquiries write no audit row: the lead's timeline covers them, and an audit row would copy the visitor's network into another table.
- Page URLs must be http(s) or site paths, and referrers http(s), so a `javascript:` link can't reach a staff browser.
- Access limited by role; CSV export only for admin and super-admin, and every export is audited.
- Erasure on request: `leads.erase` replaces personal fields with a stub and keeps the audit trail. That includes free text, notes and event payloads. Audit rows never receive personal free text in the first place, so they need no scrubbing. It covers the lead's duplicate group and, on request, every lead with the same phone (D-034).
- Retention: leads inactive for 3 years are anonymised by the daily clean-up job (setting `privacy.lead_retention_years`, 1–10; only the super-admin can change it in Settings). Reads and exports don't count as activity.
- Lead emails (new lead, assigned, site-visit request) carry the reference, project, source, name and a **masked** phone, plus a link to the CMS. Never the full phone, email or message: emails get forwarded and kept.
- The audit log shows IP addresses masked (the first two IPv4 parts, or the IPv6 /32).
- Logs and audit diffs mask phone numbers and never contain form bodies.
- Error reports (Sentry) never include local variables, request bodies or cookies, so a crash during sign-in can't send a password; password fields are hidden from `repr`.
- Since the L2 security review (D-052), the API's error reports and logs also drop:
  - query strings, since lead search text can be a name or phone;
  - every header except a short allow-list, which keeps the visitor's IP out;
  - exception messages, for structlog and the stdlib loggers (uvicorn, SQLAlchemy, httpx) alike: a database error can quote the row it failed on, so only the types and the stacks of the chain are kept;
  - query strings and log messages in breadcrumbs.

  SQL errors never list their bound values (`hide_parameters`). Production runs uvicorn with `--no-access-log` (RUNBOOK), because its access log would print query strings.

## 9. Dependencies and code

- Lockfiles committed (`pnpm-lock.yaml`, `uv.lock`). Renovate or Dependabot opens update PRs weekly; security updates immediately.
- CI: `pip-audit` and `pnpm audit --prod` fail on high/critical issues; `ruff`, `mypy`, ESLint and TypeScript strict mode.
- **Audit exceptions (22 Dec 2026), each with its reason, removed once the fix ships:**
  - `pip-audit` ignores CVE-2026-137940 (Pillow ≤ 13.0.0, ImageMath integer divide; no fixed release yet). The API never uses ImageMath.
  - `pnpm-workspace.yaml` overrides force patched Vite (8.3.8, GHSA-p4f5-76q4-ffq7) and minimatch (11.0.21, GHSA-cf2h-pxjq-68xw), which `@sentry/nextjs` and vitest pull in.
  - `filelock` was raised to 4.7.0 (CVE-2026-1443xx series; only pip-audit's own cache uses it).
- Branch protection on `main` once GitHub is set up: CI must pass before merge.

## 10. Backups and recovery

- Database: Neon's restore window (6 hours on the free plan), plus a **daily logical backup** (`pg_dump`, compressed, encrypted with a key only the owner holds) made by a GitHub Actions job and kept 30 days outside the database provider (D-007).
- Media: Cloudinary keeps originals; a monthly inventory export of public ids is kept with the database backup.
- A **real restore test** runs in Phase 8 and is recorded in handbook/RUNBOOK.md (written in Phase 9) with the date and how long it took.

## 11. Monitoring and incident response

- Sentry alerts on new error types; uptime alerts on site and `/api/health`.
- Audit log covers logins, failed logins, permission changes, exports, erasures, publishes.
- Runbook entries (handbook/RUNBOOK.md, Phase 9): suspected account compromise (revoke sessions, reset password, rotate `SESSION_SECRET` to sign everyone out), leaked secret (rotate), spam wave (switch on captcha flag), domain on hold (NIXI/registrar steps).

## 12. Security review before launch (task L2, 6 Nov 2026, D-052)

Every area of this plan was checked against the code by three independent reviewers (authentication and permissions; anonymous visitors and uploads; headers, personal data, logs, configuration and CI), plus `pnpm audit` and `pip-audit`. Fixed in L2:

| Finding | Fix |
|---|---|
| Lead data could reach logs and Sentry through exception messages, query strings and the visitor-IP header | See §8 |
| A missing `APP_ENV` on the host would run the API with development defaults (public dev secrets, dev mail with readable reset links) | Refuses to start when Cloud Run's markers are set and `APP_ENV` isn't staging or production |
| If the host stopped sending the client-IP header, every visitor would share one rate-limit key (one stranger could lock sign-in and enquiries for everyone) | On staging and production, `proxy.ts` refuses `/api/*` with 503 and logs an error when no client IP came |
| `/api/v1/internal%2F…` (percent-encoded) wasn't recognised as internal by `proxy.ts` | Matched on the decoded path; a broken escape is a 400 |
| Public request bodies of any size were parsed before validation and rate limits | 32 KB cap on writes to `/api/v1/public/*` (`middleware/body_limit.py`), checked while reading too |
| `/_internal/revalidate` and `/_internal/csp-report` read chunked bodies whole before checking size | Read with a running byte cap (`lib/body.ts`) |
| CSP stayed report-only in production unless someone remembered `CSP_ENFORCE` | Enforced by default in production |
| A stolen super-admin session could add a super-admin, or change a super-admin's email, without anyone knowing | Every other active super-admin, and the old address when the email changed, is emailed about new super-admins, promotions and super-admin email changes |
| GitHub Actions pinned to tags | Pinned to commits (Dependabot keeps them current) |

**Recorded, not changed (owner's decision needed or done at go-live):**
- **Shared server-render rate bucket:** a flood of unique search URLs (`/projects?q=…`) could use up the 3,000-a-minute bucket that all server renders share, and the site would then show error pages. Mitigation at go-live (L3/RUNBOOK): Cloudflare's free rate-limiting rule on page requests per IP, in front of Netlify. A code change (per-visitor counting of server renders) would split Next.js's cache.
- **Step-up for super-admin changes:** asking for the actor's password before creating a super-admin or changing a super-admin's email would also stop a stolen session; the email notice above detects it. Proposed for after launch.
- **Forgot-password timing:** an unknown email answers a few milliseconds faster than a real one. The per-email limit (3 an hour) makes this slow to use. Proposed for after launch.
- **Dependencies:** `pnpm audit` finds 2 moderate issues (`glob`, `minimatch`), both only inside Sentry's build plugin, which runs at build time. `pip-audit`: none.
- **Secrets:** a scan of the working tree and all history found no real secret (only test fixtures and `change-me` placeholders).

