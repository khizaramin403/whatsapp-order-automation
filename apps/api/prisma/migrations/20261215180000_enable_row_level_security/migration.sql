-- Step 6.5: PostgreSQL Row Level Security (RLS) defense-in-depth layer.
-- Enables & forces RLS on `restaurants` (matched by `id`) and all 15 tenant tables
-- containing `restaurant_id`. Policies fail closed when `app.restaurant_id` is unset or empty.

-- 1. Root tenant table (`restaurants` matched on `id`)
ALTER TABLE "restaurants" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "restaurants" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "tenant_isolation" ON "restaurants";
CREATE POLICY "tenant_isolation" ON "restaurants"
  AS PERMISSIVE
  FOR ALL
  TO PUBLIC
  USING (
    NULLIF(current_setting('app.restaurant_id', true), '') IS NOT NULL
    AND "id" = current_setting('app.restaurant_id', true)
  )
  WITH CHECK (
    NULLIF(current_setting('app.restaurant_id', true), '') IS NOT NULL
    AND "id" = current_setting('app.restaurant_id', true)
  );

-- 2. All tenant-scoped tables (matched on `restaurant_id`)
DO $$
DECLARE
  tbl TEXT;
  tenant_tables TEXT[] := ARRAY[
    'restaurant_whatsapp',
    'users',
    'refresh_tokens',
    'menu_categories',
    'menu_items',
    'menu_translations',
    'customers',
    'conversations',
    'messages',
    'orders',
    'order_items',
    'order_events',
    'payment_proofs',
    'push_subscriptions',
    'notification_settings'
  ];
BEGIN
  FOREACH tbl IN ARRAY tenant_tables LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY;', tbl);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY;', tbl);
    EXECUTE format('DROP POLICY IF EXISTS "tenant_isolation" ON %I;', tbl);
    EXECUTE format(
      'CREATE POLICY "tenant_isolation" ON %I
         AS PERMISSIVE
         FOR ALL
         TO PUBLIC
         USING (
           NULLIF(current_setting(''app.restaurant_id'', true), '''') IS NOT NULL
           AND "restaurant_id" = current_setting(''app.restaurant_id'', true)
         )
         WITH CHECK (
           NULLIF(current_setting(''app.restaurant_id'', true), '''') IS NOT NULL
           AND "restaurant_id" = current_setting(''app.restaurant_id'', true)
         );',
      tbl
    );
  END LOOP;
END
$$;

-- 3. Grant DML privileges (never ownership or BYPASSRLS) to non-owner app role when present
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'whatsapp_app') THEN
    EXECUTE 'GRANT USAGE ON SCHEMA public TO whatsapp_app';
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO whatsapp_app';
    EXECUTE 'GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO whatsapp_app';
  END IF;
END
$$;
