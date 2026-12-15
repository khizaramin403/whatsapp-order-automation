# Load Test Report & Phase 6 Plan Review (Step 6.8)

Date: 2026-12-15  
Tooling: `autocannon@9.0.0` (`load-tests/`)  
Target Database: Local `whatsapp_orders_load` **only** (`50` hotels, `15,000` customers, `1,000,000` orders, `2,000,000` `order_items`, PostgreSQL RLS active via `whatsapp_app`, `DB_CONNECTION_LIMIT=10` API / `5` worker). Real Meta WhatsApp API was **never** called (used `signWhatsappPayload` + `FakeLoadWhatsappClient`).

---

## 1. Machine & Process Setup

| Property | Measured Value |
|---|---|
| OS / Platform | `Windows_NT 10.0.26300 (x64)` |
| CPU | `11th Gen Intel(R) Core(TM) i5-1145G7 @ 2.60GHz` (8 logical cores) |
| RAM | `15.4 GB` |
| Node.js | `v24.19.0` |
| PostgreSQL / Redis | Local Docker containers (`whatsapp_postgres`, `whatsapp_redis`) |
| API Process Peak RSS / CPU | `345.2 MB` RSS, `50.87s` CPU (`16.32%` avg over test run; `NODE_ENV=development` with `pino-pretty`) |
| Worker Process Peak RSS / CPU | `289.4 MB` RSS, `21.00s` CPU (`6.74%` avg; inbound concurrency `10`, outbound concurrency `10`) |
| API `/health` after full suite | `200` (`no crashes`) |

---

## 2. Test Results

### A. WhatsApp Webhook Load (`200 msgs/min` for `2 minutes`)

| Metric | Measured Result |
|---|---|
| Target & Duration | `400` signed messages across 10 hotels over `119.81s` (`3.34 req/s`) + `10` duplicate `wa_message_id` retries |
| Webhook HTTP Latency (`p50` / `p95`) | `59.02 ms` / `174.22 ms` |
| HTTP Error Rate | `0%` (`0` errors, `0` unexpected `429`s under `1000/min` webhook limit) |
| Integrity (Lost / Duplicate Messages) | `400` stored / `400` distinct `wa_message_id` (**`0` lost, `0` duplicates**) |
| Per-Customer Message Ordering | **Preserved (`true`)** across 3 dedicated 5-turn customers under `withConversationLock` |
| BullMQ Queue Backlog & Drain Time | Peak `1` inbound / `1` outbound waiting/active; drained to 0 in **`168 ms`** |
| Fairness (Hotel B baseline vs Hotel A 60-msg burst) | Hotel B baseline `p50: 63.21 ms`, `p95: 143.99 ms` → during Hotel A burst `p50: 378.41 ms`, `p95: 565.16 ms` (`0` failed) |
| Bot Spam Rate Limit (`25` rapid messages for 1 customer) | `checkCustomerSpamLimit` tripped cleanly: `37` total replies (initial multi-action welcomes before cap), Redis block key set (`spamBlockedInRedis: true`), `0` crashes |

### B. Dashboard API Reads (`100 concurrent users` across 50 hotels for `2 minutes`)

Endpoints cycled across `GET /api/v1/orders?page=1&pageSize=20`, `GET /api/v1/menu/items?page=1&pageSize=20`, `GET /api/v1/menu/categories`, and `GET /api/v1/analytics/summary?range=30d`.

| Run | RPS | Total Requests | `p50` Latency | `p95` Latency | Error Rate | Notes |
|---|---:|---:|---:|---:|---:|---|
| **Before fix** (`DB_CONNECTION_LIMIT=10`, ungrouped repo `$transaction`s, default 2s `maxWait`) | `35.05` | `4,222` | `1,768.49 ms` | `8,553.33 ms` | **`9.285%`** (`376` HTTP `500` + `16` timeouts) | Prisma `P2028` transaction start timeouts waiting on 10-connection pool while `analytics` ran 6 separate transactions and `orders`/`menu` held concurrent `Promise.all` transactions |
| **After fix** (`DB_CONNECTION_LIMIT=10`, single `$transaction` per repo method, `maxWait: 10000`) | **`47.23`** | **`5,667`** | `1,908.69 ms` | `5,717.05 ms` | **`0.000%`** (`5,667` `200 OK`, `0` `500`s, `0` timeouts) | Zero failures under 100 concurrent connections on 1,000,000 orders; p95 improved by 33% |
| **Single-User Burst Rate Limit (`125` GETs)** | — | `125` | — | — | `0` crashes | **`25` returned `429 RATE_LIMITED`** with `Retry-After: 60` (`100` allowed) |
| **Fairness (Hotel B during Hotel A 125-req burst)** | — | — | Baseline `38.97 ms` → Burst `179.20 ms` | Baseline `168.79 ms` → Burst `5,930.02 ms` | `0` errors | Noticeable tail queuing when 25 simultaneous burst calls queue behind `DB_CONNECTION_LIMIT=10`; Redis rate-limiter sheds excess calls cleanly at `>100/min` |

