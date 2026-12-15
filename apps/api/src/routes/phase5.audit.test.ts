import fs from "fs";
import path from "path";
import { describe, it, expect } from "vitest";
import { OrderStatus, OrderType, PaymentMethod, PaymentStatus, Role } from "@prisma/client";
import { isEventRelevantForRole } from "../events/roleFilter";
import type { OrderLiveEvent } from "../events/types";
import type { OrderWithRelations } from "../repositories/order.repository";
import { buildPushNotificationPayload } from "../push/i18n";
import { renderDailySummaryEmail, renderNewOrderEmail } from "../email/templates";
import { maskEmailAddress } from "../email/mailClient";
import { getDailySummaryJobId, getDailySummarySchedulerId } from "../queues/email.queue";
import { getOrderEventOutboundJobId } from "../queues/whatsappOutbound.queue";
import { logger } from "../utils/logger";

function makeSampleOrder(overrides: Partial<OrderWithRelations> = {}): OrderWithRelations {
  const now = new Date("2026-12-14T15:00:00.000Z");
  return {
    id: "00000000-0000-4000-8000-000000000901",
    restaurant_id: "00000000-0000-4000-8000-000000000001",
    customer_id: "cust-1",
    number: "1101",
    type: OrderType.delivery,
    status: OrderStatus.PENDING,
    payment_method: PaymentMethod.online,
    payment_status: PaymentStatus.pending_check,
    subtotal: 200000,
    delivery_fee: 15000,
    total: 215000,
    address: "Secret Villa 88, Clifton Block 2, Karachi",
    scheduled_for: null,
    created_at: now,
    updated_at: now,
    customer: {
      id: "cust-1",
      name: "Zainab Khan",
      phone: "+923339988776",
      language: "en",
      last_address: "Secret Villa 88, Clifton Block 2, Karachi",
    },
    items: [
      {
        id: "item-1",
        menu_item_id: "menu-1",
        name_snapshot: "Mutton Karahi",
        price_snapshot: 200000,
        qty: 1,
      },
    ],
    events: [],
    payment_proofs: [
      {
        id: "proof-1",
        storage_key: "rest-1/secret-receipt.png",
        status: "active",
        expired_at: null,
        created_at: now,
      },
    ],
    ...overrides,
  };
}

