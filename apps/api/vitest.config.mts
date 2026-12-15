import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
    exclude: ["dist/**", "node_modules/**"],
    environment: "node",
    fileParallelism: false,
    globalSetup: process.env.VITEST_UNIT_ONLY === "1" ? [] : ["src/test/globalSetup.ts"],
    env: {
      DATABASE_URL: "postgresql://whatsapp_app:whatsapp_app_dev@localhost:5432/whatsapp_orders_test?schema=public",
      DATABASE_MIGRATE_URL: "postgresql://postgres:postgres@localhost:5432/whatsapp_orders_test?schema=public",
      NODE_ENV: "test",
    },
  },
});
