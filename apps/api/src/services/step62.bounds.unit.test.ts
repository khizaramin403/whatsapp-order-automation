import { describe, it, expect } from "vitest";
import { Role } from "@prisma/client";
import { DEFAULT_DB_CONNECTION_LIMIT, parseConnectionLimit } from "../config/prisma";
import { AnalyticsService, MAX_ANALYTICS_RANGE_DAYS } from "../services/analytics.service";
import type { AnalyticsRepository } from "../repositories/analytics.repository";
import { parsePagination } from "../utils/pagination";
import { assertSafeLoadDatabaseUrl } from "../scripts/seedLoad";

describe("Step 6.2 Guards: Pagination, Analytics Date Bounds, Pool Limit & Load Seed Safety", () => {
  it("parses connection_limit from DATABASE_URL or DB_CONNECTION_LIMIT override", () => {
    expect(parseConnectionLimit("postgresql://postgres:postgres@localhost:5432/db")).toBe(
      DEFAULT_DB_CONNECTION_LIMIT
    );
    expect(
      parseConnectionLimit("postgresql://postgres:postgres@localhost:5432/db?connection_limit=20")
    ).toBe(20);
    expect(
      parseConnectionLimit(
        "postgresql://postgres:postgres@localhost:5432/db?connection_limit=20",
        "8"
      )
    ).toBe(8);
    expect(
      parseConnectionLimit("postgresql://postgres:postgres@localhost:5432/db?connection_limit=500")
    ).toBe(100);
  });

  it("caps server-side pagination pageSize at 100 and defaults to 20", () => {
    expect(parsePagination({})).toEqual({ page: 1, pageSize: 20, skip: 0, take: 20 });
    expect(parsePagination({ page: 3, pageSize: 999 })).toEqual({
      page: 3,
      pageSize: 100,
      skip: 200,
      take: 100,
    });
  });

  it("enforces bounded date ranges (<= 90 days and dateFrom <= dateTo) on analytics queries", async () => {
    const fakeRepo = {
      getSummary: async (_restId: string, range: "today" | "7d" | "30d") => ({
        range,
        totalSales: 0,
        orderCount: 0,
        averageOrderValue: 0,
        codShare: 0,
        ordersPerHour: [],
        salesOverTime: [],
        paymentSplit: [],
        topItems: [],
      }),
    } as unknown as AnalyticsRepository;

    const svc = new AnalyticsService(fakeRepo);
    const owner = { userId: "u-1", restaurantId: "r-1", role: Role.owner };

    const now = new Date();
    const tooOld = new Date(now.getTime() - (MAX_ANALYTICS_RANGE_DAYS + 5) * 24 * 60 * 60 * 1000);

    await expect(svc.getSummary(owner, "today", tooOld, now)).rejects.toMatchObject({
      statusCode: 400,
      code: "VALIDATION_ERROR",
    });

    const tomorrow = new Date(now.getTime() + 24 * 60 * 60 * 1000);
    await expect(svc.getSummary(owner, "today", tomorrow, now)).rejects.toMatchObject({
      statusCode: 400,
      code: "VALIDATION_ERROR",
    });

    const withinBounds = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    await expect(svc.getSummary(owner, "30d", withinBounds, now)).resolves.toMatchObject({
      range: "30d",
    });
  });

  it("refuses db:seed-load unless DATABASE_URL points to local whatsapp_orders_load database", () => {
    expect(() =>
      assertSafeLoadDatabaseUrl("postgresql://postgres:postgres@localhost:5432/whatsapp_orders")
    ).toThrow(/whatsapp_orders_load/);

    expect(() =>
      assertSafeLoadDatabaseUrl("postgresql://postgres:postgres@prod.db.example.com:5432/whatsapp_orders_load")
    ).toThrow(/non-local host/);

    expect(
      assertSafeLoadDatabaseUrl(
        "postgresql://postgres:postgres@localhost:5432/whatsapp_orders_load?schema=public"
      ).dbName
    ).toBe("whatsapp_orders_load");
  });
});
