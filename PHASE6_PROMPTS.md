# PHASE 6: Multi-tenant and hardening (steps 6.1 to 6.8)

Plan references: Section 10.6 (scalability and isolation), Section 11 (database, indexes, maintenance), Section 15 (security checklist), Section 13 Phase 6, DECISIONS.md, PERFORMANCE.md.

Goal of the phase (plan): many hotels can run safely on one system, data of one hotel can never leak to another, backups work, and the system is monitored and tested under load.

How to use:
- Start a NEW conversation for Phase 6. Paste one step at a time (only the text inside the ``` box). After each step do the CHECK, then send the progress line (end of this file) and push to GitHub.
- Docker Desktop, API, worker and web must be running.
- Never paste secrets (database URL with password, Sentry DSN, encryption key) in the agent chat. They stay in `apps/api/.env`.
- The 8 steps: 6.1 add a new hotel, 6.2 indexes and speed, 6.3 cleanup jobs, 6.4 backups, 6.5 Row Level Security, 6.6 logs, Sentry and health checks, 6.7 rate limits and security checklist, 6.8 load test and review.

---

## Step 6.0: Sentry account (manual, no agent)

Create a free account at sentry.io, create a Node project (for the API) and a Next.js project (for the web app). Copy the two DSN values and keep them. They go into `.env` files after Step 6.6. Also create a free uptime monitor account (for example UptimeRobot or Better Stack) later in Phase 7, when the app is online.

---

## Step 6.1: Add a new hotel (onboarding)  [Section 10.6, 13 Phase 6]

```
Read AGENTS.md, DESIGN.md, PERFORMANCE.md and DECISIONS.md first. Then read Section 10.2, Section 10.6 and Section 13 (Phase 6) of docs/PROJECT_PLAN_v1.1.txt. Read the Prisma schema, the seed script, the auth code and the whatsapp:connect script.

STEP 6.1 ONLY: make adding a new hotel fast and safe. No frontend design changes.

Do exactly this:
1. A super_admin-only endpoint POST /api/v1/admin/restaurants (Zod validated) that, in ONE database transaction, creates: the restaurant (name, slug, currency default PKR, timezone, default language), its settings rows (notification settings, opening hours defaults, bot settings), and the owner user with a generated temporary password. The response shows the temporary password ONCE and never again. Also GET /api/v1/admin/restaurants (list with pagination) and PATCH to deactivate or reactivate a hotel. A deactivated hotel's users cannot log in and its bot stops replying.
2. A command-line script pnpm --filter @app/api hotel:create that calls the same service code (not a copy) with arguments: hotel name, owner name, owner email, optional timezone and currency. It prints the login email and the temporary password once.
3. A new owner must change the temporary password at first login (a must_change_password flag, a simple change-password screen using existing components, translated). Add the endpoint to change the password; it revokes all other sessions.
4. WhatsApp connection per hotel stays through the existing whatsapp:connect script (token encrypted). Add clear errors if two hotels try to use the same phone_number_id (must be unique).
5. Make sure nothing in the code assumes a single hotel (search for hard-coded restaurant ids, slugs or names, including the seed, bot catalogs and email templates) and fix what you find.
6. Tests: only super_admin can use the admin endpoints (owner gets 403), creating two hotels gives completely separate data, the transaction rolls back fully on failure, deactivated hotel cannot log in and the bot ignores its messages, duplicate phone_number_id rejected, forced password change works.
7. Run lint, typecheck and tests.

Stop after this step. Report what you built.
```
CHECK: run `hotel:create` for a second test hotel, log in with it, and confirm you see an empty dashboard (none of the first hotel's orders or menu).

---

## Step 6.2: Indexes and speed  [Section 11]

```
Read AGENTS.md, DESIGN.md, PERFORMANCE.md and DECISIONS.md first. Then read Section 11 (tables, indexes, maintenance) and Section 10.6 of docs/PROJECT_PLAN_v1.1.txt. Read the Prisma schema.

STEP 6.2 ONLY: check and improve database speed. Do not change features.

Do exactly this:
1. A script pnpm --filter @app/api db:seed-load that creates a large amount of fake data in a SEPARATE local database named for load testing (never the normal dev database, never production): 50 hotels, 300 customers each, 20,000 orders per hotel on average spread over 12 months, with items, order events and some payment proofs. It must refuse to run if DATABASE_URL does not point to that load-test database.
2. For each hot query (order list by status and date, order list per customer, today's orders, analytics aggregates, menu list, customer lookup by phone, unread events, daily summary query), run EXPLAIN (ANALYZE, BUFFERS) on the load data and write the results in docs/DB_PERFORMANCE.md (query, time, whether an index is used).
3. Compare each hot query with the indexes in Section 11. Add missing indexes through a Prisma migration (composite indexes starting with restaurant_id, where useful partial indexes), and remove nothing without saying why. Do not add indexes that no query uses.
4. Check that all list endpoints use server-side pagination with a maximum page size, and that analytics queries are bounded by a date range.
5. Check the Prisma connection pool setting (connection_limit) and document the recommended values for the API and the worker in docs/DB_PERFORMANCE.md. Explain PgBouncer in 3 lines as a later option, do not install it.
6. Re-run the EXPLAIN checks after the changes and show before and after times in the document.
7. Run lint, typecheck and tests.

Stop after this step. Report the slowest queries before and after, and which indexes were added.
```
CHECK: `docs/DB_PERFORMANCE.md` exists, the main queries use an index, and nothing takes more than a few hundred milliseconds on the load data.

---

## Step 6.3: Cleanup jobs (retention)  [Section 11 maintenance]

```
Read AGENTS.md, DESIGN.md, PERFORMANCE.md and DECISIONS.md first. Then read the maintenance part of Section 11 and Section 15 of docs/PROJECT_PLAN_v1.1.txt. Read how webhook events, payment proofs, refresh tokens, push subscriptions and order events are stored.

STEP 6.3 ONLY: automatic cleanup so the database and storage do not grow forever.

Do exactly this:
1. A repeatable BullMQ job (runs once a day at a quiet hour, idempotent, in batches so it never locks big tables) that: deletes raw webhook payloads older than 30 days (keep the unique wa_message_id record so duplicates are still detected), deletes expired and revoked refresh tokens older than 7 days, deletes push subscriptions that failed repeatedly, deletes old notification and event records older than 90 days, and marks very old idle bot sessions as reset.
2. Payment proof images: keep them for a configurable number of days after the order is completed (default 180), then delete the file and set the row to "expired" (keep the row for the audit trail). The dashboard shows a clear "expired" message instead of a broken image.
3. Orders, customers and the audit log are NOT deleted by these jobs. Retention values are constants in one config file, validated, and documented.
4. A dry-run mode (CLEANUP_DRY_RUN=true) that only logs what would be deleted, and a log line with the counts after each run (no personal data in the log).
5. Tests: each rule deletes only what it should (use time travel in tests), batches work, dry-run deletes nothing, orders and customers are untouched, the expired proof shows the right message.
6. Run lint, typecheck and tests.

Stop after this step. Report what you built and the retention values.
```
CHECK: run the cleanup in dry-run mode and read the log; then run it for real on the load-test database and see the counts.

---

## Step 6.4: Backups and restore test  [Section 11, 14, 15]

```
Read AGENTS.md, DESIGN.md, PERFORMANCE.md and DECISIONS.md first. Then read the backup lines of Section 11, Section 14 and Section 15 of docs/PROJECT_PLAN_v1.1.txt.

STEP 6.4 ONLY: backups and a restore test. Do not change application code.

Do exactly this:
1. A script scripts/backup.sh (and a PowerShell version scripts/backup.ps1 for my Windows machine) that runs pg_dump in custom format against the DATABASE_URL (inside the Postgres container for local use), names the file with date and time, compresses it, keeps only the last N backups (default 14), and writes a log line. Backups go to a git-ignored folder backups/. Never print the password.
2. A script scripts/restore-test.sh (and .ps1) that restores the newest backup into a NEW temporary database, runs a few sanity queries (table counts, latest order date), prints the result, and drops the temporary database. It must never touch the real database.
3. Document in docs/OPERATIONS.md: how to run a backup, how to restore, how to schedule the daily backup (Windows Task Scheduler for local use, cron on a server), where to copy backups off the machine (a free option such as a second cloud storage account, encrypted), what to do if the database is lost (step by step), and how often to test a restore (monthly). Also include payment proof files in the backup advice (they are files, not in the database).
4. Add "backups/" to .gitignore if missing, and make sure no backup or .env can be committed.
5. Run the backup and the restore test once and show the output.

Stop after this step. Report what you built.
```
CHECK: a backup file appears in `backups/`, and the restore test prints sensible counts and ends with the temporary database dropped.

---

## Step 6.5: Row Level Security (second safety net)  [Section 10.6, 15]

```
Read AGENTS.md, DESIGN.md, PERFORMANCE.md and DECISIONS.md first. Then read Section 10.6, Section 11 and Section 15 of docs/PROJECT_PLAN_v1.1.txt (the tenant isolation and RLS lines). Read the Prisma setup, the repositories and how requests get restaurantId from the JWT.

STEP 6.5 ONLY: add PostgreSQL Row Level Security as a second layer under the existing code-level tenant filtering (DECISIONS.md: RLS in Phase 6). Do not remove the repository filters.

First, before writing code, write a short design note (docs/RLS_DESIGN.md) with your recommended approach and the trade-offs, and then continue with it unless it would break the plan:
- Use a PostgreSQL setting per transaction (set_config('app.restaurant_id', ..., true)) applied inside each request's transaction (for example with a Prisma client extension that wraps queries in a transaction that first sets the setting).
- The application connects as a NORMAL database role that does NOT own the tables and does not have BYPASSRLS, so the policies really apply (table owners bypass RLS unless FORCE ROW LEVEL SECURITY is on; use FORCE as well).
- A separate role for migrations and for explicit system tasks (the worker's cross-tenant jobs such as cleanup, the webhook lookup of a hotel by phone_number_id, super_admin admin endpoints) with a clear, small, documented list of the places that need to bypass or set the tenant.

Do exactly this:
1. A migration that enables RLS and FORCE RLS on every table that has restaurant_id, with a policy for SELECT, INSERT, UPDATE and DELETE using current_setting('app.restaurant_id', true). If the setting is missing the policy must return no rows (fail closed).
2. Child tables without restaurant_id (for example order items) are protected through the parent, or get a restaurant_id column if that is simpler and safer; explain the choice in the design note.
3. Wire the setting into the request path (API requests, the bot worker for each incoming message after the hotel is found, the outbound queue jobs, the email and push jobs), and into the explicit cross-tenant places listed above with a dedicated, clearly named code path.
4. Update the .env.example and docker setup so the app role and the migration role are separate (two DATABASE_URL values), and update the README setup lines. Do not print passwords.
5. Tests that prove RLS works even when the application code forgets to filter: with a raw query without the tenant setting you get zero rows; with hotel A's setting you never see hotel B's rows; inserting a row for hotel B while set to hotel A fails; the whole existing test suite still passes.
6. Run lint, typecheck, all tests and a production build. Also re-run the dashboard quickly (login, orders, menu) and the bot simulate script to confirm nothing broke.

Stop after this step. Report the approach you used, the list of cross-tenant places, and anything that was hard.
```
CHECK: all tests pass, the dashboard and a WhatsApp test order still work, and the new RLS tests prove a missing tenant setting returns nothing.

---

## Step 6.6: Logs, Sentry and health checks  [Section 10, 15]

```
Read AGENTS.md, DESIGN.md, PERFORMANCE.md and DECISIONS.md first. Then read the pino and Sentry lines of Section 3, Section 10 and Section 15 of docs/PROJECT_PLAN_v1.1.txt.

STEP 6.6 ONLY: structured logs, error tracking and health checks.

Do exactly this:
1. pino logging everywhere in apps/api (no console.log left): JSON logs in production, readable logs in development, a request id on every request and job (also returned in an X-Request-Id header and included in error responses), restaurantId and userId in the log context when known, and redaction of secrets (Authorization header, cookies, passwords, tokens) plus MASKING of customer phone numbers (for example +92•••••1234) and no message text bodies at info level.
2. Sentry (free plan) for apps/api and apps/web with the DSN from environment variables (SENTRY_DSN, NEXT_PUBLIC_SENTRY_DSN, listed in .env.example; if empty, Sentry is simply off). Tag events with restaurantId and role but never send phone numbers, addresses, message texts or tokens (beforeSend scrubbing). Capture unhandled errors, failed jobs after all retries, and webhook processing errors. Keep the sample rates low. Add a protected test route or script to send one test error.
3. Health endpoints: GET /health (the process is alive, no authentication) and GET /ready (checks PostgreSQL and Redis with short timeouts, returns 503 when one is down). Both excluded from rate limits and not logged at info level.
4. A graceful shutdown for the API and the worker (stop accepting requests, finish running jobs, close Redis and the database), so deployments do not lose messages.
5. Queue visibility: a simple script pnpm --filter @app/api queues:status that prints waiting, active, failed and delayed counts for each queue. A UI is not needed.
6. Tests: phone masking and secret redaction in logs, request id propagation, /ready returns 503 when a dependency is down, the Sentry scrubber removes personal data.
7. Run lint, typecheck, tests and a production build.

Stop after this step. Report what you built.
```
CHECK: trigger the Sentry test error and see it in your Sentry dashboard without any phone number in it; stop Redis and see `/ready` return 503; read a few log lines and confirm phones are masked.

---

## Step 6.7: Rate limits and the security checklist  [Section 10.4, 15]

```
Read AGENTS.md, DESIGN.md, PERFORMANCE.md and DECISIONS.md first. Then read Section 10.3, Section 10.4 and Section 15 (the whole security checklist) of docs/PROJECT_PLAN_v1.1.txt. Read PERFORMANCE.md (rate limits).

STEP 6.7 ONLY: tune rate limits and walk through the security checklist. Do not add features.

Do exactly this:
1. Rate limits: compare the current limits with Section 10.4 and PERFORMANCE.md (login per IP and per email, refresh, general API per user, webhook endpoint, SSE connect, push subscribe, admin endpoints, and per-customer limits in the bot). Fix any difference. Limits must be Redis-based so they work with several API instances. Responses use 429 with a Retry-After header and a translated message in the dashboard.
2. Go through EVERY line of the Section 15 checklist and produce a table in docs/SECURITY_CHECKLIST.md: the item, status (OK, Fixed in this step, or Not applicable yet because it belongs to deployment), and the file or test that proves it. Include at least: HTTPS and HSTS (deployment), helmet headers, CORS allow-list from environment, cookie flags (httpOnly, Secure in production, SameSite), JWT secrets length and rotation notes, bcrypt cost, refresh token reuse detection, webhook signature check with the raw body, input validation with Zod on every route, SQL injection safety (Prisma, no raw queries with string concatenation; list any raw query), file upload limits and type checks for payment proofs, no secrets in the repository (scan the git history and files for tokens and keys and report), dependency audit (pnpm audit) with the high and critical findings fixed or explained, error messages that do not leak internals, tenant isolation tests, RLS, log redaction, backups.
3. Fix every item that is Different or missing and is not a deployment item. Add tests for the fixes.
4. Add a GitHub Action (or extend the existing CI) that runs pnpm audit at a high level without blocking forever (report only for now) and a secret scanning step if a free action is available.
5. Run lint, typecheck, all tests and a production build.

Stop after this step. Report the table summary and everything you fixed.
```
CHECK: `docs/SECURITY_CHECKLIST.md` exists, every row is OK, Fixed or "deployment", and tests pass.

---

## Step 6.8: Load test and Phase 6 review  [Section 13 Phase 6]

```
Read AGENTS.md, DESIGN.md, PERFORMANCE.md and DECISIONS.md first. Then read Section 10.6 and Section 13 (Phase 6) of docs/PROJECT_PLAN_v1.1.txt.

STEP 6.8 ONLY: run a small load test, then review Phase 6 against the plan. Do not add new features.

Do exactly this:
1. Add k6 or autocannon (free) as a dev tool and write scripts in load-tests/ for: dashboard API reads (orders list, menu, analytics) with many logged-in users spread over several hotels, and the WhatsApp webhook with a burst of signed fake messages (use the existing fake client and signature helper, never the real WhatsApp API). Run against the load-test database only.
2. Test for: 200 messages per minute for 2 minutes through the webhook (no message lost, no duplicates, order of one customer's messages kept), and 100 concurrent dashboard users for 2 minutes. Report requests per second, p50 and p95 latency, error rate, queue backlog and how long the queue needed to drain, and memory and CPU of the API and worker if easy to read.
3. Verify during the test that a burst for hotel A does not slow the answers for hotel B in a visible way (basic fairness) and that rate limits kick in with 429 and not with crashes.
4. Fix any bug found. Do not do big optimizations; write findings and recommendations in docs/LOAD_TEST.md (numbers, the machine used, the limits you reached, what to scale first: API instances, worker concurrency, Postgres, Redis).
5. Produce a table: each bullet of Phase 6 in Section 13 and each item of Section 10.6 with status OK or Different and the file that proves it. Fix Different items.
6. Run lint, typecheck, all tests and a production build of both apps. Update docs/OPERATIONS.md with the final list of scripts and how to use them.

Stop after this step. Report the table, the load test numbers, what you fixed, and what still differs and why.
```
CHECK: **Phase 6 is done** when the load test shows no lost messages and no crashes, the review table has no unexplained "Different" rows and the tests pass. Then tell me, and I will write the small-step prompts for Phase 7 (deploy, demo and launch).

---

## Progress line (send after each step, in the same conversation)

```
Create or update PROGRESS.md in the project root: add one line for this step with the step number, what was done and today's date. Do not change anything else.
```
