import pg from "pg";
import fs from "fs";
import path from "path";
import { execSync } from "child_process";

export default async function globalSetup() {
  const adminUrl = "postgresql://postgres:postgres@localhost:5432/postgres";
  const testDbName = "whatsapp_orders_test";
  const testDbUrl = `postgresql://postgres:postgres@localhost:5432/${testDbName}?schema=public`;

  // 1. Ensure test database exists on Docker Postgres
  const adminClient = new pg.Client({ connectionString: adminUrl });
  try {
    await adminClient.connect();
    const res = await adminClient.query(
      "SELECT 1 FROM pg_database WHERE datname = $1",
      [testDbName]
    );

    if (res.rowCount === 0) {
      await adminClient.query(`CREATE DATABASE ${testDbName}`);
      console.log(`[Test Setup] Created isolated database: ${testDbName}`);
    }
  } finally {
    await adminClient.end();
  }

  // 2. Connect to test database and check if tables exist
  const testClient = new pg.Client({ connectionString: testDbUrl });
  try {
    await testClient.connect();
    const tableCheck = await testClient.query(
      "SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'restaurants'"
    );

    if (tableCheck.rowCount === 0) {
      console.log(`[Test Setup] Applying migrations to ${testDbName}...`);
      const apiDir = path.resolve(__dirname, "../..");
      const m1Path = path.resolve(apiDir, "prisma/migrations/20261113204250_init/migration.sql");
      const m2Path = path.resolve(
        apiDir,
        "prisma/migrations/20261124105900_complete_phase3_schema/migration.sql"
      );
      const m3Path = path.resolve(
        apiDir,
        "prisma/migrations/20261211173121_add_customer_last_inbound_at/migration.sql"
      );
      const m4Path = path.resolve(
        apiDir,
        "prisma/migrations/20261214000000_add_notification_push_enabled/migration.sql"
      );
      const m5Path = path.resolve(
        apiDir,
        "prisma/migrations/20261214120000_add_order_event_customer_notified/migration.sql"
      );
      const m6Path = path.resolve(
        apiDir,
        "prisma/migrations/20261215000000_add_restaurant_slug_and_must_change_password/migration.sql"
      );
      const m7Path = path.resolve(
        apiDir,
        "prisma/migrations/20261215120000_add_performance_indexes/migration.sql"
      );
      const m8Path = path.resolve(
        apiDir,
        "prisma/migrations/20261215150000_add_retention_cleanup_fields/migration.sql"
      );
      const m9Path = path.resolve(
        apiDir,
        "prisma/migrations/20261215180000_enable_row_level_security/migration.sql"
      );

      const m1Sql = fs.readFileSync(m1Path, "utf-8");
      const m2Sql = fs.readFileSync(m2Path, "utf-8");
      const m3Sql = fs.readFileSync(m3Path, "utf-8");
      const m4Sql = fs.readFileSync(m4Path, "utf-8");
      const m5Sql = fs.readFileSync(m5Path, "utf-8");
      const m6Sql = fs.readFileSync(m6Path, "utf-8");
      const m7Sql = fs.readFileSync(m7Path, "utf-8");
      const m8Sql = fs.readFileSync(m8Path, "utf-8");
      const m9Sql = fs.readFileSync(m9Path, "utf-8");

      await testClient.query(m1Sql);
      await testClient.query(m2Sql);
      await testClient.query(m3Sql);
      await testClient.query(m4Sql);
      await testClient.query(m5Sql);
      await testClient.query(m6Sql);
      await testClient.query(m7Sql);
      await testClient.query(m8Sql);
      await testClient.query(m9Sql);

      const rolesSqlPath = path.resolve(apiDir, "../../docker/postgres/init-roles.sql");
      await testClient.query(fs.readFileSync(rolesSqlPath, "utf-8"));

      console.log(`[Test Setup] Migrations applied. Seeding base demo data into ${testDbName}...`);
      execSync("pnpm exec tsx prisma/seed.ts", {
        cwd: apiDir,
        env: {
          ...process.env,
          DATABASE_URL: testDbUrl,
          DATABASE_MIGRATE_URL: testDbUrl,
          NODE_ENV: "test",
        },
        stdio: "ignore",
      });
      console.log(`[Test Setup] Test database initialized and ready.`);
    } else {
      // Ensure incremental migrations are applied to an existing test database
      const colCheck = await testClient.query(
        "SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'customers' AND column_name = 'last_inbound_at'"
      );
      if (colCheck.rowCount === 0) {
        const apiDir = path.resolve(__dirname, "../..");
        const m3Path = path.resolve(
          apiDir,
          "prisma/migrations/20261211173121_add_customer_last_inbound_at/migration.sql"
        );
        const m3Sql = fs.readFileSync(m3Path, "utf-8");
        await testClient.query(m3Sql);
        console.log(`[Test Setup] Applied incremental migration for customers.last_inbound_at.`);
      }

      const pushColCheck = await testClient.query(
        "SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'notification_settings' AND column_name = 'push_enabled'"
      );
      if (pushColCheck.rowCount === 0) {
        const apiDir = path.resolve(__dirname, "../..");
        const m4Path = path.resolve(
          apiDir,
          "prisma/migrations/20261214000000_add_notification_push_enabled/migration.sql"
        );
        const m4Sql = fs.readFileSync(m4Path, "utf-8");
        await testClient.query(m4Sql);
        console.log(`[Test Setup] Applied incremental migration for notification_settings.push_enabled.`);
      }

      const eventColCheck = await testClient.query(
        "SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'order_events' AND column_name = 'customer_notified'"
      );
      if (eventColCheck.rowCount === 0) {
        const apiDir = path.resolve(__dirname, "../..");
        const m5Path = path.resolve(
          apiDir,
          "prisma/migrations/20261214120000_add_order_event_customer_notified/migration.sql"
        );
        const m5Sql = fs.readFileSync(m5Path, "utf-8");
        await testClient.query(m5Sql);
        console.log(`[Test Setup] Applied incremental migration for order_events.customer_notified.`);
      }

      const slugColCheck = await testClient.query(
        "SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'restaurants' AND column_name = 'slug'"
      );
      if (slugColCheck.rowCount === 0) {
        const apiDir = path.resolve(__dirname, "../..");
        const m6Path = path.resolve(
          apiDir,
          "prisma/migrations/20261215000000_add_restaurant_slug_and_must_change_password/migration.sql"
        );
        const m6Sql = fs.readFileSync(m6Path, "utf-8");
        await testClient.query(m6Sql);
        console.log(`[Test Setup] Applied incremental migration for restaurants.slug and users.must_change_password.`);
      }

      const perfIdxCheck = await testClient.query(
        "SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'orders_rest_cust_created'"
      );
      if (perfIdxCheck.rowCount === 0) {
        const apiDir = path.resolve(__dirname, "../..");
        const m7Path = path.resolve(
          apiDir,
          "prisma/migrations/20261215120000_add_performance_indexes/migration.sql"
        );
        const m7Sql = fs.readFileSync(m7Path, "utf-8");
        await testClient.query(m7Sql);
        console.log(`[Test Setup] Applied incremental migration for Step 6.2 performance indexes.`);
      }

      const retentionColCheck = await testClient.query(
        "SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'payment_proofs' AND column_name = 'status'"
      );
      if (retentionColCheck.rowCount === 0) {
        const apiDir = path.resolve(__dirname, "../..");
        const m8Path = path.resolve(
          apiDir,
          "prisma/migrations/20261215150000_add_retention_cleanup_fields/migration.sql"
        );
        const m8Sql = fs.readFileSync(m8Path, "utf-8");
        await testClient.query(m8Sql);
        console.log(`[Test Setup] Applied incremental migration for Step 6.3 retention fields.`);
      }

      const rlsCheck = await testClient.query(
        "SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'orders' AND policyname = 'tenant_isolation'"
      );
      if (rlsCheck.rowCount === 0) {
        const apiDir = path.resolve(__dirname, "../..");
        const m9Path = path.resolve(
          apiDir,
          "prisma/migrations/20261215180000_enable_row_level_security/migration.sql"
        );
        await testClient.query(fs.readFileSync(m9Path, "utf-8"));
        console.log(`[Test Setup] Applied incremental migration for Step 6.5 Row Level Security.`);
      }

      const rolesSqlPath = path.resolve(__dirname, "../../../../docker/postgres/init-roles.sql");
      await testClient.query(fs.readFileSync(rolesSqlPath, "utf-8"));
    }

    // 3. Ensure Multi-tenant fixtures for Hotel A & Hotel B exist
    const fixtureCheck = await testClient.query(
      "SELECT 1 FROM restaurants WHERE id = $1",
      ["11111111-1111-4000-8000-000000000001"]
    );

    if (fixtureCheck.rowCount === 0) {
      console.log(`[Test Setup] Seeding Multi-tenant test fixtures (Hotel A & Hotel B)...`);
      // Run multi-tenant fixture setup
      process.env.DATABASE_MIGRATE_URL = testDbUrl;
      const { setupMultiTenantFixture } = await import("./multiTenantFixture");
      await setupMultiTenantFixture();
    }
  } finally {
    await testClient.end();
  }

  // Return teardown function executed after all test files finish
  return async () => {
    try {
      process.env.DATABASE_MIGRATE_URL = testDbUrl;
      const { teardownMultiTenantFixture } = await import("./multiTenantFixture");
      const { closePrisma } = await import("../config/prisma");
      await teardownMultiTenantFixture();
      await closePrisma();
    } catch {
      // Ignore cleanup error on shutdown
    }
  };
}
