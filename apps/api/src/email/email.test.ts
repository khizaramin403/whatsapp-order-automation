import { describe, it, expect, afterAll, afterEach, vi } from "vitest";
import { UnrecoverableError, type Queue } from "bullmq";
import { OrderStatus, OrderType, PaymentMethod } from "@prisma/client";
import { systemPrisma as prisma } from "../config/prisma";
import { EMAIL_CATALOGS } from "./i18n";
import { isPermanentSmtpError, type IMailClient, type SendMailInput } from "./mailClient";
import { renderDailySummaryEmail, renderNewOrderEmail } from "./templates";
import { getDateKeyInTimezone, getUtcRangeForLocalDate } from "./timezoneDate";
import {
  enqueueDailySummaryEmail,
  enqueueNewOrderEmailIfEnabled,
  getDailySummaryJobId,
  type EmailJobData,
} from "../queues/email.queue";
import { processEmailJob } from "../queues/email.worker";
import { OrderService } from "../services/order.service";
import { FIXTURE_HOTEL_A } from "../test/multiTenantFixture";

function collectNestedKeys(obj: Record<string, unknown>, prefix = ""): string[] {
  return Object.entries(obj).flatMap(([key, value]) => {
    const full = prefix ? `${prefix}.${key}` : key;
    if (value && typeof value === "object" && !Array.isArray(value)) {
      return collectNestedKeys(value as Record<string, unknown>, full);
    }
    return [full];
  });
}

