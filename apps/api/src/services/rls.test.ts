import crypto from "crypto";
import { OrderStatus, OrderType, PaymentMethod, PaymentStatus } from "@prisma/client";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma, systemPrisma } from "../config/prisma";
import { runWithTenant } from "../config/tenantContext";
import { orderRepository } from "../repositories/order.repository";
import { FIXTURE_HOTEL_A, FIXTURE_HOTEL_B } from "../test/multiTenantFixture";

describe("Step 6.5: PostgreSQL Row Level Security (RLS) Defense-in-Depth", () => {
  let orderBItemId: string | null = null;
  let extraOrderAId: string | null = null;

  beforeAll(async () => {
    const orderA = await systemPrisma.order.create({
      data: {
        restaurant_id: FIXTURE_HOTEL_A.id,
        customer_id: FIXTURE_HOTEL_A.customer.id,
        number: `RLS-A-${Date.now()}`,
        type: OrderType.delivery,
        status: OrderStatus.PENDING,
        payment_method: PaymentMethod.cod,
        payment_status: PaymentStatus.pending,
        subtotal: 45000,
        delivery_fee: 15000,
        total: 60000,
        items: {
          create: {
            restaurant_id: FIXTURE_HOTEL_A.id,
            menu_item_id: FIXTURE_HOTEL_A.item.id,
            name_snapshot: "Alpha Soup",
            price_snapshot: 45000,
            qty: 1,
          },
        },
        events: {
          create: {
            restaurant_id: FIXTURE_HOTEL_A.id,
            status: OrderStatus.PENDING,
          },
        },
      },
    });
    extraOrderAId = orderA.id;

    // Ensure Hotel B has an order_item row to test child-table isolation
    const existingBItem = await systemPrisma.orderItem.findFirst({
      where: { restaurant_id: FIXTURE_HOTEL_B.id },
      select: { id: true },
    });
    if (existingBItem) {
      orderBItemId = existingBItem.id;
    } else {
      const createdBItem = await systemPrisma.orderItem.create({
        data: {
          restaurant_id: FIXTURE_HOTEL_B.id,
          order_id: FIXTURE_HOTEL_B.order.id,
          menu_item_id: FIXTURE_HOTEL_B.item.id,
          name_snapshot: FIXTURE_HOTEL_B.item.name,
          price_snapshot: FIXTURE_HOTEL_B.item.price,
          qty: 1,
        },
      });
      orderBItemId = createdBItem.id;
    }
  });

  afterAll(async () => {
    if (extraOrderAId) {
      await systemPrisma.orderEvent.deleteMany({ where: { order_id: extraOrderAId } });
      await systemPrisma.orderItem.deleteMany({ where: { order_id: extraOrderAId } });
      await systemPrisma.order.deleteMany({ where: { id: extraOrderAId } });
    }
  });

  it("connects app client as non-owner NOBYPASSRLS role and enforces FORCE RLS on all tenant tables", async () => {
    const roleRows = await prisma.$queryRaw<
      Array<{ current_user: string; rolsuper: boolean; rolbypassrls: boolean }>
    >`
      SELECT CURRENT_USER::text AS current_user, r.rolsuper, r.rolbypassrls
      FROM pg_roles r
      WHERE r.rolname = CURRENT_USER
    `;
    expect(roleRows).toHaveLength(1);
    expect(roleRows[0].rolsuper).toBe(false);
    expect(roleRows[0].rolbypassrls).toBe(false);

    const rlsTables = await systemPrisma.$queryRaw<
      Array<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>
    >`
      SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'
        AND c.relkind = 'r'
        AND c.relname <> '_prisma_migrations'
      ORDER BY c.relname
    `;
    expect(rlsTables.length).toBeGreaterThanOrEqual(16);
    for (const tbl of rlsTables) {
      expect(tbl.relrowsecurity, `${tbl.relname} must enable RLS`).toBe(true);
      expect(tbl.relforcerowsecurity, `${tbl.relname} must FORCE RLS`).toBe(true);
    }
  });

  it("fails closed: raw SQL and Prisma queries without tenant setting return zero rows and reject writes", async () => {
    const rawOrders = await prisma.$queryRaw<Array<{ id: string }>>`SELECT id FROM orders`;
    const rawOrderItems = await prisma.$queryRaw<Array<{ id: string }>>`SELECT id FROM order_items`;
    const rawOrderEvents = await prisma.$queryRaw<Array<{ id: string }>>`SELECT id FROM order_events`;
    const rawCustomers = await prisma.$queryRaw<Array<{ id: string }>>`SELECT id FROM customers`;
    const rawRestaurants = await prisma.$queryRaw<Array<{ id: string }>>`SELECT id FROM restaurants`;
    const rawUsers = await prisma.$queryRaw<Array<{ id: string }>>`SELECT id FROM users`;

    expect(rawOrders).toHaveLength(0);
    expect(rawOrderItems).toHaveLength(0);
    expect(rawOrderEvents).toHaveLength(0);
    expect(rawCustomers).toHaveLength(0);
    expect(rawRestaurants).toHaveLength(0);
    expect(rawUsers).toHaveLength(0);

    // Even Prisma ORM queries or repository queries without tenant context return zero rows
    const ormOrders = await prisma.order.findMany();
    expect(ormOrders).toHaveLength(0);

    const [repoOrders, repoTotal] = await orderRepository.findMany(FIXTURE_HOTEL_A.id, {}, { skip: 0, take: 20 });
    expect(repoOrders).toHaveLength(0);
    expect(repoTotal).toBe(0);

    // Writing without app.restaurant_id fails closed at Postgres RLS policy check
    await expect(
      prisma.customer.create({
        data: {
          restaurant_id: FIXTURE_HOTEL_A.id,
          phone: `+92300${crypto.randomInt(1000000, 9999999)}`,
          name: "Should Fail Closed",
          language: "en",
        },
      })
    ).rejects.toThrow(/row-level security/i);
  });

  it("isolates Hotel A from Hotel B even if code forgets WHERE filters or passes wrong restaurant_id", async () => {
    await runWithTenant(FIXTURE_HOTEL_A.id, async () => {
      // Unfiltered raw SELECTs return ONLY Hotel A rows — never Hotel B
      const orders = await prisma.$queryRaw<Array<{ id: string; restaurant_id: string }>>`
        SELECT id, restaurant_id FROM orders
      `;
      expect(orders.length).toBeGreaterThanOrEqual(1);
      expect(orders.every((o) => o.restaurant_id === FIXTURE_HOTEL_A.id)).toBe(true);
      expect(orders.some((o) => o.id === FIXTURE_HOTEL_B.order.id)).toBe(false);

      const items = await prisma.$queryRaw<Array<{ id: string; restaurant_id: string }>>`
        SELECT id, restaurant_id FROM order_items
      `;
      expect(items.length).toBeGreaterThanOrEqual(1);
      expect(items.every((i) => i.restaurant_id === FIXTURE_HOTEL_A.id)).toBe(true);
      if (orderBItemId) {
        expect(items.some((i) => i.id === orderBItemId)).toBe(false);
      }

      const restaurants = await prisma.$queryRaw<Array<{ id: string }>>`SELECT id FROM restaurants`;
      expect(restaurants).toEqual([{ id: FIXTURE_HOTEL_A.id }]);

      // Explicitly querying Hotel B inside Hotel A's RLS context STILL returns zero rows
      const forgedRawB = await prisma.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM orders WHERE restaurant_id = ${FIXTURE_HOTEL_B.id}
      `;
      expect(forgedRawB).toHaveLength(0);

      const forgedOrmB = await prisma.order.findMany({
        where: { restaurant_id: FIXTURE_HOTEL_B.id },
      });
      expect(forgedOrmB).toHaveLength(0);

      // Even if a buggy caller passes Hotel B ID into OrderRepository while Hotel A JWT context is active
      const [buggyRepoOrders, buggyTotal] = await orderRepository.findMany(
        FIXTURE_HOTEL_B.id,
        {},
        { skip: 0, take: 20 }
      );
      expect(buggyRepoOrders).toHaveLength(0);
      expect(buggyTotal).toBe(0);

      // Inside a transaction, switching tenant context throws immediately
      expect(() => runWithTenant(FIXTURE_HOTEL_B.id, () => undefined)).toThrow(
        /Cross-tenant context switch/i
      );
    });

    // Pool safety: after Hotel A context finishes, another query on the pool fails closed (0 rows)
    const afterPoolReuse = await prisma.$queryRaw<Array<{ id: string }>>`SELECT id FROM orders`;
    expect(afterPoolReuse).toHaveLength(0);
  });

  it("blocks inserting, updating, or deleting Hotel B rows while app.restaurant_id is set to Hotel A", async () => {
    await runWithTenant(FIXTURE_HOTEL_A.id, async () => {
      // Inserting a customer for Hotel B while set to Hotel A fails RLS WITH CHECK
      await expect(
        prisma.customer.create({
          data: {
            restaurant_id: FIXTURE_HOTEL_B.id,
            phone: `+92301${crypto.randomInt(1000000, 9999999)}`,
            name: "Cross Tenant Insert",
            language: "en",
          },
        })
      ).rejects.toThrow(/row-level security/i);

      // Inserting a child order_item tagged with Hotel B while set to Hotel A fails RLS WITH CHECK
      await expect(
        prisma.orderItem.create({
          data: {
            restaurant_id: FIXTURE_HOTEL_B.id,
            order_id: FIXTURE_HOTEL_B.order.id,
            menu_item_id: FIXTURE_HOTEL_B.item.id,
            name_snapshot: "Illegal Item",
            price_snapshot: 1000,
            qty: 1,
          },
        })
      ).rejects.toThrow(/row-level security/i);

      // Attempting update/delete on Hotel B rows affects 0 rows
      const updated = await prisma.order.updateMany({
        where: { id: FIXTURE_HOTEL_B.order.id },
        data: { address: "Tampered" },
      });
      expect(updated.count).toBe(0);

      const deleted = await prisma.order.deleteMany({
        where: { id: FIXTURE_HOTEL_B.order.id },
      });
      expect(deleted.count).toBe(0);
    });

    // Verify Hotel B order remained completely untouched
    const hotelBOrder = await systemPrisma.order.findUnique({
      where: { id: FIXTURE_HOTEL_B.order.id },
      select: { id: true, address: true },
    });
    expect(hotelBOrder?.id).toBe(FIXTURE_HOTEL_B.order.id);
    expect(hotelBOrder?.address).not.toBe("Tampered");
  });
});