describe("Phase 5 Plan & Security Audit", () => {
  it("lists all required Phase 5 environment variables in .env.example files without secrets", () => {
    const apiEnvExample = fs.readFileSync(
      path.resolve(__dirname, "../../.env.example"),
      "utf8"
    );
    const webEnvExample = fs.readFileSync(
      path.resolve(__dirname, "../../../../apps/web/.env.example"),
      "utf8"
    );

    const requiredApiKeys = [
      "VAPID_PUBLIC_KEY",
      "VAPID_PRIVATE_KEY",
      "VAPID_SUBJECT",
      "SMTP_HOST",
      "SMTP_PORT",
      "SMTP_USER",
      "SMTP_PASSWORD",
      "MAIL_FROM",
      "APP_BASE_URL",
    ];
    for (const key of requiredApiKeys) {
      expect(apiEnvExample).toContain(`${key}=`);
    }

    expect(webEnvExample).toContain("NEXT_PUBLIC_VAPID_PUBLIC_KEY=");
    expect(webEnvExample).toContain("NEXT_PUBLIC_API_URL=");
  });

  it("redacts SMTP, VAPID private key, phone, and recipient fields in pino logger and mail masker", () => {
    const bindings = (logger as unknown as { bindings?: () => Record<string, unknown> }).bindings?.() ?? {};
    expect(bindings).toBeDefined();

    const loggerSource = fs.readFileSync(
      path.resolve(__dirname, "../utils/logger.ts"),
      "utf8"
    );
    expect(loggerSource).toContain('"VAPID_PRIVATE_KEY"');
    expect(loggerSource).toContain('"SMTP_PASSWORD"');
    expect(loggerSource).toContain('"recipient"');
    expect(loggerSource).toContain('"phone"');

    expect(maskEmailAddress("owner@grandcontinental.local")).toBe("o***@grandcontinental.local");
  });

  it("never exposes customer phone or address in Web Push or owner Email payloads across all languages", () => {
    const secretPhone = "+923339988776";
    const secretAddress = "Secret Villa 88, Clifton Block 2";

    for (const lang of ["en", "ar", "ur-Latn"] as const) {
      for (const pushType of ["order.created", "payment_proof.received"] as const) {
        const pushPayload = buildPushNotificationPayload({
          type: pushType,
          language: lang,
          hotelName: "Grand Continental",
          currency: "PKR",
          orderId: "ord-901",
          orderNumber: "1101",
          totalMinor: 215000,
        });
        const serialized = JSON.stringify(pushPayload);
        expect(serialized).not.toContain(secretPhone);
        expect(serialized).not.toContain(secretAddress);
        expect(serialized).not.toContain("Clifton");
      }

      const emailRendered = renderNewOrderEmail({
        language: lang,
        hotelName: "Grand Continental",
        currency: "PKR",
        orderId: "ord-901",
        orderNumber: "1101",
        customerName: "Zainab Khan",
        orderType: OrderType.delivery,
        paymentMethod: PaymentMethod.online,
        screenshotReceived: true,
        totalMinor: 215000,
        items: [{ name: "Mutton Karahi", qty: 1 }],
        appBaseUrl: "http://localhost:3000",
      });

      expect(emailRendered.html).toContain("http://localhost:3000/orders?order=ord-901");
      expect(emailRendered.text).toContain("http://localhost:3000/orders?order=ord-901");
      expect(emailRendered.html).not.toContain(secretPhone);
      expect(emailRendered.html).not.toContain(secretAddress);
      expect(emailRendered.text).not.toContain(secretPhone);
      expect(emailRendered.text).not.toContain(secretAddress);

      if (lang === "ar") {
        expect(emailRendered.html).toContain('dir="rtl"');
      } else {
        expect(emailRendered.html).toContain('dir="ltr"');
      }

      const summaryRendered = renderDailySummaryEmail({
        language: lang,
        hotelName: "Grand Continental",
        currency: "PKR",
        dateKey: "2026-12-14",
        ordersCount: 5,
        totalSalesMinor: 950000,
        averageOrderValueMinor: 190000,
        codCount: 3,
        codSalesMinor: 500000,
        onlineCount: 2,
        onlineSalesMinor: 450000,
        cancelledOrRejectedCount: 1,
        topItems: [{ name: "Mutton Karahi", qty: 4 }],
        appBaseUrl: "http://localhost:3000",
      });
      expect(summaryRendered.html).not.toContain(secretPhone);
      expect(summaryRendered.html).not.toContain(secretAddress);
    }
  });

  it("enforces deterministic idempotent jobIds for status notifications and daily summaries", () => {
    expect(getOrderEventOutboundJobId("evt-123")).toBe("wa-order-event-evt-123");
    expect(getDailySummaryJobId("rest-1", "2026-12-14")).toBe("daily-summary-rest-1-2026-12-14");
    expect(getDailySummarySchedulerId("rest-1")).toBe("daily-summary-cron-rest-1");
  });

  it("enforces roleFilter relevance strictly across owner, manager, chef, and rider", () => {
    const deliveryOrder = makeSampleOrder();
    const dineInOrder = makeSampleOrder({ type: OrderType.dine_in });

    const createdEvt: OrderLiveEvent = {
      type: "order.created",
      orderId: deliveryOrder.id,
      restaurantId: deliveryOrder.restaurant_id,
      status: OrderStatus.PENDING,
      paymentStatus: PaymentStatus.pending_check,
      statusChanged: true,
      timestamp: new Date().toISOString(),
      order: deliveryOrder,
    };
    const proofEvt: OrderLiveEvent = {
      ...createdEvt,
      type: "payment_proof.received",
      statusChanged: false,
    };
    const dineInReadyEvt: OrderLiveEvent = {
      type: "order.updated",
      orderId: dineInOrder.id,
      restaurantId: dineInOrder.restaurant_id,
      status: OrderStatus.READY,
      previousStatus: OrderStatus.PREPARING,
      paymentStatus: PaymentStatus.pending,
      statusChanged: true,
      timestamp: new Date().toISOString(),
      order: dineInOrder,
    };

    expect(isEventRelevantForRole(createdEvt, Role.owner)).toBe(true);
    expect(isEventRelevantForRole(proofEvt, Role.manager)).toBe(true);
    expect(isEventRelevantForRole(createdEvt, Role.chef)).toBe(false);
    expect(isEventRelevantForRole(proofEvt, Role.chef)).toBe(false);
    expect(isEventRelevantForRole(createdEvt, Role.rider)).toBe(false);
    expect(isEventRelevantForRole(proofEvt, Role.rider)).toBe(false);
    expect(isEventRelevantForRole(dineInReadyEvt, Role.rider)).toBe(false);
    expect(isEventRelevantForRole(dineInReadyEvt, Role.chef)).toBe(true);
  });

  it("verifies apps/web contains zero polling intervals (refetchInterval or setInterval)", () => {
    const webSrcDir = path.resolve(__dirname, "../../../../apps/web/src");
    const files: string[] = [];

    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.(ts|tsx)$/.test(entry.name)) files.push(full);
      }
    };
    walk(webSrcDir);

    const offending = files.filter((filePath) => {
      const content = fs.readFileSync(filePath, "utf8");
      return /\b(refetchInterval|setInterval)\b/.test(content);
    });

    expect(offending).toEqual([]);
  });
});
