import { describe, it, expect } from "vitest";
import { OrderStatus, PaymentMethod } from "@prisma/client";
import {
  buildDemoOrderSpecs,
  DEMO_CATEGORIES,
  DEMO_CUSTOMERS,
  DEMO_ITEMS,
} from "./demoMenuData";
import {
  buildDemoReceiptPng,
  DEMO_HOTEL_SLUG,
  getHotelTodayStart,
  isFakeDemoPhone,
  resetTodayDemoOrders,
} from "./demoHotel";

describe("Step 7.4: Demo hotel data & script safety guards (unit)", () => {
  it("provides 8 categories and 35 realistic Pakistani items in en, ar, and ur-Latn without external images", () => {
    expect(DEMO_CATEGORIES).toHaveLength(8);
    expect(DEMO_ITEMS).toHaveLength(35);

    const categoryKeys = new Set(DEMO_CATEGORIES.map((c) => c.key));
    for (const cat of DEMO_CATEGORIES) {
      for (const lang of ["en", "ar", "ur-Latn"] as const) {
        expect(cat.translations[lang].name.trim().length).toBeGreaterThan(0);
        expect(cat.translations[lang].desc.trim().length).toBeGreaterThan(0);
        expect(cat.translations[lang].aliases.length).toBeGreaterThan(0);
      }
    }

    let zingerFound = false;
    for (const item of DEMO_ITEMS) {
      expect(categoryKeys.has(item.categoryKey)).toBe(true);
      expect(item.price).toBeGreaterThan(0);
      expect("image_url" in item).toBe(false);

      for (const lang of ["en", "ar", "ur-Latn"] as const) {
        const tr = item.translations[lang];
        expect(tr.name.trim().length).toBeGreaterThan(0);
        expect(tr.desc.trim().length).toBeGreaterThan(0);
        expect(tr.aliases.length).toBeGreaterThan(0);
      }

      if (
        item.translations.en.aliases.includes("zinger") &&
        item.translations["ur-Latn"].aliases.includes("zinger burger")
      ) {
        zingerFound = true;
      }
    }

    expect(zingerFound).toBe(true);
  });

  it("uses only obviously fake reserved +000555xxxx phone numbers for demo customers", () => {
    expect(DEMO_CUSTOMERS.length).toBeGreaterThanOrEqual(10);

    for (const customer of DEMO_CUSTOMERS) {
      expect(isFakeDemoPhone(customer.phone)).toBe(true);
      expect(customer.phone.startsWith("+000555")).toBe(true);
    }

    // Confirm real-looking phone numbers fail the fake-number check
    expect(isFakeDemoPhone("+923001234567")).toBe(false);
    expect(isFakeDemoPhone("+14155551234")).toBe(false);
    expect(isFakeDemoPhone("+447700900123")).toBe(false);
  });

  it("generates ~60 sample orders across the last 14 days covering all statuses and payment types", () => {
    const specs = buildDemoOrderSpecs();
    expect(specs.length).toBe(60);

    const maxDaysAgo = Math.max(...specs.map((s) => s.daysAgo));
    const minDaysAgo = Math.min(...specs.map((s) => s.daysAgo));
    expect(minDaysAgo).toBe(0);
    expect(maxDaysAgo).toBe(13);

    const statuses = new Set(specs.map((s) => s.status));
    for (const requiredStatus of [
      OrderStatus.PENDING,
      OrderStatus.ACCEPTED,
      OrderStatus.PREPARING,
      OrderStatus.READY,
      OrderStatus.OUT_FOR_DELIVERY,
      OrderStatus.DELIVERED,
      OrderStatus.COMPLETED,
      OrderStatus.CANCELLED,
      OrderStatus.REJECTED,
    ]) {
      expect(statuses.has(requiredStatus)).toBe(true);
    }

    expect(specs.some((s) => s.payment_method === PaymentMethod.cod)).toBe(true);
    expect(specs.some((s) => s.payment_method === PaymentMethod.online)).toBe(true);
    expect(specs.some((s) => s.hasProof)).toBe(true);

    const uniqueNumbers = new Set(specs.map((s) => s.num));
    expect(uniqueNumbers.size).toBe(specs.length);
  });

  it("generates a valid local PNG placeholder receipt buffer", () => {
    const png = buildDemoReceiptPng();
    expect(png.length).toBeGreaterThan(200);
    expect(png.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))).toBe(true);
  });

  it("computes hotel midnight start accurately in Asia/Karachi", () => {
    // 2026-12-17 01:30 +05:00 == 2026-12-16 20:30 UTC -> local midnight is 2026-12-16 19:00 UTC
    const now = new Date("2026-12-16T20:30:00.000Z");
    const todayStart = getHotelTodayStart("Asia/Karachi", now);
    expect(todayStart.toISOString()).toBe("2026-12-16T19:00:00.000Z");
  });

  it("refuses demo:reset-today for any non-demo hotel slug", async () => {
    await expect(
      resetTodayDemoOrders({ targetSlug: "grand-continental-hotel-suites" })
    ).rejects.toThrow(/Refusing to reset orders/);

    await expect(resetTodayDemoOrders({ targetSlug: "real-client-hotel" })).rejects.toThrow(
      new RegExp(DEMO_HOTEL_SLUG)
    );
  });
});
