# PostgreSQL Row Level Security (RLS) Design Note (Step 6.5)

## 1. Purpose and Defense-in-Depth Architecture

Per Project Plan v1.1 (Sections 10.6, 11, and 15) and `DECISIONS.md`, PostgreSQL Row Level Security (RLS) acts as a **second independent isolation lock** underneath the existing TypeScript repository filtering (`WHERE restaurant_id = ?`).

- **Layer 1 (Application):** Every tenant endpoint reads `restaurantId` exclusively from the verified JWT (never from request params/body), and every repository method asserts and filters by `restaurantId`.
- **Layer 2 (Database / RLS):** Even if application code forgets a `WHERE restaurant_id = ?` filter, passes a mismatched `restaurant_id` inside a query, or executes raw SQL (`$queryRaw`), PostgreSQL enforces tenant isolation at the row level and **fails closed** (returns zero rows on read/update/delete, rejects insert) whenever `app.restaurant_id` is missing or empty.

---

## 2. Two Separate Database Roles

PostgreSQL superusers and table owners bypass RLS unless explicitly constrained. Therefore we separate database access into two roles and two connection strings:

1. **Application role (`DATABASE_URL`, local role `whatsapp_app`):**
   - Created with `LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`.
   - Granted `USAGE` on `public` and `SELECT, INSERT, UPDATE, DELETE` on application tables (plus `USAGE, SELECT` on sequences) — **never** owns tables and **never** has `BYPASSRLS`.
   - Used by the primary `prisma` client in Express (`apps/api`) and BullMQ tenant workers.

2. **Migration & Explicit System role (`DATABASE_MIGRATE_URL`, local role `postgres`):**
   - Table owner / `BYPASSRLS` role used by:
     - `prisma migrate` (`prisma.config.ts`), `prisma/seed.ts`, backups, and load/test setup scripts (`globalSetup.ts`).
     - A dedicated, explicitly named `systemPrisma` client (backed by `DATABASE_MIGRATE_URL`) restricted solely to documented cross-tenant / pre-tenant system operations listed in Section 6.

Every table also enables **both** `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY` so even table-owner non-bypass contexts obey policies.

---

## 3. Per-Transaction Setting via `AsyncLocalStorage` + Prisma Client Extension

We track the current tenant ID in a Node `AsyncLocalStorage` store (`tenantContext.ts`) and apply it in `apps/api/src/config/prisma.ts` using a Prisma Client Extension + transaction wrapper:

- Before executing queries inside `runWithTenant(restaurantId, fn)`, the store holds `{ restaurantId }`.
- Whenever a query (model operation or `$queryRaw` / `$executeRaw`) or `prisma.$transaction(...)` runs on the app `prisma` client:
  - If an interactive transaction (`tx`) is already active in `AsyncLocalStorage` for this context, the query reuses that `tx` directly (where `app.restaurant_id` is already set).
  - Otherwise, the extension opens a transaction on `pg.Pool`, runs:
    ```sql
    SELECT set_config('app.restaurant_id', $1, true);
    ```
    (`is_local = true` scopes the setting strictly to the current transaction), binds `tx` into `AsyncLocalStorage`, runs the operation, and commits.
  - If **no** tenant context exists in `AsyncLocalStorage`, the extension runs the query directly **without** setting `app.restaurant_id`, so PostgreSQL RLS fails closed (returns 0 rows / blocks writes).
- **Guard against tenant escalation:** If `runWithTenant(otherId, ...)` is ever called while already inside a `runWithTenant(activeId, ...)` block with `otherId !== activeId`, it throws `403 Forbidden` immediately rather than switching tenants.

### Trade-Offs
- **Connection pooling (`pg.Pool` / PgBouncer transaction mode):** Using transaction-local `set_config(..., ..., true)` instead of session-level `SET app.restaurant_id` guarantees that a tenant ID can **never** leak to another hotel's request when connections are reused by `pg.Pool` or PgBouncer.
- **Query-scoped transactions vs request-wide transactions:** We wrap each repository query/transaction rather than keeping one database transaction open across an entire HTTP request (such as SSE `/api/v1/events` or Meta media downloads). Holding transactions open over network/SSE I/O would exhaust `pg.Pool`; query-scoped transactions add one lightweight `SELECT set_config(...)` inside each standalone query while keeping pool hold times minimal.
- **Interactive `$transaction` safety:** Routing nested `prisma.*` calls onto the active `AsyncLocalStorage` `tx` avoids opening a second pool connection mid-transaction and prevents pool exhaustion/deadlocks.

---

## 4. RLS Policy Design (Fail Closed)

All 15 tables containing `restaurant_id` enforce a uniform `PERMISSIVE FOR ALL` policy for `PUBLIC`:

```sql
USING (
  NULLIF(current_setting('app.restaurant_id', true), '') IS NOT NULL
  AND restaurant_id = current_setting('app.restaurant_id', true)
)
WITH CHECK (
  NULLIF(current_setting('app.restaurant_id', true), '') IS NOT NULL
  AND restaurant_id = current_setting('app.restaurant_id', true)
);
```

And the root `restaurants` table enforces the matching policy on `id`:

```sql
USING (
  NULLIF(current_setting('app.restaurant_id', true), '') IS NOT NULL
  AND id = current_setting('app.restaurant_id', true)
)
WITH CHECK (
  NULLIF(current_setting('app.restaurant_id', true), '') IS NOT NULL
  AND id = current_setting('app.restaurant_id', true)
);
```

