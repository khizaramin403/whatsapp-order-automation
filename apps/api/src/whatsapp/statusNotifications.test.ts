import fs from "fs";
import path from "path";
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  OrderStatus,
  OrderType,
  PaymentMethod,
  PaymentStatus,
  Role,
} from "@prisma/client";
import type { Job } from "bullmq";
import { OrderService } from "../services/order.service";
import type { OrderRepository, OrderWithRelations } from "../repositories/order.repository";
import type { BotRepository } from "../repositories/bot.repository";
import type { WhatsappRepository } from "../repositories/whatsapp.repository";
import type { IEventPublisher } from "../events/eventPublisher";
import type { IStorageProvider } from "../storage/storageProvider";
import type { IWhatsappClient } from "./client.interface";
import { isCustomerWindowOpen } from "./metaClient";
import { encryptWhatsappToken } from "./tokenCrypto";
import { t, normalizeBotLanguage } from "../bot/i18n";
import { handleInboundMessage, createDirectClientDispatcher } from "../bot/botRunner";
import { processWhatsappOutboundJob } from "../queues/whatsappOutbound.worker";
import {
  getOrderEventOutboundJobId,
  type WhatsappOutboundJobData,
} from "../queues/whatsappOutbound.queue";
import {
  buildCustomerOrderStatusMessage,
  buildCustomerPaymentStatusMessage,
} from "./statusMessages";

function collectLeafKeys(obj: Record<string, unknown>, prefix = ""): string[] {
  return Object.entries(obj)
    .flatMap(([key, value]) => {
      const fullKey = prefix ? `${prefix}.${key}` : key;
      if (value && typeof value === "object" && !Array.isArray(value)) {
        return collectLeafKeys(value as Record<string, unknown>, fullKey);
      }
      return [fullKey];
    })
    .sort();
}

function makeFakeOrder(overrides: Partial<OrderWithRelations> = {}): OrderWithRelations {
  const now = new Date("2026-12-14T12:00:00.000Z");
  return {
    id: "ord-1",
    restaurant_id: "rest-1",
    customer_id: "cust-1",
    number: "45",
    type: OrderType.delivery,
    status: OrderStatus.PENDING,
    payment_method: PaymentMethod.cod,
    payment_status: PaymentStatus.pending,
    subtotal: 150000,
    delivery_fee: 10000,
    total: 160000,
    address: "House 12, Street 4",
    scheduled_for: null,
    created_at: now,
    updated_at: now,
    customer: {
      id: "cust-1",
      name: "Ayesha",
      phone: "+923001234567",
      language: "en",
      last_address: "House 12, Street 4",
    },
    items: [
      {
        id: "item-1",
        menu_item_id: "menu-1",
        name_snapshot: "Chicken Biryani",
        price_snapshot: 150000,
        qty: 1,
      },
    ],
    events: [],
    payment_proofs: [],
    ...overrides,
  };
}

function createFakeWhatsappClient(options?: { lastInboundAt?: Date | null }): {
  client: IWhatsappClient;
  sentTexts: Array<{ to: string; body: string; customerId: string }>;
  downloadedMediaIds: string[];
} {
  const sentTexts: Array<{ to: string; body: string; customerId: string }> = [];
  const downloadedMediaIds: string[] = [];

  const client: IWhatsappClient = {
    async sendText(input) {
      const lastInbound = options?.lastInboundAt !== undefined ? options.lastInboundAt : input.lastInboundAt;
      if (!isCustomerWindowOpen(lastInbound)) {
        return { status: "window_closed" };
      }
      sentTexts.push({
        to: input.to,
        body: input.body,
        customerId: input.customerId ?? "",
      });
      return { status: "sent", waMessageId: `wamid.out.${sentTexts.length}` };
    },
    async sendButtons() {
      return { status: "sent", waMessageId: "wamid.btn.1" };
    },
    async sendList() {
      return { status: "sent", waMessageId: "wamid.list.1" };
    },
    async markAsRead() {
      return { success: true };
    },
    async downloadMedia(input) {
      downloadedMediaIds.push(input.mediaId);
      return {
        buffer: Buffer.from("fake-image-bytes"),
        mimeType: "image/jpeg",
        fileSize: 17,
      };
    },
  };

  return { client, sentTexts, downloadedMediaIds };
}