---

## 3. Bugs Found & Fixed During Load Testing

1. **Multi-transaction pool exhaustion & `P2028` transaction-start timeouts (`500` errors at 100 concurrent users):**
   - `OrderRepository.findMany` (`apps/api/src/repositories/order.repository.ts`) and `MenuRepository.findItems` (`apps/api/src/repositories/menu.repository.ts`) ran `Promise.all([findMany, count])` outside a transaction, checking out **2 simultaneous DB connections** per request (plus `set_config` overhead per query under RLS).
   - `AnalyticsRepository.getSummary` (`apps/api/src/repositories/analytics.repository.ts`) ran **6 sequential `prisma.$queryRaw` calls**, each opening a separate transaction (`BEGIN` + `set_config` + query + `COMMIT`).
   - With `DB_CONNECTION_LIMIT=10` and Prisma's default `2000ms` interactive transaction `maxWait`, 100 concurrent requests triggered a `9.285%` failure rate (`P2028`).
   - **Fix applied:** Consolidated `OrderRepository.findMany`, `MenuRepository.findItems`, and `AnalyticsRepository.getSummary` to each run inside **one sequential `prisma.$transaction`** (cutting DB pool checkouts per request by 50%–83% cleanly) and raised `baseAppPrisma` `transactionOptions` in `apps/api/src/config/prisma.ts` to `{ maxWait: 10_000, timeout: 15_000 }`. Re-running the full 2-minute 100-user test dropped errors from **`9.285%` to `0.000%`**.

---

## 4. Limits Reached & Scaling Recommendations (What to Scale First)

At 100 concurrent dashboard connections on `whatsapp_orders_load`, the first ceiling hit was **`~47 req/s` (`p50 = 1.91s`)**, bounded **not** by CPU (`16.3%` API, `6.7%` worker) or Redis/BullMQ (`168 ms` queue drain), but by **database pool queueing on `DB_CONNECTION_LIMIT=10` + uncached `/analytics/summary` aggregations** (25% of dashboard load scanned ~16k active rows/hotel across 6 aggregation queries per request).

Recommended order to scale when onboarding growing hotels:

1. **Connection Pooling + Short Analytics Cache (First):** Increase API `DB_CONNECTION_LIMIT` (e.g., `20` per API instance when Postgres `max_connections` allows, or put **PgBouncer** / Neon/Supabase transaction pooler in front once running multiple API instances) and add a 30–60s Redis TTL cache (`CacheService`) for `/analytics/summary` presets (`today`, `7d`, `30d`).
2. **Horizontal API Instances (Second):** Deploy 2+ stateless `apps/api` replicas (`NODE_ENV=production` JSON logs without `pino-pretty` worker-thread overhead) behind a load balancer; sessions, rate limits (`rate-limit-redis`), and SSE pub/sub are already Redis/DB-backed.
3. **PostgreSQL Compute / Read Replica (Third):** All hot queries already run on composite/partial indexes (`<50ms` standalone in `docs/DB_PERFORMANCE.md`), so vertical Postgres CPU/IOPS or a read replica for heavy analytics extends dashboard capacity linearly.
4. **BullMQ Worker Concurrency & Redis (Fourth):** Worker CPU stayed at `6.74%` and queues drained in `168 ms` at `200 msgs/min`; scale `createWhatsappWorker` concurrency or add worker replicas only when sustained webhook volume exceeds ~`1,500–2,000 msgs/min`.

---

## 5. Phase 6 Compliance Review (Section 10.6 & Section 13)