- When `app.restaurant_id` is unset (`NULL`) or reset (`''`), `NULLIF(..., '') IS NOT NULL` evaluates to `FALSE`, guaranteeing **zero rows returned** and **all writes rejected** (fail closed).
- For tables where `restaurant_id` is nullable (`users`, `refresh_tokens`, `push_subscriptions`, `notification_settings`) because `super_admin` has `restaurant_id = NULL`, `NULL = current_setting(...)` evaluates to `UNKNOWN` (`FALSE`), so tenant sessions can never read or modify `super_admin` accounts or tokens.

---

## 5. Child Tables Choice (`order_items`, `order_events`, `payment_proofs`, etc.)

All child tables in this codebase (`order_items`, `order_events`, `payment_proofs`, `menu_translations`, `conversations`, `messages`) **already include a non-null `restaurant_id` column** (per `AGENTS.md` rule 8 and `schema.prisma`, indexed and referencing `restaurants(id)`).

We enforce RLS **directly on `restaurant_id`** for every child table rather than using `EXISTS (SELECT 1 FROM orders ...)` parent-table subqueries because:
1. Direct `restaurant_id = current_setting(...)` policies require **zero extra join/subquery lookups per row**, preserving the composite `(restaurant_id, ...)` index plans verified in Step 6.2 (`docs/DB_PERFORMANCE.md`).
2. `INSERT` / `UPDATE` checks (`WITH CHECK`) work symmetrically on every child row without extra parent lookups, ensuring a bug cannot insert a child row referencing another tenant's `restaurant_id`.

---

## 6. Complete Inventory of Tenant Context Setters vs Explicit Cross-Tenant System Paths

### Places That Set Tenant Context (`runWithTenant(restaurantId, ...)`)
1. **Express `tenant` middleware** (`src/middleware/auth.ts`): Sets `runWithTenant(req.restaurantId, ...)` from the verified JWT on `/orders`, `/menu`, `/team`, `/settings`, `/analytics`, `/events`, and `/push`.
2. **Self-profile / password endpoints** (`src/controllers/auth.controller.ts` for `GET/PATCH /auth/me` and `POST /auth/change-password`): Wraps calls in `runWithTenant(req.user.restaurantId, ...)` for tenant users (`owner`, `manager`, `chef`, `rider`).
3. **WhatsApp webhook inbound processing** (`src/services/whatsappWebhook.service.ts`): Immediately after resolving `restaurant_id` from `phone_number_id`, wraps customer upsert, inbound message deduplication, and Coexistence echo handling in `runWithTenant(restaurantId, ...)`.
4. **BullMQ tenant workers & direct service entrypoints:**
   - Inbound bot worker (`src/bot/botRunner.ts` / `src/queues/whatsapp.worker.ts`) -> `runWithTenant(job.data.restaurantId, ...)`
   - Outbound WhatsApp worker (`src/queues/whatsappOutbound.worker.ts`) -> `runWithTenant(job.data.restaurantId, ...)`
   - Web Push worker (`src/queues/push.worker.ts`) -> `runWithTenant(data.restaurantId, ...)`
   - Email worker (`src/queues/email.worker.ts` for `"new-order"` and `"daily-summary"`, plus `enqueueNewOrderEmailIfEnabled`) -> `runWithTenant(data.restaurantId, ...)`
   - `OrderService` system/bot entrypoints when called outside an HTTP request (`createOrder`, `cancelOrderByCustomer`, `attachReuploadedPaymentProof`, `getPaymentProof`) -> sets tenant context if absent.

### Explicit Cross-Tenant / Pre-Tenant System Paths (`systemPrisma` via `DATABASE_MIGRATE_URL`)
Only the following audited code paths use `systemPrisma` (bypassing tenant RLS):
1. **Migrations, seeding, load scripts, and test fixture setup/teardown:** `prisma.config.ts`, `prisma/seed.ts`, `src/scripts/seedLoad.ts`, `src/scripts/explainHotQueries.ts`, `src/test/globalSetup.ts`.
2. **Super-admin hotel management (`super_admin` role only):** `AdminRepository` (`POST/GET/PATCH /api/v1/admin/restaurants` and `pnpm --filter @app/api hotel:create` CLI).
3. **Pre-tenant authentication & `super_admin` account operations:** `UserRepository` / `TokenRepository` methods used during `POST /auth/login` (email lookup before tenant is known), `POST /auth/refresh` (hashed token lookup + rotation + reuse revocation across tenants), `POST /auth/logout` (token revocation), and `GET/PATCH /auth/me` or `POST /auth/change-password` when `req.user.role === 'super_admin'` (`restaurant_id IS NULL`).
4. **WhatsApp webhook phone lookup & CLI setup:** `WhatsappRepository.findRestaurantByPhoneNumberId` (resolves `restaurant_id` from `phone_number_id`) and `WhatsappRepository.upsertWhatsappConnection` (`pnpm --filter @app/api whatsapp:connect` verifies hotel & unique `phone_number_id`).
5. **Cross-tenant scheduled maintenance & cron discovery:** `CleanupRepository.executeCleanup` (daily retention job / `cleanup:run`) and `EmailRepository.findActiveHotelsForDailySummary` (worker startup & daily summary trigger discovery).
