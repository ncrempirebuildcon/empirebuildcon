# RUNBOOK · staging, production and go-live

How to put the site on its hosts, keep it running and bring it back. Written in task L3, before any account was touched. Every step here is checked on **staging first**, then repeated for production.

- **Who does what:** the owner signs in to every provider and pastes secrets into the provider's own secret store. Claude never sees a secret (AGENTS.md); it gives the steps, checks the result through the site and reads the logs the owner shares.
- **Hosts** ([ARCHITECTURE.md §19](ARCHITECTURE.md), D-007): see the table below.

| Piece | Host | Free plan | In this repo |
|---|---|---|---|
| Website (Next.js) | Netlify | Free | `apps/web/netlify.toml` |
| API | Google Cloud Run service `empire-api` (region `us-east5`, Columbus, D-061) | Free tier; billing account required | `apps/api/Dockerfile` |
| Migrations, owner account | Cloud Run jobs `empire-migrate`, `empire-admin` (same image) | Free tier | `alembic upgrade head`, `empire-api create-superadmin` |
| Background work (every 15 min) | Cloud Scheduler job `empire-drain` → `POST /api/v1/internal/outbox/drain` | 3 jobs free | D-010 |
| Database | Neon (PostgreSQL 18), region AWS `us-east-2`, Ohio (D-061) | Free | — |
| Photos, videos, files | Cloudinary | Free | — |
| Email | Resend (domain verified) | Free | — |
| DNS, redirects | Cloudflare | Free | — |
| Errors | Sentry | Developer | — |
| Uptime | UptimeRobot | Free | — |
| Backups | GitHub Actions, daily, encrypted | — | `.github/workflows/backup.yml` |

Staging and production are separate: separate Netlify sites, Cloud Run services, Neon branches or projects, secrets, and Cloudinary folders.

**Region (D-061):** everything runs in US East, next to the website's server functions. Netlify's free plan runs those in US East (Ohio), and Neon has no India region. The Google Cloud project is `empirebuildcon` (no organisation); Cloud Scheduler uses `us-east4`, because `us-east5` has none.

## 1. Secrets and settings

Generate a fresh set for each environment, on the owner's own computer: `uv --directory apps/api run empire-api gen-secrets`. Never reuse the development values, never paste them into chat, and keep a copy in the owner's password manager.

### API (Cloud Run service, Secret Manager for the secrets)