describe("Step 5.5 customer WhatsApp status & payment notifications", () => {
  const ownerUser = {
    userId: "user-owner-1",
    restaurantId: "rest-1",
    role: Role.owner,
  };

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("keeps identical keys in all three bot text catalogs (en, ar, ur-Latn)", () => {
    const i18nDir = path.resolve(__dirname, "../bot/i18n");
    const en = JSON.parse(fs.readFileSync(path.join(i18nDir, "en.json"), "utf8")) as Record<string, unknown>;
    const ar = JSON.parse(fs.readFileSync(path.join(i18nDir, "ar.json"), "utf8")) as Record<string, unknown>;
    const ur = JSON.parse(fs.readFileSync(path.join(i18nDir, "ur-Latn.json"), "utf8")) as Record<string, unknown>;

    const enKeys = collectLeafKeys(en);
    expect(collectLeafKeys(ar)).toEqual(enKeys);
    expect(collectLeafKeys(ur)).toEqual(enKeys);

    // Ensure new Step 5.5 keys are present in every catalog
    expect(enKeys).toContain("order.statusAccepted");
    expect(enKeys).toContain("order.statusPreparing");
    expect(enKeys).toContain("order.statusReadyDineIn");
    expect(enKeys).toContain("order.statusOutForDelivery");
    expect(enKeys).toContain("order.statusDelivered");
    expect(enKeys).toContain("order.statusRejected");
    expect(enKeys).toContain("order.statusCancelled");
    expect(enKeys).toContain("payment.statusVerified");
    expect(enKeys).toContain("payment.statusNotReceived");
    expect(enKeys).toContain("payment.proofReuploaded");
  });

  it("enqueues the right translated customer message for every notifying status and skips READY for delivery", async () => {
    let currentOrder = makeFakeOrder({
      type: OrderType.delivery,
      status: OrderStatus.PENDING,
      customer: {
        id: "cust-1",
        name: "Ali",
        phone: "+923001234567",
        language: "ur-Latn",
        last_address: "12 Main St",
      },
    });
    let eventCounter = 0;
    const enqueued: Array<{
      restaurantId: string;
      customerId: string;
      body: string;
      orderId: string;
      orderEventId: string;
    }> = [];

    const fakeRepo = {
      findRestaurantName: vi.fn(async () => "Royal Biryani Hotel"),
      findById: vi.fn(async () => currentOrder),
      updateStatus: vi.fn(async (_r: string, _id: string, nextStatus: OrderStatus) => {
        eventCounter += 1;
        currentOrder = { ...currentOrder, status: nextStatus };
        return { order: currentOrder, eventId: `evt-${eventCounter}` };
      }),
    } as unknown as OrderRepository;

    const fakePublisher: IEventPublisher = {
      publishOrderEvent: vi.fn(async () => undefined),
    };

    const svc = new OrderService(
      fakeRepo,
      {} as IStorageProvider,
      fakePublisher,
      async () => undefined,
      async () => false,
      async (input) => {
        enqueued.push(input);
      }
    );

    const deliverySteps: Array<{ next: OrderStatus; expectedKey: string | null }> = [
      { next: OrderStatus.ACCEPTED, expectedKey: "order.statusAccepted" },
      { next: OrderStatus.PREPARING, expectedKey: "order.statusPreparing" },
      { next: OrderStatus.READY, expectedKey: null }, // READY for delivery MUST send nothing
      { next: OrderStatus.OUT_FOR_DELIVERY, expectedKey: "order.statusOutForDelivery" },
      { next: OrderStatus.DELIVERED, expectedKey: "order.statusDelivered" },
    ];

    for (const step of deliverySteps) {
      await svc.changeStatus(ownerUser, currentOrder.id, step.next);
    }

    // Should have sent 4 messages (skipping READY for delivery)
    expect(enqueued).toHaveLength(4);
    expect(enqueued[0].body).toBe(
      t("ur-Latn", "order.statusAccepted", { orderNumber: "45", hotelName: "Royal Biryani Hotel" })
    );
    expect(enqueued[1].body).toBe(
      t("ur-Latn", "order.statusPreparing", { orderNumber: "45", hotelName: "Royal Biryani Hotel" })
    );
    expect(enqueued[2].body).toBe(
      t("ur-Latn", "order.statusOutForDelivery", { orderNumber: "45", hotelName: "Royal Biryani Hotel" })
    );
    expect(enqueued[3].body).toBe(
      t("ur-Latn", "order.statusDelivered", { orderNumber: "45", hotelName: "Royal Biryani Hotel" })
    );

    // Every message includes order number and hotel name, and invents no ETA
    for (const item of enqueued) {
      expect(item.body).toContain("45");
      expect(item.body).toContain("Royal Biryani Hotel");
      expect(item.body.toLowerCase()).not.toContain("eta");
    }

    // Verify READY for dine-in DOES send in Arabic, and REJECTED & CANCELLED send properly
    const dineInReady = buildCustomerOrderStatusMessage({
      language: "ar",
      status: OrderStatus.READY,
      orderType: OrderType.dine_in,
      orderNumber: "46",
      hotelName: "Al-Noor Hotel",
    });
    expect(dineInReady).toBe(
      t("ar", "order.statusReadyDineIn", { orderNumber: "46", hotelName: "Al-Noor Hotel" })
    );

    expect(
      buildCustomerOrderStatusMessage({
        language: "en",
        status: OrderStatus.REJECTED,
        orderType: OrderType.delivery,
        orderNumber: "47",
        hotelName: "Al-Noor Hotel",
      })
    ).toBe(t("en", "order.statusRejected", { orderNumber: "47", hotelName: "Al-Noor Hotel" }));

    expect(
      buildCustomerOrderStatusMessage({
        language: "en",
        status: OrderStatus.CANCELLED,
        orderType: OrderType.delivery,
        orderNumber: "48",
        hotelName: "Al-Noor Hotel",
      })
    ).toBe(t("en", "order.statusCancelled", { orderNumber: "48", hotelName: "Al-Noor Hotel" }));
  });

  it("enqueues payment verified and not_received messages in the customer's language", async () => {
    let currentOrder = makeFakeOrder({
      payment_method: PaymentMethod.online,
      payment_status: PaymentStatus.pending_check,
      customer: {
        id: "cust-ar",
        name: "Omar",
        phone: "+971501234567",
        language: "ar",
        last_address: null,
      },
    });
    let evtNum = 0;
    const enqueued: Array<{ body: string; orderEventId: string }> = [];

    const fakeRepo = {
      findRestaurantName: vi.fn(async () => "Cedar Hotel"),
      findById: vi.fn(async () => currentOrder),
      updatePaymentStatus: vi.fn(async (_r: string, _id: string, nextPay: PaymentStatus) => {
        evtNum += 1;
        currentOrder = { ...currentOrder, payment_status: nextPay };
        return { order: currentOrder, eventId: `pay-evt-${evtNum}` };
      }),
    } as unknown as OrderRepository;

    const svc = new OrderService(
      fakeRepo,
      {} as IStorageProvider,
      { publishOrderEvent: vi.fn(async () => undefined) },
      async () => undefined,
      async () => false,
      async (input) => {
        enqueued.push({ body: input.body, orderEventId: input.orderEventId });
      }
    );

    await svc.updatePayment(ownerUser, currentOrder.id, PaymentStatus.verified);
    await svc.updatePayment(ownerUser, currentOrder.id, PaymentStatus.not_received);

    expect(enqueued).toHaveLength(2);
    expect(enqueued[0].body).toBe(
      buildCustomerPaymentStatusMessage({
        language: "ar",
        paymentStatus: PaymentStatus.verified,
        orderNumber: "45",
        hotelName: "Cedar Hotel",
      })
    );
    expect(enqueued[1].body).toBe(
      buildCustomerPaymentStatusMessage({
        language: "ar",
        paymentStatus: PaymentStatus.not_received,
        orderNumber: "45",
        hotelName: "Cedar Hotel",
      })
    );
    expect(enqueued[0].orderEventId).toBe("pay-evt-1");
    expect(enqueued[1].orderEventId).toBe("pay-evt-2");
  });

  it("respects the 24-hour window, records notified/not-notified on order_events, and deduplicates retries", async () => {
    const encryptedToken = encryptWhatsappToken("test-meta-token");
    const orderEventStates = new Map<string, boolean | null>([
      ["evt-open", null],
      ["evt-closed", null],
    ]);
    const outboundLog: Array<{ waMessageId: string; body: string }> = [];

    const fakeWaRepo = {
      findOrderEventNotificationState: vi.fn(async (_r: string, eventId: string) => ({
        id: eventId,
        customer_notified: orderEventStates.get(eventId) ?? null,
      })),
      markOrderEventCustomerNotified: vi.fn(async (_r: string, eventId: string, notified: boolean) => {
        orderEventStates.set(eventId, notified);
      }),
      findWhatsappCredentialsByRestaurantId: vi.fn(async () => ({
        restaurant_id: "rest-1",
        phone_number_id: "phone-1",
        waba_id: "waba-1",
        access_token_enc: encryptedToken,
      })),
      findCustomerForOutbound: vi.fn(),
      createOutboundMessage: vi.fn(async (input: { waMessageId: string; body: string }) => {
        outboundLog.push({ waMessageId: input.waMessageId, body: input.body });
        return {} as never;
      }),
    } as unknown as WhatsappRepository;

    // Case 1: Inside 24h window -> sends once, marks true, retry skips without resending
    const recentInbound = new Date(Date.now() - 2 * 60 * 60 * 1000);
    (fakeWaRepo.findCustomerForOutbound as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: "cust-1",
      phone: "+923001234567",
      last_inbound_at: recentInbound,
    });
    const fakeOpen = createFakeWhatsappClient();

    const openJob = {
      attemptsMade: 0,
      data: {
        kind: "text",
        restaurantId: "rest-1",
        customerId: "cust-1",
        body: "Order #45 accepted",
        orderId: "ord-1",
        orderEventId: "evt-open",
      },
    } as unknown as Job<WhatsappOutboundJobData>;

    const res1 = await processWhatsappOutboundJob(openJob, undefined, {
      repository: fakeWaRepo,
      whatsappClient: fakeOpen.client,
    });
    expect(res1.status).toBe("sent");
    expect(fakeOpen.sentTexts).toHaveLength(1);
    expect(orderEventStates.get("evt-open")).toBe(true);
    expect(outboundLog).toHaveLength(1);

    // Retry the exact same job -> must NOT call sendText again
    const res1Retry = await processWhatsappOutboundJob(openJob, undefined, {
      repository: fakeWaRepo,
      whatsappClient: fakeOpen.client,
    });
    expect(res1Retry.status).toBe("sent");
    expect(fakeOpen.sentTexts).toHaveLength(1);

    // Case 2: 24h window closed -> does NOT send, records customer_notified = false, retry skips
    const expiredInbound = new Date(Date.now() - 26 * 60 * 60 * 1000);
    (fakeWaRepo.findCustomerForOutbound as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: "cust-1",
      phone: "+923001234567",
      last_inbound_at: expiredInbound,
    });
    const fakeClosed = createFakeWhatsappClient();

    const closedJob = {
      attemptsMade: 0,
      data: {
        kind: "text",
        restaurantId: "rest-1",
        customerId: "cust-1",
        body: "Order #45 delivered",
        orderId: "ord-1",
        orderEventId: "evt-closed",
      },
    } as unknown as Job<WhatsappOutboundJobData>;

    const res2 = await processWhatsappOutboundJob(closedJob, undefined, {
      repository: fakeWaRepo,
      whatsappClient: fakeClosed.client,
    });
    expect(res2.status).toBe("window_closed");
    expect(fakeClosed.sentTexts).toHaveLength(0);
    expect(orderEventStates.get("evt-closed")).toBe(false);

    // Retry for closed window -> still skips cleanly
    const res2Retry = await processWhatsappOutboundJob(closedJob, undefined, {
      repository: fakeWaRepo,
      whatsappClient: fakeClosed.client,
    });
    expect(res2Retry.status).toBe("window_closed");
    expect(fakeClosed.sentTexts).toHaveLength(0);

    // Deterministic jobId per orderEventId prevents duplicate queue entries
    expect(getOrderEventOutboundJobId("evt-open")).toBe("wa-order-event-evt-open");
    expect(getOrderEventOutboundJobId("evt-open")).toBe(getOrderEventOutboundJobId("evt-open"));
  });

  it("handles customer payment proof re-upload when latest online order has payment_status not_received", async () => {
    const encryptedToken = encryptWhatsappToken("test-meta-token");
    const fakeWa = createFakeWhatsappClient({ lastInboundAt: new Date() });

    const publishedEvents: Array<{ type: string; orderId: string }> = [];
    const pushCalls: Array<{ type: string; orderId: string }> = [];
    const emailCalls: Array<{ restaurantId: string; orderId: string; proofId?: string }> = [];

    const existingOrder = makeFakeOrder({
      id: "ord-reupload-1",
      number: "52",
      payment_method: PaymentMethod.online,
      payment_status: PaymentStatus.not_received,
      customer: {
        id: "cust-1",
        name: "Ayesha",
        phone: "+923001234567",
        language: "en",
        last_address: "12 Main St",
      },
    });

    const fakeBotRepo = {
      findCustomerForBot: vi.fn(async () => ({
        id: "cust-1",
        restaurant_id: "rest-1",
        phone: "+923001234567",
        language: "en",
        last_address: "12 Main St",
        last_inbound_at: new Date(),
      })),
      findConversationForBot: vi.fn(async () => ({
        id: "conv-1",
        restaurant_id: "rest-1",
        customer_id: "cust-1",
        state: "CONFIRMED",
        cart_json: null,
        context_json: { languageSelected: true, lastOrderId: existingOrder.id, lastOrderNumber: "52" },
        human_until: null,
        updated_at: new Date(),
      })),
      getHotelSettingsForBot: vi.fn(async () => ({
        id: "rest-1",
        name: "Royal Biryani Hotel",
        currency: "PKR",
        default_language: "en",
      })),
      getMenuForBot: vi.fn(async () => ({ categories: [], items: [] })),
      saveConversationTurn: vi.fn(async () => ({
        id: "conv-1",
        restaurant_id: "rest-1",
        customer_id: "cust-1",
        state: "CONFIRMED",
        cart_json: null,
        context_json: {},
        human_until: null,
        updated_at: new Date(),
      })),
    } as unknown as BotRepository;

    const fakeWaRepo = {
      findWhatsappCredentialsByRestaurantId: vi.fn(async () => ({
        restaurant_id: "rest-1",
        phone_number_id: "phone-1",
        waba_id: "waba-1",
        access_token_enc: encryptedToken,
      })),
    } as unknown as WhatsappRepository;

    const fakeOrderRepo = {
      findById: vi.fn(async () => existingOrder),
      findLatestNotReceivedOnlineOrder: vi.fn(async () => existingOrder),
      attachReuploadedPaymentProof: vi.fn(async (_r: string, _o: string, storageKey: string) => ({
        order: {
          ...existingOrder,
          payment_status: PaymentStatus.pending_check,
          payment_proofs: [
            {
              id: "proof-new-1",
              order_id: existingOrder.id,
              storage_key: storageKey,
              created_at: new Date(),
            },
          ],
        },
        proofId: "proof-new-1",
      })),
    } as unknown as OrderRepository;

    const fakePublisher: IEventPublisher = {
      publishOrderEvent: vi.fn(async (evt) => {
        publishedEvents.push({ type: evt.type, orderId: evt.order.id });
      }),
    };

    const fakeStorage = {
      savePaymentProof: vi.fn(async () => ({
        storageKey: "rest-1/reupload-proof-1.jpg",
        byteLength: 17,
      })),
    } as unknown as IStorageProvider;

    const orderSvc = new OrderService(
      fakeOrderRepo,
      fakeStorage,
      fakePublisher,
      async (input) => {
        pushCalls.push({ type: input.type, orderId: input.orderId });
      },
      async (restaurantId, orderId, proofId) => {
        emailCalls.push({ restaurantId, orderId, proofId });
        return true;
      }
    );

    const fakeSpamRedis = {
      status: "ready",
      exists: vi.fn(async () => 0),
      eval: vi.fn(async () => 1),
    } as never;

    await handleInboundMessage(
      {
        restaurantId: "rest-1",
        customerId: "cust-1",
        messageId: "msg-in-1",
        waMessageId: "wamid.in.reupload.1",
        phoneNumberId: "phone-1",
        messageType: "image",
        body: JSON.stringify({
          id: "media-reupload-99",
          mimeType: "image/jpeg",
        }),
        receivedAt: new Date().toISOString(),
      },
      {
        botRepo: fakeBotRepo,
        waRepo: fakeWaRepo,
        orderRepo: fakeOrderRepo,
        orderSvc,
        publisher: fakePublisher,
        pushEnqueuer: async (input) => {
          pushCalls.push({ type: input.type, orderId: input.orderId });
        },
        storage: fakeStorage,
        whatsappClient: fakeWa.client,
        spamRedis: fakeSpamRedis,
        dispatchAction: createDirectClientDispatcher(fakeWa.client, {
          phoneNumberId: "phone-1",
          accessToken: "test-meta-token",
        }),
      }
    );

    expect(fakeWa.downloadedMediaIds).toEqual(["media-reupload-99"]);
    expect(fakeOrderRepo.attachReuploadedPaymentProof).toHaveBeenCalledWith(
      "rest-1",
      "ord-reupload-1",
      "rest-1/reupload-proof-1.jpg"
    );
    expect(publishedEvents).toEqual([
      { type: "payment_proof.received", orderId: "ord-reupload-1" },
    ]);
    // Both attachReuploadedPaymentProof (push + email) and botRunner send push notifications cleanly
    expect(pushCalls.some((p) => p.type === "payment_proof.received" && p.orderId === "ord-reupload-1")).toBe(true);
    expect(emailCalls).toEqual([
      { restaurantId: "rest-1", orderId: "ord-reupload-1", proofId: "proof-new-1" },
    ]);
    expect(fakeWa.sentTexts).toHaveLength(1);
    expect(fakeWa.sentTexts[0].body).toBe(
      t(normalizeBotLanguage("en"), "payment.proofReuploaded", {
        orderNumber: "52",
        hotelName: "Royal Biryani Hotel",
      })
    );
  });
});
