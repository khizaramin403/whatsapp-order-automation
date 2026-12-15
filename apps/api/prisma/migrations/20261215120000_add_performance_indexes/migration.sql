-- Step 6.2: Composite and partial indexes for hot multi-tenant queries
-- All indexes start with restaurant_id; existing Section 11.1 indexes are preserved.

-- 1. Order list per customer + findLatestNotReceivedOnlineOrder
CREATE INDEX "orders_rest_cust_created"
  ON "orders" ("restaurant_id", "customer_id", "created_at" DESC);

-- 2. Partial index for analytics aggregates (excludes cancelled & rejected orders)
CREATE INDEX "orders_rest_active_created"
  ON "orders" ("restaurant_id", "created_at" DESC)
  WHERE "status" NOT IN ('CANCELLED', 'REJECTED');

-- 3. Order timeline events per hotel + order ordered chronologically
CREATE INDEX "order_events_rest_order_created"
  ON "order_events" ("restaurant_id", "order_id", "created_at" ASC);

-- 4. Partial index for unread / unnotified order events per hotel
CREATE INDEX "order_events_rest_unnotified_created"
  ON "order_events" ("restaurant_id", "created_at" DESC)
  WHERE "customer_notified" IS NULL;

-- 5. Menu item listing sorted by sort_order ASC, created_at DESC per hotel
CREATE INDEX "menu_items_rest_sort"
  ON "menu_items" ("restaurant_id", "sort_order" ASC, "created_at" DESC);