| Name | Staging | Production | Secret? |
|---|---|---|---|
| `APP_ENV` | `staging` | `production` | no (the API refuses to start on Cloud Run without one of these, D-052) |
| `SITE_URL` | `https://staging.empirebuildcon.com` | `https://empirebuildcon.com` | no |
| `DATABASE_URL` | Neon staging, `postgresql+psycopg://…?sslmode=require` | Neon production | yes |
| `DB_POOL_SIZE` | `3` | `5` | no (keep the total under Neon's connection limit: each API instance opens up to 2 × `DB_POOL_SIZE` + 4 connections, the + 4 being the small pool for rate limits and the sent-email record, D-054) |
| `SESSION_SECRET`, `DATA_ENCRYPTION_KEY`, `INTERNAL_API_KEY`, `IP_HASH_SALT`, `REVALIDATE_SECRET`, `EDGE_PROXY_KEY` | from `gen-secrets` | from `gen-secrets` | yes (`DATA_ENCRYPTION_KEY` can't be changed later without losing encrypted data, so back it up) |
| `WEB_REVALIDATE_URL` | `https://staging…/_internal/revalidate` | `https://empirebuildcon.com/_internal/revalidate` | no |
| `CLOUDINARY_URL` | Cloudinary staging folder key | production key | yes |
| `EMAIL_API_KEY` | Resend key | Resend key | yes |
| `EMAIL_FROM` | `alerts@empirebuildcon.com` | same | no |
| `SENTRY_DSN_API` | Sentry API project | same | no |
| `CORS_ALLOWED_ORIGINS` | empty | empty | no (same-origin proxy) |
| `AI_PROVIDER`, `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_AI_TOKEN`, `AI_DAILY_NEURON_GUARD` | empty until §6d | empty until §6d | the token only (§6d, D-059) |

### Website (Netlify, Site configuration → Environment variables)

| Name | Value | Secret? |
|---|---|---|
| `APP_ENV` | `staging` / `production` | no |
| `SITE_URL` | as above | no |
| `API_ORIGIN` | the Cloud Run service URL (`https://empire-api-….a.run.app`) | no |
| `EDGE_PROXY_KEY`, `REVALIDATE_SECRET` | the **same** values as the API | yes |
| `CLIENT_IP_SOURCE_HEADER` | `x-nf-client-connection-ip`. With this value the website takes the IP from Netlify's per-request context, because at Netlify's edge that header is moved there (D-061). Set another header only if a proxy sits in front of Netlify (§4.4). | no |
| `CSP_ENFORCE` | staging: unset for the first week (report only), then `true`. Production: unset (enforced by default) | no |
| `ALLOW_INDEXING` | unset until go-live; `true` on production at go-live only | no |
| `NEXT_PUBLIC_SENTRY_DSN`, `SENTRY_DSN` | Sentry web project | no |
| `REDIRECT_CACHE_SECONDS` | unset (60) | no |

## 2. First set-up (staging, then production)

1. **Neon:**
   - The project `empirebuildcon` is in AWS `us-east-2` (Ohio), PostgreSQL 18. Production uses its `production` branch; staging has a `staging` branch.
   - When creating a branch in the Console, **untick "Automatically delete branch after"**; Neon ticks it by default.
   - Copy each connection string with pooling **off** (no `-pooler` in the host). It already ends in `sslmode=require`. The API needs the `postgresql+psycopg://` prefix; the secret command below adds it.
   - Reset a role's password if its connection string is ever shown anywhere. Resets apply to one branch only, and a new branch starts with its parent's password.
2. **Google Cloud** (after the billing approval, owner item o-36):
   - Create the project, link billing and set the ₹200 budget alert.
   - Enable Cloud Run, Cloud Build, Artifact Registry, Secret Manager and Cloud Scheduler.
   - Create the image repository: `gcloud artifacts repositories create empire --repository-format=docker --location=us-east5`. Add a cleanup policy that keeps the last 5 images (a `Keep` policy with `mostRecentVersions.keepCount: 5` plus a `Delete` policy with `tagState: any`, applied with `--no-dry-run`), because the free 0.5 GB fills with one image per release.
   - **Service accounts:**
     - Create a runtime account `empire-run` and give it `roles/secretmanager.secretAccessor` on these secrets only. Pass it as `--service-account empire-run@<project>.iam.gserviceaccount.com` to the service and to both jobs.
     - Create a build account `empire-build` with `roles/logging.logWriter` and `roles/storage.objectViewer` on the project and `roles/artifactregistry.writer` on the `empire` repository. Builds run as this account, not as the default Compute Engine account, which a project without an organisation makes an Editor of everything.
   - Create one Secret Manager secret per "yes" row in §1, named `staging-…` or `production-…`. Generate the random ones in Cloud Shell and pipe them straight into `gcloud secrets create <name> --data-file=-`, and paste connection strings and keys at a hidden prompt (`read -rs`), so no value is shown or kept in shell history.
     - **Cost:** Secret Manager's free tier is 6 active secret versions. Staging plus production need about 14, so expect well under ₹100 a month. That stays inside the ₹200 alert; tell management, because the approval sheet says ₹0.
3. **Build the image** (in Cloud Shell, from the commit's source, for example GitHub's ZIP of `main`), with a small Cloud Build config so the build runs as `empire-build` and logs only to Cloud Logging:
   ```yaml
   steps:
   - name: gcr.io/cloud-builders/docker
     args: ['build', '-t', 'us-east5-docker.pkg.dev/empirebuildcon/empire/empire-api:<git-sha>', '.']
   images: ['us-east5-docker.pkg.dev/empirebuildcon/empire/empire-api:<git-sha>']
   serviceAccount: 'projects/empirebuildcon/serviceAccounts/empire-build@empirebuildcon.iam.gserviceaccount.com'
   options:
     logging: CLOUD_LOGGING_ONLY
   ```
   `gcloud builds submit <source>/apps/api --config=<that file>`
4. **Migrations job:**
   - **The jobs need the full production settings and secrets, the same as the service.** A Cloud Run job sets `CLOUD_RUN_JOB`, so the code refuses to start without `APP_ENV` and every required setting (D-052): `EDGE_PROXY_KEY`, `CLOUDINARY_URL`, `EMAIL_API_KEY`, `EMAIL_FROM`, `WEB_REVALIDATE_URL` and all the secrets.
   - `gcloud run jobs create empire-migrate --image … --command alembic --args upgrade,head --region us-east5 --service-account empire-run@… --set-env-vars … --set-secrets …`, then `gcloud run jobs execute empire-migrate --region us-east5 --wait`.
5. **The API service:**
   - `gcloud run deploy empire-api --image … --region us-east5 --service-account empire-run@… --allow-unauthenticated --min-instances 0 --max-instances 3 --memory 512Mi --set-env-vars … --set-secrets …`.
   - Check `GET <service-url>/api/health/live` gives `{"status":"ok"}`, and `/api/health` gives 200 (database reachable).
   - Without the edge key, every other `/api/*` call must give 403. That is the edge guard (D-027).
6. **Background job** (Cloud Scheduler):
   - Schedule `empire-drain` every 15 minutes (`*/15 * * * *`, time zone Asia/Kolkata), location `us-east4`. Create it with `--format=none`, so the header isn't printed.
   - Method POST to `<service-url>/api/v1/internal/outbox/drain`, with the header `X-Internal-Key: <INTERNAL_API_KEY>`.
   - Retries: 0. The next run retries anything left.
   - **Pause the staging sweep once production's runs:** `gcloud scheduler jobs pause empire-drain-staging --location=us-east4`. Each sweep wakes the database for at least 5 minutes, so one sweep every 15 minutes uses about 60 CU-hours a month. Both branches share the project's 100 free CU-hours, and when they run out both databases stop until the next month. Resume it while testing on staging.
   - The header is stored in plain text in the Scheduler job, and anyone with access to the project can read it. That's fine while only the owner has access. If access widens, rotate `INTERNAL_API_KEY` in the secret and the job together.
7. **Netlify:**
   - Create a site from the GitHub repo, with base directory empty and package directory `apps/web`.
   - Add the §1 variables with **All scopes**, then deploy. `API_ORIGIN` and `NEXT_PUBLIC_SENTRY_DSN` are read when the site is built, so after changing either, redeploy.
   - Staging domain: `staging.empirebuildcon.com`, a CNAME in Cloudflare set to DNS only. Leave it unannounced; `robots.txt` disallows everything outside production.
   - **Project visibility must be Public** (Project configuration → General → Visitor access), on staging too. A Private or password-protected site answers 401, and then the API's revalidate calls can't reach it either. Check the team default under Team settings → Access & security → Visitor access as well.
8. **The owner's account:**
   - Create the job with the same settings as `empire-migrate`, then run it once: `gcloud run jobs create empire-admin --image … --command empire-api --args create-superadmin,--email,<owner@…>,--name,<name> --region us-east5 --service-account empire-run@… --set-env-vars … --set-secrets …`, then `gcloud run jobs execute empire-admin --region us-east5 --wait`.
   - It prints a setup link in the job's log, valid 24 hours and single-use. Use it at once and choose a password. Once used, the link is dead, even though the log keeps it for 30 days.
   - Every sign-in then needs a 6-digit code emailed to that address (D-063), so the email settings must work first. Turn on 2-Step Verification for that mailbox: it is the second factor.
9. **Settings in the CMS:**
   - Settings → Company: legal name, **CIN** (from the certificate of incorporation, D-062), GSTIN, registered office address.
   - Settings → Lead routing → **Shared sales inbox** = `sales@empirebuildcon.com`. With it set, every new lead and site-visit request is emailed there (D-050).
   - Contact numbers, office address, social links.
   - Publish the approved consent texts (L6).
10. **Pages** (D-065), with two one-off jobs that use the same settings as `empire-admin`:
   - `empire-api seed` creates the system and legal pages as drafts, with the default settings and flags. It adds no sample data.
   - `empire-api load-launch-pages --approved-on <YYYY-MM-DD>` fills Home, About, Privacy policy, Terms of use and Disclaimer with the launch wording, still as drafts. It leaves alone any page someone has already edited or published.
   - Then read each page in CMS → Pages and publish it there. Until Home is published the site says "Our new website is on its way".

## 3. Staging checks (before production)

Two read-only reports do most of the checking for you (task L8). Run both on staging while the content goes in, and again on production before DNS points at it. Each prints PASS, WARN or FAIL per line and exits 1 while anything fails.
- **The database:** `empire-api golive-check` (a Cloud Run job like `empire-admin`, or locally against the database). It checks:
  - live projects and their publication blockers (review registration disclosures separately under D-068),
  - Home, About, the three legal pages and the consent texts published, and none still a draft text;
  - contact details;
  - no sample data shown;
  - no "[placeholder]" text on a live page;
  - an active super-admin, and the sign-in rules for this environment (emailed code, 24-hour sessions, one device at a time in production, D-063);
  - the lead-alert inbox;
  - the chat flag;
  - no stuck or failed background events.

  Add `--json` for a file.
- **The deployed site:** `pnpm --filter @empire/qa golive -- https://staging.empirebuildcon.com --api-origin <Cloud Run URL>` from any computer. It checks:
  - security headers;
  - robots.txt and the sitemap;
  - a project page's UP-RERA and up-rera.in;
  - the API through the site;
  - the https redirect;
  - that the API refuses calls without the edge key.

  For production, add `--production` (crawling allowed, HSTS) and one `--alias` per redirecting address (`.in`, `.co.in`, `www`).


- [ ] **Client IP** (repeat after any change to Cloudflare's proxy, §4.4): sign in with a wrong password from two different networks (mobile data and Wi-Fi). Each network has its own limit; one network's lock-out must not block the other. The API doesn't write client IPs to its request log, so this lock-out test is the check. If `/api/*` answers 503 "Please try again in a minute", the website found no client IP (D-052, D-061): look for `[edge] no client IP` in the Netlify edge function log and check `CLIENT_IP_SOURCE_HEADER`.
- [ ] **CSP:** report-only on staging first. Open every page and the CMS, then read the browser console, or search the Netlify function log for `CSP Violation` the same day (the Free plan keeps about 24 hours). One report per page is expected: Netlify's own "Powered by Netlify" badge. Then set `CSP_ENFORCE=true` and test every page.
- [ ] **Media:** a real upload, confirm, delete and video poster on Cloudinary. Check whether a phone video's GPS metadata survives delivery. Also upload a photo of about **9.5 MB** and a detailed **floor plan** through the CMS. Photos pass through the website's `/api` proxy, and Netlify functions have a request limit of 6 MB after base64 encoding (about 4.5 MB of file). The browser shrinks every image first and never sends more than 4 MB (`SEND_MAX_BYTES`, `apps/web/src/lib/media/resize.ts`), so the API log's `requestSize` stays small even for a 9.5 MB photo.
- [ ] **Maps:** a real `maps.app.goo.gl` link resolves.
- [ ] **Email:** a test enquiry reaches `sales@`. A password reset email arrives. DKIM and DMARC pass (Gmail → "Show original").
- [ ] **Background work:** a scheduled offer starts within 15 minutes; the Scheduler job shows success.
- [ ] **Backup** (§6): one manual run and a restore into a scratch Neon branch.
- [ ] **Lighthouse and e2e:** the CI checks are green on the commit that's deployed.

## 4. Go-live checklist (owner approves each line)

1. Real content entered and checked against the content review (L5, L7). No sample data is published; production refuses it anyway.
2. Legal texts approved and published (L6).
3. §3 all ticked on staging; production set up the same way (§2).
4. **Cloudflare in front of the site** (D-052): the free rate-limiting rule for page requests per IP, for example 120 requests a minute to `/projects*`, `/properties*` and `/blog*`.
   - Decide this on staging. The rule needs the site proxied through Cloudflare (orange cloud) with SSL "Full (strict)". Netlify prefers DNS-only, so test both on staging and record the choice in DECISIONS.
   - **Proxying changes the client IP.** Behind Cloudflare, Netlify's `x-nf-client-connection-ip` is Cloudflare's address, so every visitor would share one rate limit. Switching to `cf-connecting-ip` is safe only if the site can't be reached without going through Cloudflare. Anyone can call `*.netlify.app` directly and set that header themselves. So proxy only with a way to block direct `*.netlify.app` traffic, and re-test the client-IP check in §3.
   - **At launch: DNS only** (D-065), so no Cloudflare rate-limiting rule. The API's own limits still apply per visitor.
5. DNS, both records DNS only: `empirebuildcon.com` is a CNAME to `apex-loadbalancer.netlify.com` (Cloudflare flattens it), and `www` a CNAME to the site's `*.netlify.app` name. Netlify then redirects `www` to the apex. The 308 redirects for `.in` and `.co.in` stay (set up on 22 Oct). Never touch the MX, SPF, DKIM, DMARC and Resend records.
   - Until this step `WEB_REVALIDATE_URL` points at the `*.netlify.app` address; right after it, change it to `https://empirebuildcon.com/_internal/revalidate`.
6. `ALLOW_INDEXING=true` on the production Netlify site, then redeploy. Check that `https://empirebuildcon.com/robots.txt` allows crawling and lists the sitemap, and that the home page's source has no `noindex`.
7. Google Search Console: verify the domain (DNS TXT) and submit `https://empirebuildcon.com/sitemap.xml`.
8. UptimeRobot: `/` and `/api/health/live` every 5 minutes, alerting the owner.
9. Both §3 reports on production: `empire-api golive-check` shows no FAIL, and `pnpm --filter @empire/qa golive -- https://empirebuildcon.com --production --alias https://empirebuildcon.in --alias https://empirebuildcon.co.in --alias https://www.empirebuildcon.com --api-origin <Cloud Run URL>` shows no FAIL.
10. Smoke test on production:
   - home and a project page with RERA, QR and up-rera.in;
   - an enquiry reaches `sales@`;
   - CMS sign-in with the emailed code; signing in on a second device signs the first one out with the "another device" message;
   - `robots.txt` and the sitemap.

## 5. Deploying a change

1. The pull request is merged with green CI, including the `image` job, which builds this same image.
2. Build the image tagged with the merge commit (§2.3). If the release has new migrations, run `empire-migrate` with that image first. The running API is still the old version for a minute, so a migration that removes or renames something the old code uses needs a two-step release; the pull request says so.
3. `gcloud run deploy empire-api --image …:<sha>` (keeps the settings). Netlify deploys the website by itself from `main`.
   - **After go-live, lock the production site** (Netlify → Deploys → "Lock to stop auto publishing") and press "Publish deploy" when a release is wanted. A merge then goes to staging first. It also saves credits: a published production deploy costs 15 of the 300 free credits, for each site, and when they run out every site on the account pauses.
4. **Roll back:**
   - Cloud Run → Revisions → route 100% to the previous revision. Netlify → Deploys → "Publish deploy" on the previous one.
   - Migrations are reversible (CI checks `downgrade base`), but don't downgrade production without a backup taken first.

## 6. Backups and restore

- **Storage:** dumps count against GitHub's 500 MB of artifact storage on the free plan. After the first run, note the dump size here. If 30 days of dumps would pass about 400 MB, shorten `retention-days` or move the dumps to a Cloud Storage bucket.
- **The read-only role for backups** (as `neondb_owner` on the production branch). Neon's owner role can't grant `pg_read_all_data` (it has no ADMIN option on it), so grant the tables themselves (D-065; tested with `pg_dump`, 27 Dec 2026):

  ```sql
  CREATE ROLE backup WITH LOGIN PASSWORD '<long random>';
  GRANT USAGE ON SCHEMA public TO backup;
  GRANT SELECT ON ALL TABLES IN SCHEMA public TO backup;
  GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO backup;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO backup;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON SEQUENCES TO backup;
  ```

  The last two lines cover tables that later migrations add. Then run the backup workflow once by hand.
- **Daily:** `.github/workflows/backup.yml` dumps production (PostgreSQL 18 `pg_dump`, custom format), encrypts it with GPG (AES-256) and keeps it 30 days as a workflow artifact. It stays off until the owner adds the repository secrets `BACKUP_DATABASE_URL` (a **read-only** Neon role) and `BACKUP_PASSPHRASE`.
- **Every backup is tested:** the same job then restores the file into an empty PostgreSQL 18 container and checks that pages, settings and staff accounts are there. The counts are in the run's summary. A red run means the last good backup is the previous one: look into it the same day.
- **Real size** (production, 28 Dec 2026): 36 KB encrypted, so 30 days take about 1 MB of the 500 MB.
- **Neon** also keeps its own short restore window (point-in-time) on the free plan.
- **Restore** (into a scratch database first, never straight over production):
  1. Download the artifact, then: `gpg --batch --pinentry-mode loopback --passphrase-fd 3 --decrypt empire-<date>.dump.gpg > empire.dump 3<<<"$BACKUP_PASSPHRASE"`
  2. Create an empty Neon branch, then: `pg_restore --no-owner --no-privileges -d "<branch connection string>" empire.dump`
  3. Point a staging API at it and check the CMS: projects, leads and settings are there.
- **Keep `DATA_ENCRYPTION_KEY` with the backups' passphrase.** The sent-mail log's keyed hashes depend on it. A database restored without that key works (open sign-ins and queued emails are lost; staff simply sign in again). Lead data itself is not encrypted with it.
- **Restore drill, 6 Nov 2026 (L7a, local PostgreSQL 16, test data: 40 tables, 68 projects, 45 leads):**
  - the backup job's exact steps, run as a role with only `pg_read_all_data`: dump and encrypt took 3 s (190 KB);
  - decrypt and `pg_restore` into an empty database took 1 s, with no errors;
  - the row count of every table matched the source;
  - an API started on the restored copy answered `/api/health` ok, and its public project list was byte-for-byte the same as the source's.
  - With production's PostgreSQL 18 it now runs in every backup (above). The restore steps above are for a real one.

## 6a. Load test (L7a, 6 Nov 2026)

Measured in the cloud workspace (2 CPUs, shared with the load generator), with one API process run like production (`--no-access-log --no-proxy-headers`) and `next start`, on local PostgreSQL 16 with 43 published projects. Production runs on different hardware, so read these as a floor and a shape, not a promise.

| What | At once | Requests in 20 s | Per second | p50 / p95 | Errors |
|---|---|---|---|---|---|
| Enquiry form (`POST /public/leads`), a different visitor each time | 10 | 953 | 47 | 191 / 374 ms | none |
| The same | 40 | 1,210 | 58 | 621 / 1,128 ms | none |
| One visitor, 8 enquiries | 1 | 8 | – | – | 5 accepted, then 429 (the limit, 5 per 10 minutes) |
| API project list (`/public/projects`) | 50 | 1,714 | 84 | 573 / 956 ms | none |
| Website project page (`/projects/<slug>`) | 50 | 1,416 | 70 | 683 / 991 ms | none |
| Website projects list (`/projects`) | 20 | 1,222 | 61 | 309 / 431 ms | none |

**Found and fixed: enquiries under load (D-054).** Before the fix, 10 enquiries at once made 9 of 42 fail after 30 s with a 500. Each request held its database connection and waited for a second one for the rate-limit counter, from the same pool. A launch-day ad could have done the same.

**After go-live,** repeat the enquiry row against staging with the real Cloud Run and Neon settings before any big campaign.

## 6b. Switching on server-side conversions (after launch, D-057)

Off until every step below is done. Each one is the owner's call.

1. **The consent text.** The legal reviewer approves a new version of the optional marketing consent text that says hashed contact details may be shared with Google and Meta to measure ads. Publish it in CMS → Consent texts, and note its version number.
2. **Meta.**
   - Put the pixel id in CMS → Settings → Tracking.
   - Make a Conversions API token in Events Manager, and set it as `META_CAPI_ACCESS_TOKEN` in Secret Manager.
   - First set `META_TEST_EVENT_CODE` from Events Manager → Test Events. Send one enquiry and check it appears, then clear the code.
   - Check `META_GRAPH_VERSION` against Meta's current version.
3. **Google Ads.**
   - Create a conversion action (type: import, from clicks), and set its id as `GOOGLE_ADS_CONVERSION_ACTION_ID`, with `GOOGLE_ADS_CUSTOMER_ID` (and `GOOGLE_ADS_LOGIN_CUSTOMER_ID` for a manager account).
   - Create a Google Cloud OAuth client with the Data Manager API enabled and the `datamanager` scope. The owner signs in once to give a refresh token, never Claude.
   - Set `GOOGLE_DM_CLIENT_ID`, `GOOGLE_DM_CLIENT_SECRET` and `GOOGLE_DM_REFRESH_TOKEN`.
   - Run first with `GOOGLE_DM_VALIDATE_ONLY=true` and check the logs show `conversion_sent`, then set it to `false`.
4. **Turn it on.** Set `CONVERSIONS_CONSENT_MIN_VERSION` to the version from step 1, and update the privacy policy's "Who sees it" table.
5. **Watch.**
   - Logs: `conversion_sent`, `conversion_skipped` and `conversion_not_sendable`.
   - Dead `conversion.send` events in the outbox. Each one names a code only, such as `meta_190` for an expired token.

**To switch off:** empty `CONVERSIONS_CONSENT_MIN_VERSION`. Queued sends are then skipped.

## 6c. Switching on analytics and ad tags (after launch, D-058)

Off until both steps are done. Each step is the owner's call.

1. **Wording.** The legal reviewer approves the banner wording (`CONSENT_COPY` in `ConsentBanner.tsx`, now marked `[DRAFT]`) and the privacy policy's cookie section. Claude removes the `[DRAFT]` marks in a pull request.
2. **Netlify.** Set `TRACKING_CSP` to the platforms in use (`google`, `meta`, or `google,meta`) and redeploy. This opens their hosts in the CSP and nothing else.
3. **CMS → Settings → Tracking.** Enter the IDs: GA4 `G-…`, Google Ads `AW-…`, Tag Manager `GTM-…`, Meta Pixel. The banner appears within a minute.
4. **Check.** In a private window, the banner shows and nothing is requested from Google or Meta. After "Accept all", the tags load and the browser console shows no CSP errors. Check the platforms' own debug views (GA4 DebugView, Meta Pixel Helper).
5. **Tag Manager:** it loads only for visitors who allow both analytics and marketing. Every tag in the container should still check consent (Consent Mode), and only hosts in the CSP are reachable. A tag for another platform needs its hosts added in `lib/tracking/platforms.ts` first.

**To switch off:** empty the IDs in the CMS. The banner and the tags go within a minute.

## 6d. The AI assistant (after launch, D-059, task 7.4)

Off until all steps are done. The full plan is in `handbook/tasks/phase-7/PLAN.md`.

1. **Plan.** In Cloudflare, Workers & Pages → Plans shows **Free**. On the Free plan the 10,000 daily neurons are a hard cap, so the assistant can never create a bill.
2. **Token.** The owner creates an API token with only "Workers AI: Read" and "Workers AI: Edit" for the account, and puts it in Secret Manager as `CLOUDFLARE_AI_TOKEN`, with `CLOUDFLARE_ACCOUNT_ID` (not secret). Never paste it in chat.
3. **Switch the provider on.** Set `AI_PROVIDER=cloudflare` on the API and the worker, and redeploy. From now on, content changes are indexed.
4. **Build the index once:** `empire-api ai reindex` (a Cloud Run job, or locally against the database). It prints how many items and chunks it wrote and the estimated neurons (about 160 for a full site). `empire-api ai status` shows the chunks and today's neurons.
5. **Live dry run** (task 7.4): `empire-api ai smoke` asks 20 questions in English, Hindi and Hinglish, including ones it must refuse (price, discount, RERA number, loan, a prompt injection), and prints each reply, its latency and a summary. It costs about 650 neurons. Every reply must be correct or a fallback, the summary must say "0 with an amount or registration number", and the slowest reply must be under 7 s.
6. The legal reviewer approves the chat note and the privacy-policy line. Then turn on `chat_widget` in CMS → Settings → Feature flags.

**To switch off:** turn off `chat_widget` (the widget and `/api/v1/ai/chat` go within a minute). To stop indexing too, empty `AI_PROVIDER`.

**pgvector added later.** Migration 0008 creates `knowledge_chunk` only where pgvector exists when it runs. Neon, CI and the Docker image have it from the start. A database that gets pgvector afterwards needs a new migration; `empire-api ai status` says when the table is missing.

**"AI busy" events in the outbox** (`last_error` `RuntimeError: ai_busy_…`) are normal when the day's guard or Cloudflare's allocation is reached: they retry on the usual schedule and succeed the next day.

## 7. When something breaks

| Symptom | First look |
|---|---|
| Site shows errors on every page | Cloud Run logs (API down or database unreachable), Neon status; `/api/health` |
| `/api/*` answers 503 "Please try again in a minute" | The client-IP header (§3); Netlify function log line `[edge] no client IP` |
| CMS answers 403 everywhere | `EDGE_PROXY_KEY` differs between Netlify and Cloud Run |
| Leads aren't emailed | CMS Settings → Lead routing inbox; Resend dashboard; Scheduler job runs |
| Pages don't update after a CMS change | `WEB_REVALIDATE_URL` and `REVALIDATE_SECRET` on both sides; it updates within the cache time anyway |
| The API won't start: "APP_ENV must be staging or production" | `APP_ENV` missing on the Cloud Run service (D-052) |
