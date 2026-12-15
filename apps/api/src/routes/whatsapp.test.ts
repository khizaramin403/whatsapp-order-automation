import crypto from "crypto";
import { describe, it, expect, beforeEach, afterAll, vi } from "vitest";
import request from "supertest";
import app from "../app";
import { env } from "../config/env";
import { systemPrisma as prisma } from "../config/prisma";
import { signWhatsappPayload } from "../whatsapp/signature";
import * as whatsappQueue from "../queues/whatsapp.queue";
import { FIXTURE_HOTEL_A, FIXTURE_HOTEL_B } from "../test/multiTenantFixture";
import { maskPhone, maskToken } from "../utils/mask";

function buildMetaWebhookPayload(options: {
  phoneNumberId: string;
  waMessageId?: string;
  from?: string;
  customerName?: string;
  message?: Record<string, unknown>;
  statuses?: Array<Record<string, unknown>>;
}) {
  const value: Record<string, unknown> = {
    messaging_product: "whatsapp",
    metadata: {
      display_phone_number: "923000000000",
      phone_number_id: options.phoneNumberId,
    },
  };

  if (options.customerName && options.from) {
    value.contacts = [
      {
        profile: { name: options.customerName },
        wa_id: options.from,
      },
    ];
  }

  if (options.message) {
    value.messages = [
      {
        from: options.from || "923009998887",
        id: options.waMessageId || `wamid.test.${crypto.randomUUID()}`,
        timestamp: String(Math.floor(Date.now() / 1000)),
        ...options.message,
      },
    ];
  }

  if (options.statuses) {
    value.statuses = options.statuses;
  }

  return {
    object: "whatsapp_business_account",
    entry: [
      {
        id: "waba_test_id",
        changes: [
          {
            field: "messages",
            value,
          },
        ],
      },
    ],
  };
}

