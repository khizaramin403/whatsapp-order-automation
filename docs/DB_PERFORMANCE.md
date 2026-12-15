# Database Performance & Index Audit (Step 6.2)

Benchmark date: 2026-12-15  
Database: PostgreSQL 16 (`whatsapp_postgres` Docker container, local `whatsapp_orders_load` database)  
Dataset seeded by `pnpm --filter @app/api db:seed-load`:
- **50** hotels (`restaurants`)
- **15,000** customers (300 per hotel)
- **1,000,000** orders (~20,000 per hotel average, spread across 12 months)
- **2,000,000** `order_items`
- **1,888,910** `order_events`
- **333,315** `payment_proofs`

---

## 1. Hot Queries: Before vs After `EXPLAIN (ANALYZE, BUFFERS)`

All measurements were captured via `pnpm --filter @app/api db:explain` (`EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT)`) against `whatsapp_orders_load`.

| Hot Query | Before (ms) | After (ms) | Index Used (After) | Plan Improvement |
|---|---:|---:|---|---|
| 1. Order list by status & date | 1.215 | 0.067 | `orders_rest_status_created` | Direct index scan; 20 rows, 24 shared buffers |
| 2. Order list per customer | 32.249 | 0.145 | `orders_rest_cust_created` *(added)* | Replaced Bitmap Scan (20,432 rows filtered + Sort) with direct Index Scan (**222x faster**) |
| 3. Today's orders | 0.104 | 0.044 | `orders_rest_created` | Direct index scan; 17 shared buffers |
| 4a. Analytics: sales & order count (30d) | 5.946 | 7.705 | `orders_rest_active_created` *(added, partial)* | Eliminated filtering 4,555 `CANCELLED`/`REJECTED` rows; 0 rows removed by filter |
| 4b. Analytics: top 5 items (30d) | 439.122 | 49.284 | `order_items_restaurant_id_idx` + `orders_rest_active_created` | Eliminated Parallel Seq Scan across all 2,000,000 `order_items` rows (**8.9x faster**; buffers 53,343 → 3,833) |
| 5. Menu list (items + translations) | 0.271 | 0.143 | `menu_items_rest_sort` *(added)* + unique translation index | Uses tenant-scoped sort index + unique translation index |
| 6. Customer lookup by phone | 0.031 | 0.030 | `customers_rest_phone` | Direct unique index lookup |
| 7a. Order events timeline by order | 0.106 | 0.035 | `order_events_rest_order_created` *(added)* | Eliminated `Filter: restaurant_id` and `Sort` |
| 7b. Unread / unnotified order events | 20.689 | 0.148 | `order_events_rest_unnotified_created` *(added, partial)* | Eliminated scanning/filtering 35,717 notified rows + `Sort` (**140x faster**) |
| 8. Daily summary query (1 day orders + items) | 10.492 | 4.995 | `orders_rest_created` + `order_items_order_id_idx` | Nested Loop index lookups; 0 Seq Scans |

Every hot query uses an index and executes under **50 ms** on 1,000,000 orders.

---

## 2. Indexes: Section 11.1 Audit & Migration Changes

### Existing Section 11.1 Indexes (all kept, none removed)
- `orders_rest_status_created` on `orders (restaurant_id, status, created_at DESC)` — used by status/date order board queries.
- `orders_rest_created` on `orders (restaurant_id, created_at DESC)` — used by today's orders and daily summary queries.
- `customers_rest_phone` (unique) on `customers (restaurant_id, phone)` — used by inbound webhook & bot customer lookups.
- `messages_wa_id` (unique) on `messages (wa_message_id)` — used for webhook duplicate detection.
- `messages_rest_created` on `messages (restaurant_id, created_at DESC)` — used for message history and retention cleanup.
- `menu_items_rest_cat` on `menu_items (restaurant_id, category_id)` — used when filtering menu items by category.

### Added Indexes (`20261215120000_add_performance_indexes`)
All new indexes start with `restaurant_id` and were verified in `EXPLAIN (ANALYZE, BUFFERS)`:
1. `orders_rest_cust_created` on `orders (restaurant_id, customer_id, created_at DESC)` — speeds up per-customer order history and `OrderRepository.findLatestNotReceivedOnlineOrder`.
2. `orders_rest_active_created` (partial) on `orders (restaurant_id, created_at DESC) WHERE status NOT IN ('CANCELLED', 'REJECTED')` — speeds up active-order analytics (`salesAgg`, `salesOverTime`, `topItems`).
3. `order_events_rest_order_created` on `order_events (restaurant_id, order_id, created_at ASC)` — returns an order's timeline in order without a sort step.
4. `order_events_rest_unnotified_created` (partial) on `order_events (restaurant_id, created_at DESC) WHERE customer_notified IS NULL` — accelerates pending notification / unread event scans.
5. `menu_items_rest_sort` on `menu_items (restaurant_id, sort_order ASC, created_at DESC)` — matches `MenuRepository.findItems` default sort order.

In addition, `AnalyticsRepository.getSummary` (`topItems` query) was updated to include `AND oi.restaurant_id = ${restaurantId}` so PostgreSQL uses `order_items_restaurant_id_idx` instead of a full-table Parallel Seq Scan on `order_items`.

---

## 3. Server-Side Pagination & Analytics Bounds

- **List endpoints:** `GET /api/v1/orders`, `GET /api/v1/menu/items`, `GET /api/v1/team`, and `GET /api/v1/admin/restaurants` all use `parsePagination()` (`apps/api/src/utils/pagination.ts`), which defaults to `pageSize = 20` and enforces a hard cap of `pageSize <= 100`.
- **Analytics bounds:** `AnalyticsService.getSummary()` (`apps/api/src/services/analytics.service.ts`) enforces `dateFrom <= dateTo` and caps any custom or preset query window at **`MAX_ANALYTICS_RANGE_DAYS = 90`** days.

---

## 4. Connection Pool (`connection_limit`) & PgBouncer

`apps/api/src/config/prisma.ts` uses `parseConnectionLimit(env.DATABASE_URL, process.env.DB_CONNECTION_LIMIT)` to pass `max` directly to `pg.Pool` (which backs `@prisma/adapter-pg`), honoring `?connection_limit=` in `DATABASE_URL`.

| Process | Recommended `connection_limit` | Reason |
|---|---:|---|
| **API (`apps/api`)** | `10` (or `5`–`10` per instance) | Fast short-lived HTTP queries; leaves headroom when running multiple API replicas against free-tier Postgres limits (typically 20–100 max connections). |
| **Worker (`apps/api/src/worker.ts`)** | `5` (set via `?connection_limit=5` or `DB_CONNECTION_LIMIT=5`) | Concurrency is bounded (`whatsapp` inbound 10, `push` 5, `email` 5) and most steps are Redis/HTTP-bound rather than long SQL transactions. |

**PgBouncer (later scaling option):** PgBouncer sits between the API/worker processes and PostgreSQL as a lightweight transaction-mode connection pooler, multiplexing hundreds of application connections onto a small pool of database connections. It is **not** installed yet; adopt it later when horizontal scaling (multiple API/worker instances) exceeds managed Postgres direct connection limits (disable prepared statements / use Prisma transaction-pooler guidelines if using transaction mode).

---

## 5. How to Re-run Locally

```powershell
$env:DATABASE_URL="postgresql://postgres:postgres@localhost:5432/whatsapp_orders_load?schema=public"
pnpm --filter @app/api db:seed-load
pnpm --filter @app/api db:explain
```
