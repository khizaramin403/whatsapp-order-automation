import { describe, it, expect, afterAll } from "vitest";
import { systemPrisma } from "../config/prisma";
import {
  createOrResetDemoHotel,
  DEMO_HOTEL_SLUG,
  isFakeDemoPhone,
  resetTodayDemoOrders,
} from "./demoHotel";

describe("Step 7.4: Demo hotel DB integration (idempotency & reset-today)", () => {
  const createdOtherSlug = `other-hotel-${Date.now()}`;
  let otherRestaurantId: string | null = null;

  afterAll(async () => {
    if (otherRestaurantId) {
      await systemPrisma.restaurant.deleteMany({ where: { id: otherRestaurantId } });
    }
    const demo = await systemPrisma.restaurant.findUnique({
      where: { slug: DEMO_HOTEL_SLUG },
      select: { id: true },
    });
    if (demo) {
      await systemPrisma.$transaction(async (tx) => {
        await tx.paymentProof.deleteMany({ where: { restaurant_id: demo.id } });
        await tx.orderEvent.deleteMany({ where: { restaurant_id: demo.id } });
        await tx.orderItem.deleteMany({ where: { restaurant_id: demo.id } });
        await tx.order.deleteMany({ where: { restaurant_id: demo.id } });
        await tx.customer.deleteMany({ where: { restaurant_id: demo.id } });
        await tx.menuTranslation.deleteMany({ where: { restaurant_id: demo.id } });
        await tx.menuItem.deleteMany({ where: { restaurant_id: demo.id } });
        await tx.menuCategory.deleteMany({ where: { restaurant_id: demo.id } });
        await tx.notificationSetting.deleteMany({ where: { restaurant_id: demo.id } });
        await tx.user.deleteMany({ where: { restaurant_id: demo.id } });
        await tx.restaurant.delete({ where: { id: demo.id } });
      });
    }
  });

  it("creates and idempotently resets ONLY demo-restaurant without touching other hotels", async () => {
    const other = await systemPrisma.restaurant.create({
      data: {
        name: "Untouched Client Hotel",
        slug: createdOtherSlug,
        currency: "PKR",
        timezone: "Asia/Karachi",
      },
    });
    otherRestaurantId = other.id;

    const first = await createOrResetDemoHotel("Demo Restaurant");
    expect(first.slug).toBe(DEMO_HOTEL_SLUG);
    expect(first.categoriesCount).toBe(8);
    expect(first.itemsCount).toBe(35);
    expect(first.ordersCount).toBe(60);
    expect(first.credentials.map((c) => c.role)).toEqual(["owner", "manager", "chef", "rider"]);

    // Second run with custom name resets idempotently without duplicating or touching other hotels
    const second = await createOrResetDemoHotel("Demo Spice Hotel");
    expect(second.name).toBe("Demo Spice Hotel");
    expect(second.slug).toBe(DEMO_HOTEL_SLUG);
    expect(second.restaurantId).not.toBe(first.restaurantId);

    const demoHotelsCount = await systemPrisma.restaurant.count({
      where: { slug: DEMO_HOTEL_SLUG },
    });
    expect(demoHotelsCount).toBe(1);

    const untouched = await systemPrisma.restaurant.findUnique({
      where: { id: other.id },
    });
    expect(untouched?.name).toBe("Untouched Client Hotel");

    // Verify all persisted customers for demo hotel use fake +000555xxxx phone numbers
    const persistedCustomers = await systemPrisma.customer.findMany({
      where: { restaurant_id: second.restaurantId },
      select: { phone: true },
    });
    expect(persistedCustomers.length).toBeGreaterThanOrEqual(10);
    for (const c of persistedCustomers) {
      expect(isFakeDemoPhone(c.phone)).toBe(true);
    }

    // demo:reset-today refuses other hotel slug
    await expect(resetTodayDemoOrders({ targetSlug: createdOtherSlug })).rejects.toThrow(
      /Refusing to reset orders/
    );

    // demo:reset-today deletes ONLY today's orders and keeps the 52 historical orders
    const resetRes = await resetTodayDemoOrders({ targetSlug: DEMO_HOTEL_SLUG });
    expect(resetRes.deletedOrdersCount).toBe(8);
    expect(resetRes.remainingOrdersCount).toBe(52);
  });
});