describe("WhatsApp Webhook & Storage", () => {
  const createdWaMessageIds: string[] = [];
  const createdTestPhones: string[] = [];

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    if (createdWaMessageIds.length > 0) {
      await prisma.message.deleteMany({
        where: { wa_message_id: { in: createdWaMessageIds } },
      });
    }
    if (createdTestPhones.length > 0) {
      await prisma.conversation.deleteMany({
        where: { customer: { phone: { in: createdTestPhones } } },
      });
      await prisma.customer.deleteMany({
        where: { phone: { in: createdTestPhones } },
      });
    }
    await whatsappQueue.closeWhatsappQueue();
  });

  describe("GET /api/v1/webhooks/whatsapp (verification)", () => {
    it("returns 200 and the raw hub.challenge when mode and verify_token match", async () => {
      const challenge = "challenge_token_987654321";

      const res = await request(app)
        .get("/api/v1/webhooks/whatsapp")
        .query({
          "hub.mode": "subscribe",
          "hub.verify_token": env.WA_VERIFY_TOKEN,
          "hub.challenge": challenge,
        })
        .expect(200);

      expect(res.text).toBe(challenge);
    });

    it("rejects invalid hub.verify_token with 403", async () => {
      const res = await request(app)
        .get("/api/v1/webhooks/whatsapp")
        .query({
          "hub.mode": "subscribe",
          "hub.verify_token": "wrong_verify_token",
          "hub.challenge": "12345",
        })
        .expect(403);

      expect(res.body.error.code).toBe("FORBIDDEN");
    });

    it("rejects invalid hub.mode or missing params with 403", async () => {
      await request(app)
        .get("/api/v1/webhooks/whatsapp")
        .query({
          "hub.mode": "unsubscribe",
          "hub.verify_token": env.WA_VERIFY_TOKEN,
          "hub.challenge": "12345",
        })
        .expect(403);

      await request(app)
        .get("/api/v1/webhooks/whatsapp")
        .query({
          "hub.mode": "subscribe",
          "hub.verify_token": env.WA_VERIFY_TOKEN,
        })
        .expect(403);
    });
  });

  describe("POST /api/v1/webhooks/whatsapp (signature verification)", () => {
    it("rejects a missing X-Hub-Signature-256 header with 401 without storing or enqueueing", async () => {
      const enqueueSpy = vi.spyOn(whatsappQueue, "enqueueInboundMessage");
      const waMessageId = `wamid.missing_sig.${crypto.randomUUID()}`;
      createdWaMessageIds.push(waMessageId);

      const rawBody = JSON.stringify(
        buildMetaWebhookPayload({
          phoneNumberId: FIXTURE_HOTEL_A.whatsapp.phone_number_id,
          waMessageId,
          from: "923007770001",
          customerName: "Unsigned Tester",
          message: { type: "text", text: { body: "Should be rejected" } },
        })
      );

      const res = await request(app)
        .post("/api/v1/webhooks/whatsapp")
        .set("Content-Type", "application/json")
        .send(rawBody)
        .expect(401);

      expect(res.body.error.code).toBe("UNAUTHENTICATED");
      expect(enqueueSpy).not.toHaveBeenCalled();

      const stored = await prisma.message.findUnique({ where: { wa_message_id: waMessageId } });
      expect(stored).toBeNull();
    });

    it("rejects an invalid X-Hub-Signature-256 header with 401 without storing or enqueueing", async () => {
      const enqueueSpy = vi.spyOn(whatsappQueue, "enqueueInboundMessage");
      const waMessageId = `wamid.bad_sig.${crypto.randomUUID()}`;
      createdWaMessageIds.push(waMessageId);

      const rawBody = JSON.stringify(
        buildMetaWebhookPayload({
          phoneNumberId: FIXTURE_HOTEL_A.whatsapp.phone_number_id,
          waMessageId,
          from: "923007770002",
          customerName: "Bad Sig Tester",
          message: { type: "text", text: { body: "Should be rejected" } },
        })
      );

      const res = await request(app)
        .post("/api/v1/webhooks/whatsapp")
        .set("Content-Type", "application/json")
        .set("X-Hub-Signature-256", "sha256=0000000000000000000000000000000000000000000000000000000000000000")
        .send(rawBody)
        .expect(401);

      expect(res.body.error.code).toBe("UNAUTHENTICATED");
      expect(enqueueSpy).not.toHaveBeenCalled();

      const stored = await prisma.message.findUnique({ where: { wa_message_id: waMessageId } });
      expect(stored).toBeNull();
    });

    it("rejects when raw payload was tampered after signing", async () => {
      const enqueueSpy = vi.spyOn(whatsappQueue, "enqueueInboundMessage");
      const waMessageId = `wamid.tampered.${crypto.randomUUID()}`;
      createdWaMessageIds.push(waMessageId);

      const originalBody = JSON.stringify(
        buildMetaWebhookPayload({
          phoneNumberId: FIXTURE_HOTEL_A.whatsapp.phone_number_id,
          waMessageId,
          from: "923007770003",
          customerName: "Original",
          message: { type: "text", text: { body: "Order 1 biryani" } },
        })
      );
      const validSigForOriginal = signWhatsappPayload(originalBody, env.WA_APP_SECRET);

      const tamperedBody = originalBody.replace("Order 1 biryani", "Order 9 biryani");

      await request(app)
        .post("/api/v1/webhooks/whatsapp")
        .set("Content-Type", "application/json")
        .set("X-Hub-Signature-256", validSigForOriginal)
        .send(tamperedBody)
        .expect(401);

      expect(enqueueSpy).not.toHaveBeenCalled();
    });
  });

  describe("POST /api/v1/webhooks/whatsapp (storage, lookup, deduplication, types)", () => {
    it("accepts a valid signature, looks up hotel by phone_number_id, upserts customer, stores message, and enqueues job", async () => {
      const enqueueSpy = vi.spyOn(whatsappQueue, "enqueueInboundMessage").mockResolvedValue();
      const waMessageId = `wamid.valid.${crypto.randomUUID()}`;
      const rawPhone = "923008881001";
      const e164Phone = "+923008881001";
      createdWaMessageIds.push(waMessageId);
      createdTestPhones.push(e164Phone);

      const rawBody = JSON.stringify(
        buildMetaWebhookPayload({
          phoneNumberId: FIXTURE_HOTEL_A.whatsapp.phone_number_id,
          waMessageId,
          from: rawPhone,
          customerName: "Zain Ali",
          message: { type: "text", text: { body: "Salam, menu please" } },
        })
      );
      const signature = signWhatsappPayload(rawBody, env.WA_APP_SECRET);

      const res = await request(app)
        .post("/api/v1/webhooks/whatsapp")
        .set("Content-Type", "application/json")
        .set("X-Hub-Signature-256", signature)
        .send(rawBody)
        .expect(200);

      expect(res.body).toEqual({ status: "ok" });

      const customer = await prisma.customer.findUnique({
        where: {
          restaurant_id_phone: {
            restaurant_id: FIXTURE_HOTEL_A.id,
            phone: e164Phone,
          },
        },
      });
      expect(customer).not.toBeNull();
      expect(customer?.name).toBe("Zain Ali");

      const message = await prisma.message.findUnique({
        where: { wa_message_id: waMessageId },
      });
      expect(message).not.toBeNull();
      expect(message?.restaurant_id).toBe(FIXTURE_HOTEL_A.id);
      expect(message?.customer_id).toBe(customer?.id);
      expect(message?.direction).toBe("inbound");
      expect(message?.type).toBe("text");
      expect(message?.body).toBe("Salam, menu please");

      expect(enqueueSpy).toHaveBeenCalledTimes(1);
      expect(enqueueSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          restaurantId: FIXTURE_HOTEL_A.id,
          customerId: customer?.id,
          messageId: message?.id,
          waMessageId,
          phoneNumberId: FIXTURE_HOTEL_A.whatsapp.phone_number_id,
          messageType: "text",
          body: "Salam, menu please",
        })
      );
    });

    it("routes to the correct hotel when phone_number_id belongs to Hotel B", async () => {
      const enqueueSpy = vi.spyOn(whatsappQueue, "enqueueInboundMessage").mockResolvedValue();
      const waMessageId = `wamid.hotelb.${crypto.randomUUID()}`;
      const rawPhone = "923008882002";
      const e164Phone = "+923008882002";
      createdWaMessageIds.push(waMessageId);
      createdTestPhones.push(e164Phone);

      const rawBody = JSON.stringify(
        buildMetaWebhookPayload({
          phoneNumberId: FIXTURE_HOTEL_B.whatsapp.phone_number_id,
          waMessageId,
          from: rawPhone,
          customerName: "Hotel B Guest",
          message: { type: "text", text: { body: "Need room service" } },
        })
      );
      const signature = signWhatsappPayload(rawBody, env.WA_APP_SECRET);

      await request(app)
        .post("/api/v1/webhooks/whatsapp")
        .set("Content-Type", "application/json")
        .set("X-Hub-Signature-256", signature)
        .send(rawBody)
        .expect(200);

      const storedMessage = await prisma.message.findUnique({
        where: { wa_message_id: waMessageId },
      });
      expect(storedMessage).not.toBeNull();
      expect(storedMessage?.restaurant_id).toBe(FIXTURE_HOTEL_B.id);
      expect(enqueueSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          restaurantId: FIXTURE_HOTEL_B.id,
          waMessageId,
        })
      );
    });

    it("stores a duplicate wa_message_id once and enqueues once", async () => {
      const enqueueSpy = vi.spyOn(whatsappQueue, "enqueueInboundMessage").mockResolvedValue();
      const waMessageId = `wamid.dup.${crypto.randomUUID()}`;
      const rawPhone = "923008883003";
      const e164Phone = "+923008883003";
      createdWaMessageIds.push(waMessageId);
      createdTestPhones.push(e164Phone);

      const rawBody = JSON.stringify(
        buildMetaWebhookPayload({
          phoneNumberId: FIXTURE_HOTEL_A.whatsapp.phone_number_id,
          waMessageId,
          from: rawPhone,
          customerName: "Dup Tester",
          message: { type: "text", text: { body: "First delivery" } },
        })
      );
      const signature = signWhatsappPayload(rawBody, env.WA_APP_SECRET);

      // Send twice sequentially (plus verify concurrency safety)
      await request(app)
        .post("/api/v1/webhooks/whatsapp")
        .set("Content-Type", "application/json")
        .set("X-Hub-Signature-256", signature)
        .send(rawBody)
        .expect(200);

      await request(app)
        .post("/api/v1/webhooks/whatsapp")
        .set("Content-Type", "application/json")
        .set("X-Hub-Signature-256", signature)
        .send(rawBody)
        .expect(200);

      const messages = await prisma.message.findMany({
        where: { wa_message_id: waMessageId },
      });
      expect(messages).toHaveLength(1);
      expect(enqueueSpy).toHaveBeenCalledTimes(1);
    });

    it("returns 200 and stores nothing for an unknown phone_number_id", async () => {
      const enqueueSpy = vi.spyOn(whatsappQueue, "enqueueInboundMessage").mockResolvedValue();
      const waMessageId = `wamid.unknown_hotel.${crypto.randomUUID()}`;
      const rawPhone = "923008884004";
      const e164Phone = "+923008884004";
      createdWaMessageIds.push(waMessageId);
      createdTestPhones.push(e164Phone);

      const rawBody = JSON.stringify(
        buildMetaWebhookPayload({
          phoneNumberId: "unknown_phone_number_id_99999",
          waMessageId,
          from: rawPhone,
          customerName: "Unknown Hotel Caller",
          message: { type: "text", text: { body: "Anyone there?" } },
        })
      );
      const signature = signWhatsappPayload(rawBody, env.WA_APP_SECRET);

      const res = await request(app)
        .post("/api/v1/webhooks/whatsapp")
        .set("Content-Type", "application/json")
        .set("X-Hub-Signature-256", signature)
        .send(rawBody)
        .expect(200);

      expect(res.body).toEqual({ status: "ok" });
      expect(enqueueSpy).not.toHaveBeenCalled();

      const msg = await prisma.message.findUnique({ where: { wa_message_id: waMessageId } });
      expect(msg).toBeNull();

      const cust = await prisma.customer.findFirst({ where: { phone: e164Phone } });
      expect(cust).toBeNull();
    });

    it("parses interactive (button_reply and list_reply), image, location, unsupported types, and statuses without crashing", async () => {
      const enqueueSpy = vi.spyOn(whatsappQueue, "enqueueInboundMessage").mockResolvedValue();
      const rawPhone = "923008885005";
      const e164Phone = "+923008885005";
      createdTestPhones.push(e164Phone);

      const idBtn = `wamid.btn.${crypto.randomUUID()}`;
      const idList = `wamid.list.${crypto.randomUUID()}`;
      const idImg = `wamid.img.${crypto.randomUUID()}`;
      const idLoc = `wamid.loc.${crypto.randomUUID()}`;
      const idSticker = `wamid.sticker.${crypto.randomUUID()}`;
      createdWaMessageIds.push(idBtn, idList, idImg, idLoc, idSticker);

      const payload = {
        object: "whatsapp_business_account",
        entry: [
          {
            id: "waba_test_id",
            changes: [
              {
                field: "messages",
                value: {
                  messaging_product: "whatsapp",
                  metadata: {
                    display_phone_number: "923000000000",
                    phone_number_id: FIXTURE_HOTEL_A.whatsapp.phone_number_id,
                  },
                  contacts: [{ profile: { name: "Multi Type User" }, wa_id: rawPhone }],
                  messages: [
                    {
                      from: rawPhone,
                      id: idBtn,
                      timestamp: "1733936001",
                      type: "interactive",
                      interactive: {
                        type: "button_reply",
                        button_reply: { id: "lang_en", title: "English" },
                      },
                    },
                    {
                      from: rawPhone,
                      id: idList,
                      timestamp: "1733936002",
                      type: "interactive",
                      interactive: {
                        type: "list_reply",
                        list_reply: { id: "cat_biryani", title: "Biryani", description: "Mains" },
                      },
                    },
                    {
                      from: rawPhone,
                      id: idImg,
                      timestamp: "1733936003",
                      type: "image",
                      image: { id: "media_123", mime_type: "image/jpeg", caption: "Payment slip" },
                    },
                    {
                      from: rawPhone,
                      id: idLoc,
                      timestamp: "1733936004",
                      type: "location",
                      location: { latitude: 31.5204, longitude: 74.3587, name: "Gulberg" },
                    },
                    {
                      from: rawPhone,
                      id: idSticker,
                      timestamp: "1733936005",
                      type: "sticker",
                      sticker: { id: "stk_1", mime_type: "image/webp" },
                    },
                  ],
                  statuses: [
                    {
                      id: "wamid.status.1",
                      status: "delivered",
                      timestamp: "1733936006",
                      recipient_id: rawPhone,
                    },
                  ],
                },
              },
            ],
          },
        ],
      };

      const rawBody = JSON.stringify(payload);
      const signature = signWhatsappPayload(rawBody, env.WA_APP_SECRET);

      await request(app)
        .post("/api/v1/webhooks/whatsapp")
        .set("Content-Type", "application/json")
        .set("X-Hub-Signature-256", signature)
        .send(rawBody)
        .expect(200);

      expect(enqueueSpy).toHaveBeenCalledTimes(5);

      const stored = await prisma.message.findMany({
        where: { wa_message_id: { in: [idBtn, idList, idImg, idLoc, idSticker] } },
      });
      expect(stored).toHaveLength(5);

      const byId = new Map(stored.map((m) => [m.wa_message_id, m]));
      expect(JSON.parse(byId.get(idBtn)!.body!)).toEqual({
        kind: "button_reply",
        id: "lang_en",
        title: "English",
      });
      expect(JSON.parse(byId.get(idList)!.body!)).toEqual({
        kind: "list_reply",
        id: "cat_biryani",
        title: "Biryani",
        description: "Mains",
      });
      expect(JSON.parse(byId.get(idImg)!.body!)).toMatchObject({
        id: "media_123",
        caption: "Payment slip",
      });
      expect(JSON.parse(byId.get(idLoc)!.body!)).toMatchObject({
        latitude: 31.5204,
        longitude: 74.3587,
      });
      expect(byId.get(idSticker)?.type).toBe("sticker");
    });

    it("enqueues real BullMQ jobs in Redis when queue is not mocked", async () => {
      const waMessageId = `wamid.bullmq.${crypto.randomUUID()}`;
      const rawPhone = "923008886006";
      const e164Phone = "+923008886006";
      createdWaMessageIds.push(waMessageId);
      createdTestPhones.push(e164Phone);

      const rawBody = JSON.stringify(
        buildMetaWebhookPayload({
          phoneNumberId: FIXTURE_HOTEL_A.whatsapp.phone_number_id,
          waMessageId,
          from: rawPhone,
          customerName: "Queue Integration Tester",
          message: { type: "text", text: { body: "Test real queue" } },
        })
      );
      const signature = signWhatsappPayload(rawBody, env.WA_APP_SECRET);

      await request(app)
        .post("/api/v1/webhooks/whatsapp")
        .set("Content-Type", "application/json")
        .set("X-Hub-Signature-256", signature)
        .send(rawBody)
        .expect(200);

      const msg = await prisma.message.findUnique({ where: { wa_message_id: waMessageId } });
      expect(msg).not.toBeNull();

      const queue = whatsappQueue.getWhatsappQueue();
      const job = await queue.getJob(msg!.id);
      expect(job).toBeDefined();
      expect(job?.data).toMatchObject({
        restaurantId: FIXTURE_HOTEL_A.id,
        messageId: msg!.id,
        waMessageId,
      });
      await job?.remove();
    });

    it("handles Coexistence smb_message_echoes webhook by storing outbound echo and setting HUMAN takeover without enqueueing bot work", async () => {
      const enqueueSpy = vi.spyOn(whatsappQueue, "enqueueInboundMessage").mockResolvedValue();
      const echoWaId = `wamid.echo.${crypto.randomUUID()}`;
      const customerRawPhone = "923008889901";
      const customerE164 = "+923008889901";
      createdWaMessageIds.push(echoWaId);
      createdTestPhones.push(customerE164);

      const rawBody = JSON.stringify({
        object: "whatsapp_business_account",
        entry: [
          {
            id: "waba_test_id",
            changes: [
              {
                field: "smb_message_echoes",
                value: {
                  messaging_product: "whatsapp",
                  metadata: {
                    display_phone_number: "923000000000",
                    phone_number_id: FIXTURE_HOTEL_A.whatsapp.phone_number_id,
                  },
                  message_echoes: [
                    {
                      from: "923000000000",
                      to: customerRawPhone,
                      id: echoWaId,
                      timestamp: String(Math.floor(Date.now() / 1000)),
                      type: "text",
                      text: { body: "Hi, the hotel owner is handling your order personally." },
                    },
                  ],
                },
              },
            ],
          },
        ],
      });

      const signature = signWhatsappPayload(rawBody, env.WA_APP_SECRET);

      await request(app)
        .post("/api/v1/webhooks/whatsapp")
        .set("Content-Type", "application/json")
        .set("X-Hub-Signature-256", signature)
        .send(rawBody)
        .expect(200);

      // Owner echoes must NEVER enqueue an inbound bot job
      expect(enqueueSpy).not.toHaveBeenCalled();

      const customer = await prisma.customer.findUnique({
        where: {
          restaurant_id_phone: {
            restaurant_id: FIXTURE_HOTEL_A.id,
            phone: customerE164,
          },
        },
      });
      expect(customer).not.toBeNull();
      // Echo alone must not fake an inbound customer window
      expect(customer!.last_inbound_at).toBeNull();

      const storedEcho = await prisma.message.findUnique({
        where: { wa_message_id: echoWaId },
      });
      expect(storedEcho).not.toBeNull();
      expect(storedEcho!.direction).toBe("outbound");
      expect(storedEcho!.body).toBe("Hi, the hotel owner is handling your order personally.");

      const conv = await prisma.conversation.findFirst({
        where: {
          restaurant_id: FIXTURE_HOTEL_A.id,
          customer_id: customer!.id,
        },
      });
      expect(conv).not.toBeNull();
      expect(conv!.state).toBe("HUMAN");
      expect(conv!.human_until).not.toBeNull();
      expect(conv!.human_until!.getTime()).toBeGreaterThan(Date.now() + 60 * 60 * 1000);

      // Duplicate echo delivery is ignored cleanly
      await request(app)
        .post("/api/v1/webhooks/whatsapp")
        .set("Content-Type", "application/json")
        .set("X-Hub-Signature-256", signature)
        .send(rawBody)
        .expect(200);

      const count = await prisma.message.count({ where: { wa_message_id: echoWaId } });
      expect(count).toBe(1);
    });
  });

  describe("Masking utilities", () => {
    it("masks phone numbers and tokens without leaking full values", () => {
      expect(maskPhone("+923001234567")).toBe("+92300****567");
      expect(maskPhone("923001234567")).toBe("92300****567");
      expect(maskToken("EAABsbCS1iHgBA1234567890XYZ")).toBe("EAAB****0XYZ");
    });
  });
});
