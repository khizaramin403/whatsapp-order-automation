# PHASE 7: Deploy, demo and launch (steps 7.0 to 7.7)

Plan references: Section 14 (hosting), Section 12 (WhatsApp number and cost), Section 15 (security checklist, deployment items), Section 13 Phase 7, Section 18 (open questions), docs/OPERATIONS.md, docs/SECURITY_CHECKLIST.md, DECISIONS.md.

Goal of the phase (plan): the system runs online on a real address with HTTPS, a demo hotel is ready to show, and the first real hotel can be onboarded.

How to use:
- Start a NEW conversation for Phase 7. Paste one step at a time (only the text inside the ``` box). After each step do the CHECK, then send the progress line (end of this file) and push to GitHub.
- Steps 7.0 and 7.6 are done by you by hand (accounts, Meta, DNS). The agent does the code and documents.
- Never paste secrets (server password, SSH key, tokens, database password, app secret) in the agent chat. Production secrets live only on the server in `.env.production`, never in git.
- The 8 steps: 7.0 accounts and choices, 7.1 production containers, 7.2 deploy guide and scripts, 7.3 privacy and terms pages, 7.4 demo hotel, 7.5 smoke test, 7.6 go live (manual), 7.7 client kit and final review.

---

## Step 7.0: Accounts and choices (manual, no agent)

Free plans and limits change often. Check each provider's current page before you decide.

1. **Server.** The plan deploys with Docker Compose on ONE small Linux server (a VPS). Options to compare: Oracle Cloud "Always Free" VM (free but sign-up can be strict and capacity varies), or a cheap paid VPS (a few dollars per month) if free is not available. Choose ONE. A free-tier web host that sleeps when idle is NOT good for a WhatsApp bot (it must always be awake to answer). Write down: provider, server IP, OS (Ubuntu LTS recommended).
2. **Domain.** You need a real address with HTTPS. Buy a cheap domain or use a free subdomain service. You need to be able to create DNS records (A record to the server IP). Plan two names: one for the dashboard and API (for example `app.yourbrand.com`) and later one for email sending.
3. **Meta (WhatsApp) business verification.** In Meta Business Settings start business verification (needs business documents, can take days). This is needed for a production WhatsApp number and higher limits. Start it NOW because it is slow.
4. **Production WhatsApp number.** A SIM that is NOT registered on normal WhatsApp (or a number you can fully move to the API). The test number from Phase 4 stays for development. Real hotels later connect their own number (or use Coexistence with their WhatsApp Business app, see Section 12).
5. **Email sending domain.** Decide the "from" address on your domain. After deploy you add SPF and DKIM DNS records from your email provider (Brevo or other) so emails do not go to spam.
6. **Sentry** (from Step 6.0) and an **uptime monitor** (UptimeRobot or Better Stack, free plan).
7. **Off-site backup storage** (a free cloud storage account where encrypted backups are copied).

Write down your choices and send them to me before Step 7.2 if you want help deciding.

---

## Step 7.1: Production containers  [Section 14]

```
Read AGENTS.md, DESIGN.md, PERFORMANCE.md and DECISIONS.md first. Then read Section 14 and Section 15 of docs/PROJECT_PLAN_v1.1.txt, and docs/OPERATIONS.md, docs/SECURITY_CHECKLIST.md and docs/RLS_DESIGN.md. Read the current docker-compose.yml and both apps' build scripts.

STEP 7.1 ONLY: production containers. Do not change features and do not change the visual design.

Do exactly this:
1. Dockerfiles (multi-stage, small final images, non-root user, pinned base image versions, a .dockerignore) for: apps/api (the HTTP server), the worker (same codebase, different command), and apps/web (Next.js production output, standalone mode). Use pnpm with a frozen lockfile in the build.
2. A docker-compose.prod.yml with services: api, worker, web, postgres, redis and a reverse proxy (Caddy, because it gets HTTPS certificates automatically for free). Requirements: only the proxy publishes ports 80 and 443; postgres and redis are NOT reachable from outside; named volumes for postgres data, redis data, payment proof files and Caddy data; health checks and restart: unless-stopped for every service; resource limits suitable for a small server; log rotation settings.
3. The Caddyfile: one domain from an environment variable, HTTPS with HSTS, routes /api/* (including the SSE stream /api/v1/events with buffering and compression disabled and long timeouts) and the WhatsApp webhook to the API, everything else to the web app, secure headers, and request size limits that fit payment screenshots.
4. Database roles: the production setup must create the separate app role and migration role from Step 6.5 (an init script), and the API container must run with the NON-owner app role. Migrations run as a separate one-off command with the migration role (prisma migrate deploy), never automatically on every API start.
5. A .env.production.example listing EVERY variable the production setup needs (domain, database URLs for both roles, Redis URL, JWT secrets, encryption key, WhatsApp app secret and verify token, SMTP, VAPID keys, Sentry DSNs, retention values, CORS origin, cookie settings) with comments and with generated-secret instructions (for example a command that prints a random 64-character value). The real .env.production must be git-ignored.
6. A script scripts/prod-check-env.sh that refuses to start if a required variable is missing, too short, or still has an example value.
7. Test it locally: build all images, start the production compose on my machine with a local test domain (for example using localhost and Caddy's internal certificate), run migrations, run the seed for one test hotel, and show that login, the dashboard, the SSE stream and a simulated webhook message work through the proxy.
8. Run lint, typecheck and tests.

Stop after this step. Report what you built, the image sizes, and how I start and stop it.
```
CHECK: all images build, `docker compose -f docker-compose.prod.yml up -d` starts everything healthy, and the dashboard works through the proxy.

---

## Step 7.2: Deploy guide and scripts  [Section 14]

```
Read AGENTS.md, DESIGN.md, PERFORMANCE.md and DECISIONS.md first. Then read Section 14 of docs/PROJECT_PLAN_v1.1.txt, docs/OPERATIONS.md and the files from Step 7.1.

STEP 7.2 ONLY: a clear deployment guide and small scripts. Do not change application code.

Do exactly this:
1. docs/DEPLOY.md written for a beginner, step by step, for a fresh Ubuntu LTS server: create a non-root user and SSH key login, turn off password login, firewall (only 22, 80, 443), automatic security updates, install Docker and the compose plugin, point the domain's DNS A record to the server, clone the repository (read-only deploy key), create .env.production from the example, run scripts/prod-check-env.sh, build and start, run migrations, create the super_admin account, create the first hotel with hotel:create, and open the site. Every command must be copy-paste ready and explain in one line what it does.
2. scripts/deploy.sh to update the server safely: git pull, build, run migrations with the migration role, restart with minimal downtime (worker waits for running jobs through the graceful shutdown), and a health check after the restart that rolls back to the previous images if /ready fails. Keep the previous image tag so rollback is one command (scripts/rollback.sh).
3. The daily backup from Step 6.4 scheduled on the server (cron or systemd timer, give the exact file), plus the off-site copy step with encryption (use a free tool such as rclone with a crypt remote or age/gpg; document the choice), and the monthly restore test reminder.
4. A section on monitoring: how to connect the uptime monitor to /health, how to read logs (docker compose logs with filters), where Sentry alerts go, and the check "queues:status".
5. A section "What to do when something breaks" with the 8 most likely problems (webhook not arriving, messages not sent, dashboard not live, emails in spam, disk full, certificate problem, database connection errors, WhatsApp token expired) and the first command to run for each.
6. A section on cost and scaling: what runs on the one server, signs that it is time to upgrade (CPU, memory, queue backlog), and the first three scaling steps from docs/LOAD_TEST.md.
7. Check the commands against the real files in the repository (names, paths, variables). Do not invent anything.

Stop after this step. Report what you wrote and anything I must decide.
```
CHECK: read `docs/DEPLOY.md` once from top to bottom as if you were a beginner. If any step is unclear, tell me and I will give you a fix prompt.

---

## Step 7.3: Privacy policy and terms pages  [Section 15]

Meta asks for a public privacy policy address when your app goes live, and your hotel clients' customers deserve to know how their data is used. We keep it minimal, not a full website.

```
Read AGENTS.md, DESIGN.md, PERFORMANCE.md and DECISIONS.md first. Then read Section 15 and Section 11 (retention) of docs/PROJECT_PLAN_v1.1.txt and docs/RETENTION in the cleanup config from Step 6.3.

STEP 7.3 ONLY: add three simple public pages to apps/web, using only the existing design system. No other pages and no marketing site.

Do exactly this:
1. /privacy (Privacy Policy), /terms (Terms of Service) and /data-deletion (how a person can ask for their data to be deleted), publicly reachable without login, translated in en, ar and ur-Latn, RTL correct, with a small language switcher, the brand from src/config/brand.ts, and a simple readable layout (max width about 720px, Inter and IBM Plex Sans Arabic, headings in the normal UI style).
2. The text must describe what the system really does: WhatsApp messages and phone number are processed to take food orders for the hotel; the hotel is the owner of the order data and we process it on its behalf; what is stored (name, phone, address, order, payment screenshot); payment screenshots are stored securely and deleted after the retention period from the config; no data is sold; data is shared only with the hotel and with infrastructure providers needed to run the service (WhatsApp/Meta, hosting, email); security measures in plain words; how to request deletion; contact email from an environment variable (SUPPORT_EMAIL, listed in .env.example); last updated date. Use plain language, no invented legal claims, no company registration numbers. At the top of each page add a clear comment for me that the texts are a template and should be reviewed by a lawyer before launch.
3. A small footer link row (Privacy, Terms, Data deletion) on the login page only.
4. The pages must be indexable only if I want it: add noindex meta by default controlled by an environment variable.
5. Tests: the pages render without login in all three languages, and the catalogs have identical keys.
6. Run lint, typecheck, the RTL check, tests and a production build.

Stop after this step. Report what you built, with screenshots (English and Arabic).
```
CHECK: open `/privacy` without logging in, in Arabic and English, and read it once. Ask a lawyer or an experienced person to review the text before going live.

---

## Step 7.4: Demo hotel  [Section 13 Phase 7]

```
Read AGENTS.md, DESIGN.md, PERFORMANCE.md and DECISIONS.md first. Then read Section 13 (Phase 7) and Section 12 of docs/PROJECT_PLAN_v1.1.txt. Read the seed script, the hotel:create script and the bot catalogs.

STEP 7.4 ONLY: a realistic demo hotel I can show to future clients. Do not change features.

Do exactly this:
1. A script pnpm --filter @app/api demo:create that creates (or resets, idempotently, only the hotel with the demo slug) a demo hotel called "Demo Restaurant" (name from an argument) with: about 8 categories and 35 realistic Pakistani-restaurant menu items with prices in PKR, descriptions and names in English, Arabic and Roman Urdu (typed names, no AI-looking marketing text), item aliases for the bot (for example "zinger", "zinger burger", Roman Urdu spellings), opening hours, delivery and dine-in settings, a bank or wallet account text for online payment, and a delivery charge. No photos from the internet; use no images (or neutral placeholders) so there are no copyright problems.
2. Demo users with strong random passwords printed once: owner, manager, chef, rider.
3. About 60 sample orders spread over the last 14 days in all statuses (with items, payment types, some with payment proof placeholders, some cancelled and rejected), so the dashboard, analytics charts and customer list look alive. Fake customer names and obviously fake phone numbers (for example the reserved 555 style or +000 range), never real numbers.
4. A second script demo:reset-today that clears only today's demo orders so I can re-run a live demo from empty, and refuses to run on any hotel except the demo one.
5. A written demo script in docs/DEMO_SCRIPT.md (about 5 minutes): what to say and click, in order: customer sends "hi" on WhatsApp, chooses language, sees the menu, orders, picks delivery, pays by COD or screenshot; the owner sees the order live with sound; accepts; the chef sees it; the rider gets it; the customer gets status messages; the owner opens analytics; mention the Arabic and Roman Urdu dashboards. Include the 5 questions clients usually ask (cost, who pays Meta, what if the number is already on WhatsApp, how long to set up, what if the internet is down) with short honest answers based on Section 12.
6. Tests for the demo scripts (idempotent, refuses other hotels, no real-looking phone numbers).
7. Run lint, typecheck and tests.

Stop after this step. Report what you built.
```
CHECK: run `demo:create`, log in as the owner and see a full dashboard with charts; then run `demo:reset-today`.

---

## Step 7.5: Smoke test  [Section 13 Phase 7]

```
Read AGENTS.md, DESIGN.md, PERFORMANCE.md and DECISIONS.md first. Then read Section 13 (Phase 7) of docs/PROJECT_PLAN_v1.1.txt and docs/DEPLOY.md.

STEP 7.5 ONLY: an automatic smoke test that checks a running system in about one minute, for after every deploy. Do not change application features.

Do exactly this:
1. A script pnpm smoke --url https://your-domain (and a mode for the local production compose) that checks, in order, and prints PASS or FAIL for each with a short reason: the site returns HTTPS with the main security headers and HSTS; /health and /ready are OK; http redirects to https; the login page loads; privacy and terms pages load; login as the demo owner (credentials from environment variables, never in the repo) works; the orders list returns data only for that hotel; a request without a token is rejected; a wrong-hotel resource id returns 404 or 403; the SSE stream connects and receives a heartbeat; the webhook GET verification answers correctly with the right token and rejects a wrong token; the webhook POST rejects a bad signature; a correctly signed FAKE webhook message from a test sender is accepted and produces a bot reply attempt (use a dedicated test hotel and a fake phone, with outgoing WhatsApp sending disabled by a SMOKE_TEST flag so nobody gets a real message); the rate limiter answers 429 after many wrong logins (against a throwaway test account only); no stack traces appear in error responses.
2. The script exits with a non-zero code when anything fails and prints a final summary. It must never run destructive actions on real hotels and must refuse to run against a hotel that is not the demo or test one.
3. A GitHub Action (manual trigger) that runs the smoke test against the production URL, with the credentials in GitHub secrets.
4. Document it in docs/DEPLOY.md under "After every deploy".
5. Tests for the script's checks against the local production compose.
6. Run lint, typecheck and tests.

Stop after this step. Report what you built and the output of a run against the local production compose.
```
CHECK: the smoke test prints PASS on every line locally.

---

## Step 7.6: Go live (manual, you do this; ask me if stuck)

1. Follow `docs/DEPLOY.md` on your server. After the site opens with HTTPS, run the smoke test against the real URL.
2. In your Meta developer app set the webhook URL to `https://your-domain/api/v1/webhooks/whatsapp` with your verify token, subscribe to `messages`. Use the production app secret in `.env.production`.
3. When business verification is approved, add the production phone number, then connect it to the demo or first hotel with the `whatsapp:connect` script (token is stored encrypted). Use a permanent system user token, not the 24-hour test token.
4. Do the full live test: place an order from your own phone, watch the dashboard, push and email, press the statuses, check the customer messages, check Sentry is quiet.
5. Add the uptime monitor on `/health` with alerts to your email or phone. Check the first scheduled backup file and test one restore.
6. Set up the email domain records (SPF and DKIM) at your DNS and send a test email with `email:test`. Check that it does not land in spam.
7. Change every default and demo password. Keep only the strong ones. Confirm super_admin has a strong password and, if available, two-step protection for the server and GitHub accounts.
8. Write down: server login method, where the backups go, who can restore them (you).

If anything fails, paste the error here (hide secrets) and I will give a fix prompt.

---

## Step 7.7: Client kit and Phase 7 review  [Section 13 Phase 7]

```
Read AGENTS.md, DESIGN.md, PERFORMANCE.md and DECISIONS.md first. Then read Section 12, Section 13 (Phase 7) and Section 18 of docs/PROJECT_PLAN_v1.1.txt, and all files in docs/.

STEP 7.7 ONLY: documents for onboarding a real client and a final review. Do not add new features.

Do exactly this:
1. docs/CLIENT_ONBOARDING.md: a checklist I follow for each new hotel, in order: collect from the client (hotel name, logo, languages, menu with prices, opening hours, delivery area and charge, payment details, phone number choice, owner email, who are the chef and rider users), decide the WhatsApp number path (a new number, or the existing WhatsApp Business app number with Coexistence, with the limits from Section 12: the desktop app is not supported and linked devices unlink), the client's own Meta Business account and who pays Meta (the client pays Meta directly), create the hotel with hotel:create, enter the menu and aliases, connect the number, run a live test order with the owner present, train the owner in 15 minutes (a short script of what to show), and hand over. Add a "first week" follow-up list (check the logs and queues daily, fix menu aliases for words customers really typed, ask for feedback).
2. docs/CLIENT_FAQ.md: simple answers in plain English for hotel owners (what happens if the internet is down, what if a customer sends a voice note or a photo, what if the owner wants to reply personally to a customer (human takeover), how screenshots are verified (the owner checks in the bank app), what it costs, how data is protected). Base answers only on what was really built. Mark anything not built as "not available yet".
3. docs/KNOWN_LIMITS.md: an honest list of known limits and future ideas based on the code and Section 18 (for example: status messages only inside 24 hours, no template messages, no payment gateway integration, no WhatsApp alert to the owner, "talk to agent" requests do not alert the owner on the dashboard if that is still true, Pickup is not offered, only three languages). Check each claim in the code.
4. A table of every bullet in Section 13 Phase 7 and every deployment item left as "deployment" in docs/SECURITY_CHECKLIST.md, with status OK, Different or "Manual by owner" and the file or document that covers it. Update docs/SECURITY_CHECKLIST.md so the deployment rows are filled in.
5. A final project check: the README is accurate and has a short "what is this and how to run it" for new developers; the PROGRESS.md is complete; no TODO or FIXME related to security remains; pnpm lint, typecheck, all tests and builds pass.
6. Fix every Different item that is code or documents.

Stop after this step. Report the table, what you fixed, and what remains for me to do by hand.
```
CHECK: **Phase 7 is done** when the live test on the real server works, the smoke test passes, the uptime monitor and backups are running, and the review table has no unexplained "Different" rows. Congratulations, then the first real hotel can start.

---

## Progress line (send after each step, in the same conversation)

```
Create or update PROGRESS.md in the project root: add one line for this step with the step number, what was done and today's date. Do not change anything else.
```