| Source | Requirement | Status | Evidence / Rationale |
|---|---|---|---|
| **Sec. 10.6** | Stateless servers (sessions & bot state in DB/Redis) | **OK** | Refresh tokens in PostgreSQL (`auth.service.ts`), bot `conversations` in PostgreSQL + Redis locks/cache (`botRunner.ts`), SSE across processes via Redis pub/sub (`eventHub.ts`). |
| **Sec. 10.6** | Light webhook (verify, save, queue, return 200; real work in workers) | **OK** | `POST /api/v1/webhooks/whatsapp` verifies HMAC, deduplicates `wa_message_id`, enqueues BullMQ job, returns `200` (`59ms` p50 under load); `whatsapp.worker.ts` runs all bot logic. |
| **Sec. 10.6** | Cache hotel settings and menu in Redis | **OK** | Cached via `CacheService` in `BotRepository` (`cache:bot:menu:*`, `cache:bot:settings:*`), `MenuService` (`cache:menu:*`), and `SettingsService` (`cache:settings:*`). |
| **Sec. 10.6** | Helmet security headers | **OK** | `app.use(helmet())` in `apps/api/src/app.ts`; verified in `security.test.ts` and `observability.test.ts`. |
| **Sec. 10.6** | Tenant isolation (`restaurant_id` from JWT + RLS + cross-tenant tests) | **OK** | JWT `tenant` middleware (`auth.ts`), repository filtering across all repos, PostgreSQL `FORCE ROW LEVEL SECURITY` (`20261215180000_enable_row_level_security`, `prisma.ts`), proven by `multiTenant.test.ts`, `security.test.ts`, `admin.test.ts`, `rls.test.ts`. |
| **Sec. 10.6** | Connection pooler (Neon/Supabase pooler or PgBouncer) | **Different** | Local Docker dev uses `pg.Pool` (`connection_limit` tuned in `prisma.ts` & documented in `docs/DB_PERFORMANCE.md`); external Neon/Supabase pooler or PgBouncer belongs to Phase 7 cloud hosting setup (Plan Section 14). |
| **Sec. 13 (Ph. 6)** | Onboard a second test hotel and prove isolation | **OK** | Verified in `admin.test.ts`, `multiTenant.test.ts`, and `hotel:create` workflow. |
| **Sec. 13 (Ph. 6)** | Admin script or screen for onboarding | **OK** | `POST/GET/PATCH /api/v1/admin/restaurants` (`admin.routes.ts`) + shared `pnpm --filter @app/api hotel:create` CLI (`createHotel.ts`) + forced `/change-password` flow. |
| **Sec. 13 (Ph. 6)** | Encrypt WhatsApp tokens | **OK** | AES-256-GCM encryption in `apps/api/src/whatsapp/tokenCrypto.ts` enforced across `whatsapp:connect` and `whatsappRepository`. |
| **Sec. 13 (Ph. 6)** | Check indexes with EXPLAIN | **OK** | `db:seed-load`, `db:explain`, migration `20261215120000_add_performance_indexes`, and before/after timings documented in `docs/DB_PERFORMANCE.md`. |
| **Sec. 13 (Ph. 6)** | Retention job and daily `pg_dump` backup | **OK** | Daily BullMQ retention job (`cleanup.queue.ts`/`cleanup.service.ts`) + `scripts/backup.ps1`/`.sh` & `scripts/restore-test.ps1`/`.sh` documented in `docs/OPERATIONS.md`. |
| **Sec. 13 (Ph. 6)** | Tune rate limits | **OK** | Redis-backed limits on login (IP+email, email, IP), refresh, dashboard APIs, webhook, SSE, push subscribe, admin, and per-customer bot spam (`rateLimiter.ts`, `spamLimiter.ts`, `docs/SECURITY_CHECKLIST.md`). |
| **Sec. 13 (Ph. 6)** | Small load test | **OK** | `load-tests/` (`autocannon`) verified 200 msgs/min webhook + 100 concurrent dashboard users against `whatsapp_orders_load`, documented here. |
| **Sec. 13 (Ph. 6)** | Sentry error tracking | **OK** | `@sentry/node` (`apps/api/src/config/sentry.ts`) + `@sentry/nextjs` (`apps/web/src/instrumentation*.ts`) with `beforeSend` PII scrubbing; live test event confirmed (`sentry:test`). |
| **Sec. 13 (Ph. 6)** | Uptime monitor | **Different** | `/health` and `/ready` endpoints are built and verified (`200`/`503` on Redis down in `app.ts` & `observability.test.ts`); external UptimeRobot / Better Stack monitor setup requires a live public Phase 7 URL (as deferred in Step 6.0 / Section 14). |
| **Sec. 13 (Ph. 6)** | Structured logs | **OK** | Pino structured logging with `X-Request-Id`, `restaurantId`/`userId` context, phone masking, and secret redaction across API and workers (`logger.ts`, `mask.ts`, `observability.test.ts`). |