describe("Owner Emails (Step 5.4)", () => {
  const createdOrderIds: string[] = [];

  afterEach(async () => {
    await prisma.notificationSetting.deleteMany({
      where: { restaurant_id: FIXTURE_HOTEL_A.id },
    });
    await prisma.restaurant.update({
      where: { id: FIXTURE_HOTEL_A.id },
      data: {
        email_notifications: true,
        daily_summary_email: false,
        notification_email: null,
      },
    });
    await prisma.user.update({
      where: { id: FIXTURE_HOTEL_A.users.owner.id },
      data: { language: "en" },
    });
  });

  afterAll(async () => {
    if (createdOrderIds.length > 0) {
      await prisma.orderEvent.deleteMany({ where: { order_id: { in: createdOrderIds } } });
      await prisma.orderItem.deleteMany({ where: { order_id: { in: createdOrderIds } } });
      await prisma.paymentProof.deleteMany({ where: { order_id: { in: createdOrderIds } } });
      await prisma.order.deleteMany({ where: { id: { in: createdOrderIds } } });
    }
  });

  it("keeps identical nested keys across en, ar, and ur-Latn email catalogs", () => {
    const enKeys = collectNestedKeys(EMAIL_CATALOGS.en as unknown as Record<string, unknown>).sort();
    const arKeys = collectNestedKeys(EMAIL_CATALOGS.ar as unknown as Record<string, unknown>).sort();
    const urKeys = collectNestedKeys(EMAIL_CATALOGS["ur-Latn"] as unknown as Record<string, unknown>).sort();

    expect(arKeys).toEqual(enKeys);
    expect(urKeys).toEqual(enKeys);
  });

  it("renders Arabic RTL and English/Roman Urdu LTR templates with DESIGN.md colors and no PII", () => {
    const arEmail = renderNewOrderEmail({
      language: "ar",
      hotelName: "Grand Hotel",
      currency: "PKR",
      orderId: "ord-45",
      orderNumber: "45",
      customerName: "Ali Raza",
      orderType: OrderType.delivery,
      paymentMethod: PaymentMethod.online,
      screenshotReceived: true,
      totalMinor: 180000,
      items: [{ name: "Chicken Biryani", qty: 2 }],
      appBaseUrl: "http://localhost:3000",
    });

    expect(arEmail.subject).toBe("طلب جديد #45");
    expect(arEmail.html).toContain('lang="ar" dir="rtl"');
    expect(arEmail.html).toContain("#10202D");
    expect(arEmail.html).toContain("#F7F7F7");
    expect(arEmail.html).toContain("#C7A667");
    expect(arEmail.html).toContain("http://localhost:3000/orders?order=ord-45");
    expect(arEmail.text).toContain("http://localhost:3000/orders?order=ord-45");

    const enEmail = renderNewOrderEmail({
      language: "en",
      hotelName: "Grand Hotel",
      currency: "PKR",
      orderId: "ord-45",
      orderNumber: "45",
      customerName: "Ali Raza",
      orderType: OrderType.dine_in,
      paymentMethod: PaymentMethod.cod,
      screenshotReceived: false,
      totalMinor: 95000,
      items: [{ name: "Zinger Burger", qty: 1 }],
      appBaseUrl: "http://localhost:3000/",
    });

    expect(enEmail.subject).toBe("New order #45");
    expect(enEmail.html).toContain('lang="en" dir="ltr"');
    expect(enEmail.html).toContain("http://localhost:3000/orders?order=ord-45");

    const arSummary = renderDailySummaryEmail({
      language: "ar",
      hotelName: "Grand Hotel",
      currency: "PKR",
      dateKey: "2026-12-14",
      ordersCount: 5,
      totalSalesMinor: 250000,
      averageOrderValueMinor: 50000,
      codCount: 3,
      codSalesMinor: 150000,
      onlineCount: 2,
      onlineSalesMinor: 100000,
      cancelledOrRejectedCount: 1,
      topItems: [{ name: "Chicken Biryani", qty: 5 }],
      appBaseUrl: "http://localhost:3000",
    });
    expect(arSummary.html).toContain('lang="ar" dir="rtl"');
    expect(arSummary.subject).toContain("2026-12-14");
  });

  it("queues new-order email on order creation ONLY when email_on_new_order switch is on", async () => {
    const queuedCalls: Array<{ name: string; data: EmailJobData }> = [];
    const fakeQueue = {
      add: vi.fn(async (name: string, data: EmailJobData) => {
        queuedCalls.push({ name, data });
        return { id: "job-1" };
      }),
    } as unknown as Queue<EmailJobData>;

    // Switch OFF on restaurant
    await prisma.restaurant.update({
      where: { id: FIXTURE_HOTEL_A.id },
      data: { email_notifications: false },
    });

    const svcWhenOff = new OrderService(
      undefined,
      undefined,
      { publishOrderEvent: vi.fn(async () => {}) },
      async () => {},
      (restId, orderId) => enqueueNewOrderEmailIfEnabled(restId, orderId, { queue: fakeQueue })
    );

    const orderOff = await svcWhenOff.createOrder(FIXTURE_HOTEL_A.id, {
      customer_id: FIXTURE_HOTEL_A.customer.id,
      type: OrderType.delivery,
      payment_method: PaymentMethod.cod,
      items: [{ menu_item_id: FIXTURE_HOTEL_A.item.id, qty: 1 }],
      address: "Private House 99, Lahore",
    });
    createdOrderIds.push(orderOff.id);
    expect(queuedCalls).toHaveLength(0);

    // Switch ON -> order creation queues the email
    await prisma.restaurant.update({
      where: { id: FIXTURE_HOTEL_A.id },
      data: { email_notifications: true },
    });

    const orderOn = await svcWhenOff.createOrder(FIXTURE_HOTEL_A.id, {
      customer_id: FIXTURE_HOTEL_A.customer.id,
      type: OrderType.delivery,
      payment_method: PaymentMethod.cod,
      items: [{ menu_item_id: FIXTURE_HOTEL_A.item.id, qty: 2 }],
      address: "Private House 99, Lahore",
    });
    createdOrderIds.push(orderOn.id);

    expect(queuedCalls).toHaveLength(1);
    expect(queuedCalls[0].data).toEqual({
      kind: "new-order",
      restaurantId: FIXTURE_HOTEL_A.id,
      orderId: orderOn.id,
    });
  });

  it("sends new-order email in owner language to notification_email or owner fallback without phone/address", async () => {
    const svc = new OrderService(
      undefined,
      undefined,
      { publishOrderEvent: vi.fn(async () => {}) },
      async () => {},
      async () => true
    );

    const order = await svc.createOrder(FIXTURE_HOTEL_A.id, {
      customer_id: FIXTURE_HOTEL_A.customer.id,
      type: OrderType.delivery,
      payment_method: PaymentMethod.online,
      items: [{ menu_item_id: FIXTURE_HOTEL_A.item.id, qty: 2 }],
      address: "Confidential Street 77, Secret Town",
      payment_proof_storage_key: "proof-email-test.jpg",
    });
    createdOrderIds.push(order.id);

    await prisma.user.update({
      where: { id: FIXTURE_HOTEL_A.users.owner.id },
      data: { language: "ar" },
    });
    await prisma.restaurant.update({
      where: { id: FIXTURE_HOTEL_A.id },
      data: {
        email_notifications: true,
        notification_email: "alerts@alphahotel.test",
      },
    });

    const sent: SendMailInput[] = [];
    const fakeMailer: IMailClient = {
      isConfigured: () => true,
      sendMail: vi.fn(async (input: SendMailInput) => {
        sent.push(input);
        return { messageId: "msg-1" };
      }),
    };

    const res1 = await processEmailJob(
      { kind: "new-order", restaurantId: FIXTURE_HOTEL_A.id, orderId: order.id },
      { mailer: fakeMailer, appBaseUrl: "https://dash.example.com" }
    );

    expect(res1.sent).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe("alerts@alphahotel.test");
    expect(sent[0].subject).toContain(`#${order.number}`);
    expect(sent[0].html).toContain('dir="rtl"');
    expect(sent[0].html).toContain(`https://dash.example.com/orders?order=${order.id}`);
    expect(sent[0].html).not.toContain(FIXTURE_HOTEL_A.customer.phone);
    expect(sent[0].html).not.toContain("Confidential Street 77");
    expect(sent[0].text).not.toContain(FIXTURE_HOTEL_A.customer.phone);
    expect(sent[0].text).not.toContain("Confidential Street 77");

    // Empty notification_email falls back to owner's login email
    await prisma.restaurant.update({
      where: { id: FIXTURE_HOTEL_A.id },
      data: { notification_email: "" },
    });

    await processEmailJob(
      { kind: "new-order", restaurantId: FIXTURE_HOTEL_A.id, orderId: order.id },
      { mailer: fakeMailer, appBaseUrl: "https://dash.example.com" }
    );
    expect(sent[1].to).toBe(FIXTURE_HOTEL_A.users.owner.email);
  });

  it("enforces daily summary idempotent jobId, skips when no orders or disabled, and aggregates day metrics", async () => {
    const addedJobs: Array<{ name: string; data: EmailJobData; opts: { jobId?: string } }> = [];
    const fakeQueue = {
      add: vi.fn(async (name: string, data: EmailJobData, opts: { jobId?: string }) => {
        addedJobs.push({ name, data, opts });
        return { id: opts.jobId };
      }),
    } as unknown as Queue<EmailJobData>;

    const jobId = await enqueueDailySummaryEmail(FIXTURE_HOTEL_A.id, "2026-12-14", fakeQueue);
    expect(jobId).toBe(getDailySummaryJobId(FIXTURE_HOTEL_A.id, "2026-12-14"));
    expect(jobId).toContain("2026-12-14");
    expect(addedJobs[0].opts.jobId).toBe(jobId);

    const sent: SendMailInput[] = [];
    const fakeMailer: IMailClient = {
      isConfigured: () => true,
      sendMail: vi.fn(async (input: SendMailInput) => {
        sent.push(input);
        return { messageId: "msg-sum" };
      }),
    };

    // Disabled -> skips
    await prisma.restaurant.update({
      where: { id: FIXTURE_HOTEL_A.id },
      data: { daily_summary_email: false },
    });
    const skippedDisabled = await processEmailJob(
      { kind: "daily-summary", restaurantId: FIXTURE_HOTEL_A.id, dateKey: "2099-01-01" },
      { mailer: fakeMailer }
    );
    expect(skippedDisabled).toEqual({ sent: false, skippedReason: "disabled" });

    // Enabled, but zero orders on 2099-01-01 -> skips
    await prisma.restaurant.update({
      where: { id: FIXTURE_HOTEL_A.id },
      data: { daily_summary_email: true },
    });
    const skippedNoOrders = await processEmailJob(
      { kind: "daily-summary", restaurantId: FIXTURE_HOTEL_A.id, dateKey: "2099-01-01" },
      { mailer: fakeMailer }
    );
    expect(skippedNoOrders).toEqual({ sent: false, skippedReason: "no_orders" });

    // Create orders on a dedicated future date 2030-05-10 in Asia/Karachi and verify summary content
    const range = getUtcRangeForLocalDate("2030-05-10", "Asia/Karachi");
    const noonKarachi = new Date(range.start.getTime() + 12 * 3600 * 1000);
    expect(getDateKeyInTimezone(noonKarachi, "Asia/Karachi")).toBe("2030-05-10");

    const codOrder = await prisma.order.create({
      data: {
        restaurant_id: FIXTURE_HOTEL_A.id,
        customer_id: FIXTURE_HOTEL_A.customer.id,
        number: "8801",
        type: OrderType.delivery,
        status: OrderStatus.DELIVERED,
        payment_method: PaymentMethod.cod,
        payment_status: "pending",
        subtotal: 45000,
        delivery_fee: 15000,
        total: 60000,
        created_at: noonKarachi,
        items: {
          create: {
            restaurant_id: FIXTURE_HOTEL_A.id,
            menu_item_id: FIXTURE_HOTEL_A.item.id,
            name_snapshot: "Alpha Soup",
            price_snapshot: 45000,
            qty: 2,
          },
        },
      },
    });
    const cancelledOrder = await prisma.order.create({
      data: {
        restaurant_id: FIXTURE_HOTEL_A.id,
        customer_id: FIXTURE_HOTEL_A.customer.id,
        number: "8802",
        type: OrderType.dine_in,
        status: OrderStatus.CANCELLED,
        payment_method: PaymentMethod.online,
        payment_status: "pending_check",
        subtotal: 45000,
        delivery_fee: 0,
        total: 45000,
        created_at: noonKarachi,
        items: {
          create: {
            restaurant_id: FIXTURE_HOTEL_A.id,
            menu_item_id: FIXTURE_HOTEL_A.item.id,
            name_snapshot: "Alpha Soup",
            price_snapshot: 45000,
            qty: 1,
          },
        },
      },
    });
    createdOrderIds.push(codOrder.id, cancelledOrder.id);

    const summarySent = await processEmailJob(
      { kind: "daily-summary", restaurantId: FIXTURE_HOTEL_A.id, dateKey: "2030-05-10" },
      { mailer: fakeMailer, appBaseUrl: "http://localhost:3000" }
    );

    expect(summarySent).toEqual({ sent: true });
    expect(sent).toHaveLength(1);
    expect(sent[0].subject).toContain("2030-05-10");
    expect(sent[0].text).toContain("Alpha Soup (2 sold)");
    expect(sent[0].text).toContain("Cancelled / rejected: 1");
  });

  it("throws UnrecoverableError on permanent SMTP errors and retries transient SMTP errors", async () => {
    const svc = new OrderService(
      undefined,
      undefined,
      { publishOrderEvent: vi.fn(async () => {}) },
      async () => {},
      async () => true
    );
    const order = await svc.createOrder(FIXTURE_HOTEL_A.id, {
      customer_id: FIXTURE_HOTEL_A.customer.id,
      type: OrderType.dine_in,
      payment_method: PaymentMethod.cod,
      items: [{ menu_item_id: FIXTURE_HOTEL_A.item.id, qty: 1 }],
    });
    createdOrderIds.push(order.id);

    expect(isPermanentSmtpError({ responseCode: 550 })).toBe(true);
    expect(isPermanentSmtpError({ code: "EAUTH" })).toBe(true);
    expect(isPermanentSmtpError({ responseCode: 421 })).toBe(false);
    expect(isPermanentSmtpError({ code: "ECONNRESET" })).toBe(false);

    const permanentMailer: IMailClient = {
      isConfigured: () => true,
      sendMail: vi.fn(async () => {
        const err = new Error("550 Mailbox unavailable") as Error & { responseCode: number };
        err.responseCode = 550;
        throw err;
      }),
    };

    await expect(
      processEmailJob(
        { kind: "new-order", restaurantId: FIXTURE_HOTEL_A.id, orderId: order.id },
        { mailer: permanentMailer }
      )
    ).rejects.toBeInstanceOf(UnrecoverableError);

    const transientMailer: IMailClient = {
      isConfigured: () => true,
      sendMail: vi.fn(async () => {
        const err = new Error("Connection reset") as Error & { code: string };
        err.code = "ECONNRESET";
        throw err;
      }),
    };

    await expect(
      processEmailJob(
        { kind: "new-order", restaurantId: FIXTURE_HOTEL_A.id, orderId: order.id },
        { mailer: transientMailer }
      )
    ).rejects.toThrow("Connection reset");
  });
});
