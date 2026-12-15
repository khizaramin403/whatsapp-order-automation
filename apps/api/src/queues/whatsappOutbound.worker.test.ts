import crypto from "crypto";
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import { Queue } from "bullmq";
import Redis from "ioredis";
import { env } from "../config/env";
import { systemPrisma as prisma } from "../config/prisma";
import { runWithTenant } from "../config/tenantContext";
import { logger } from "../utils/logger";
import { IWhatsappClient } from "../whatsapp/client.interface";
import {
  WhatsappPermanentError,
  WhatsappTokenError,
  WhatsappTransientError,
} from "../whatsapp/errors";
import { encryptWhatsappToken } from "../whatsapp/tokenCrypto";
import { whatsappRepository } from "../repositories/whatsapp.repository";
import { getBullMqConnectionOptions } from "./connection";
import {
  WHATSAPP_OUTBOUND_JOB,
  WhatsappOutboundJobData,
} from "./whatsappOutbound.queue";
import {
  checkHotelNumberRateLimit,
  createWhatsappOutboundWorker,
} from "./whatsappOutbound.worker";

async function waitForCondition(
  predicate: () => Promise<boolean> | boolean,
  timeoutMs = 5000,
  intervalMs = 30
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition`);
}

describe("WhatsApp Outbound Queue, Worker, 24h Window & Retries", () => {
  const ISOLATED_HOTEL_ID = "aaaaaaaa-aaaa-4000-8000-000000000001";
  const ISOLATED_PHONE_NUMBER_ID = `outbound_wa_${Date.now()}`;
  const REAL_TOKEN = "EAAB_REAL_OUTBOUND_SECRET_TOKEN_XYZ";
  const createdCustomerIds: string[] = [];
  const createdMessageIds: string[] = [];
  const redisClient = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 3 });

  beforeAll(async () => {
    await prisma.restaurant.upsert({
      where: { id: ISOLATED_HOTEL_ID },
      create: {
        id: ISOLATED_HOTEL_ID,
        name: "Outbound Worker Test Hotel",
        slug: "outbound-worker-test-hotel",
        currency: "PKR",
        timezone: "Asia/Karachi",
        is_active: true,
      },
      update: { is_active: true },
    });

    await prisma.restaurantWhatsapp.upsert({
      where: { restaurant_id: ISOLATED_HOTEL_ID },
      create: {
        restaurant_id: ISOLATED_HOTEL_ID,
        phone_number_id: ISOLATED_PHONE_NUMBER_ID,
        waba_id: "waba_outbound_test",
        access_token_enc: encryptWhatsappToken(REAL_TOKEN),
      },
      update: {
        phone_number_id: ISOLATED_PHONE_NUMBER_ID,
        access_token_enc: encryptWhatsappToken(REAL_TOKEN),
      },
    });
  });

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    if (createdMessageIds.length > 0) {
      await prisma.message.deleteMany({
        where: { id: { in: createdMessageIds } },
      });
    }
    if (createdCustomerIds.length > 0) {
      await prisma.customer.deleteMany({
        where: { id: { in: createdCustomerIds } },
      });
    }
    await prisma.restaurantWhatsapp.deleteMany({
      where: { restaurant_id: ISOLATED_HOTEL_ID },
    });
    await prisma.restaurant.deleteMany({
      where: { id: ISOLATED_HOTEL_ID },
    });
    if (redisClient.status !== "end" && redisClient.status !== "close") {
      await redisClient.quit();
    }
  });

  function makeIsolatedQueueName(label: string): string {
    return `whatsapp-outbound-test-${label}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  }

  it("records last_inbound_at on customer upsert and sends outbound text saving it to messages", async () => {
    const phone = `+92300${Math.floor(1000000 + Math.random() * 8999999)}`;
    const customer = await runWithTenant(ISOLATED_HOTEL_ID, () =>
      whatsappRepository.upsertCustomerByPhone(
        ISOLATED_HOTEL_ID,
        phone,
        "Outbound Happy Customer"
      )
    );
    createdCustomerIds.push(customer.id);
    expect(customer.last_inbound_at).toBeInstanceOf(Date);

    const fakeWaMessageId = `wamid.out.${crypto.randomUUID()}`;
    const fakeClient: IWhatsappClient = {
      sendText: vi.fn().mockResolvedValue({ status: "sent", waMessageId: fakeWaMessageId }),
      sendButtons: vi.fn(),
      sendList: vi.fn(),
      markAsRead: vi.fn(),
      downloadMedia: vi.fn(),
    };

    const logSpyError = vi.spyOn(logger, "error");
    const logSpyInfo = vi.spyOn(logger, "info");

    const queueName = makeIsolatedQueueName("happy");
    const queue = new Queue<WhatsappOutboundJobData>(queueName, {
      connection: getBullMqConnectionOptions(),
    });
    const workerHandle = createWhatsappOutboundWorker({
      queueName,
      whatsappClient: fakeClient,
    });
    await workerHandle.worker.waitUntilReady();

    try {
      const job = await queue.add(WHATSAPP_OUTBOUND_JOB, {
        kind: "text",
        restaurantId: ISOLATED_HOTEL_ID,
        customerId: customer.id,
        body: "Order received!",
      });

      await waitForCondition(async () => {
        const refreshed = await queue.getJob(job.id!);
        return (await refreshed?.getState()) === "completed";
      });

      expect(fakeClient.sendText).toHaveBeenCalledWith(
        expect.objectContaining({
          phoneNumberId: ISOLATED_PHONE_NUMBER_ID,
          accessToken: REAL_TOKEN,
          to: phone,
          body: "Order received!",
        })
      );

      const savedMsg = await prisma.message.findUnique({
        where: { wa_message_id: fakeWaMessageId },
      });
      expect(savedMsg).not.toBeNull();
      if (savedMsg) createdMessageIds.push(savedMsg.id);
      expect(savedMsg?.direction).toBe("outbound");
      expect(savedMsg?.type).toBe("text");
      expect(savedMsg?.body).toBe("Order received!");
      expect(savedMsg?.restaurant_id).toBe(ISOLATED_HOTEL_ID);

      const allLogs = JSON.stringify([...logSpyInfo.mock.calls, ...logSpyError.mock.calls]);
      expect(allLogs).not.toContain(REAL_TOKEN);
    } finally {
      await workerHandle.close();
      await queue.obliterate({ force: true });
      await queue.close();
    }
  });

  it("refuses outbound message when 24h window is closed and stores nothing", async () => {
    const phone = `+92300${Math.floor(1000000 + Math.random() * 8999999)}`;
    const closedDate = new Date(Date.now() - 25 * 60 * 60 * 1000);
    const customer = await runWithTenant(ISOLATED_HOTEL_ID, () =>
      whatsappRepository.upsertCustomerByPhone(
        ISOLATED_HOTEL_ID,
        phone,
        "Closed Window Customer",
        "en",
        closedDate
      )
    );
    createdCustomerIds.push(customer.id);

    const fakeClient: IWhatsappClient = {
      sendText: vi.fn().mockResolvedValue({ status: "window_closed" }),
      sendButtons: vi.fn(),
      sendList: vi.fn(),
      markAsRead: vi.fn(),
      downloadMedia: vi.fn(),
    };

    const queueName = makeIsolatedQueueName("window");
    const queue = new Queue<WhatsappOutboundJobData>(queueName, {
      connection: getBullMqConnectionOptions(),
    });
    const workerHandle = createWhatsappOutboundWorker({
      queueName,
      whatsappClient: fakeClient,
    });
    await workerHandle.worker.waitUntilReady();

    try {
      const job = await queue.add(WHATSAPP_OUTBOUND_JOB, {
        kind: "text",
        restaurantId: ISOLATED_HOTEL_ID,
        customerId: customer.id,
        body: "Too late",
      });

      await waitForCondition(async () => {
        const refreshed = await queue.getJob(job.id!);
        return (await refreshed?.getState()) === "completed";
      });

      const msgs = await prisma.message.findMany({
        where: { customer_id: customer.id },
      });
      expect(msgs).toHaveLength(0);
    } finally {
      await workerHandle.close();
      await queue.obliterate({ force: true });
      await queue.close();
    }
  });

  it("retries on 5xx temporary error with backoff and succeeds on next attempt", async () => {
    const phone = `+92300${Math.floor(1000000 + Math.random() * 8999999)}`;
    const customer = await runWithTenant(ISOLATED_HOTEL_ID, () =>
      whatsappRepository.upsertCustomerByPhone(
        ISOLATED_HOTEL_ID,
        phone,
        "Retry Customer"
      )
    );
    createdCustomerIds.push(customer.id);

    const waIdAfterRetry = `wamid.retry.${crypto.randomUUID()}`;
    const sendTextMock = vi
      .fn()
      .mockRejectedValueOnce(new WhatsappTransientError("HTTP 503 Service Unavailable", 503))
      .mockResolvedValueOnce({ status: "sent", waMessageId: waIdAfterRetry });

    const fakeClient: IWhatsappClient = {
      sendText: sendTextMock,
      sendButtons: vi.fn(),
      sendList: vi.fn(),
      markAsRead: vi.fn(),
      downloadMedia: vi.fn(),
    };

    const queueName = makeIsolatedQueueName("retry");
    const queue = new Queue<WhatsappOutboundJobData>(queueName, {
      connection: getBullMqConnectionOptions(),
    });
    const workerHandle = createWhatsappOutboundWorker({
      queueName,
      whatsappClient: fakeClient,
    });
    await workerHandle.worker.waitUntilReady();

    try {
      const job = await queue.add(
        WHATSAPP_OUTBOUND_JOB,
        {
          kind: "text",
          restaurantId: ISOLATED_HOTEL_ID,
          customerId: customer.id,
          body: "Retry test",
        },
        {
          attempts: 3,
          backoff: { type: "fixed", delay: 100 },
        }
      );

      await waitForCondition(async () => {
        const refreshed = await queue.getJob(job.id!);
        return (await refreshed?.getState()) === "completed";
      });

      expect(sendTextMock).toHaveBeenCalledTimes(2);
      const saved = await prisma.message.findUnique({ where: { wa_message_id: waIdAfterRetry } });
      expect(saved).not.toBeNull();
      if (saved) createdMessageIds.push(saved.id);
    } finally {
      await workerHandle.close();
      await queue.obliterate({ force: true });
      await queue.close();
    }
  });

  it("stops retrying immediately on invalid/expired token and logs clear error without exposing token", async () => {
    const phone = `+92300${Math.floor(1000000 + Math.random() * 8999999)}`;
    const customer = await runWithTenant(ISOLATED_HOTEL_ID, () =>
      whatsappRepository.upsertCustomerByPhone(
        ISOLATED_HOTEL_ID,
        phone,
        "Bad Token Customer"
      )
    );
    createdCustomerIds.push(customer.id);

    const errorSpy = vi.spyOn(logger, "error").mockImplementation(() => logger);
    const sendTextMock = vi
      .fn()
      .mockRejectedValue(new WhatsappTokenError("Invalid OAuth access token", 401, 190));

    const fakeClient: IWhatsappClient = {
      sendText: sendTextMock,
      sendButtons: vi.fn(),
      sendList: vi.fn(),
      markAsRead: vi.fn(),
      downloadMedia: vi.fn(),
    };

    const queueName = makeIsolatedQueueName("badtoken");
    const queue = new Queue<WhatsappOutboundJobData>(queueName, {
      connection: getBullMqConnectionOptions(),
    });
    const workerHandle = createWhatsappOutboundWorker({
      queueName,
      whatsappClient: fakeClient,
    });
    await workerHandle.worker.waitUntilReady();

    try {
      const job = await queue.add(
        WHATSAPP_OUTBOUND_JOB,
        {
          kind: "text",
          restaurantId: ISOLATED_HOTEL_ID,
          customerId: customer.id,
          body: "Should not retry",
        },
        {
          attempts: 5,
          backoff: { type: "fixed", delay: 100 },
        }
      );

      await waitForCondition(async () => {
        const refreshed = await queue.getJob(job.id!);
        return (await refreshed?.getState()) === "failed";
      });

      expect(sendTextMock).toHaveBeenCalledTimes(1);

      const errorCallsJson = JSON.stringify(errorSpy.mock.calls);
      expect(errorCallsJson).toContain(
        `WhatsApp token invalid or expired for hotel ${ISOLATED_HOTEL_ID}`
      );
      expect(errorCallsJson).not.toContain(REAL_TOKEN);
    } finally {
      await workerHandle.close();
      await queue.obliterate({ force: true });
      await queue.close();
    }
  });

  it("stops retrying immediately on permanent invalid recipient error", async () => {
    const phone = `+92300${Math.floor(1000000 + Math.random() * 8999999)}`;
    const customer = await runWithTenant(ISOLATED_HOTEL_ID, () =>
      whatsappRepository.upsertCustomerByPhone(
        ISOLATED_HOTEL_ID,
        phone,
        "Bad Recipient Customer"
      )
    );
    createdCustomerIds.push(customer.id);

    const sendTextMock = vi
      .fn()
      .mockRejectedValue(new WhatsappPermanentError("Message undeliverable", 400, 131026));

    const fakeClient: IWhatsappClient = {
      sendText: sendTextMock,
      sendButtons: vi.fn(),
      sendList: vi.fn(),
      markAsRead: vi.fn(),
      downloadMedia: vi.fn(),
    };

    const queueName = makeIsolatedQueueName("badrecip");
    const queue = new Queue<WhatsappOutboundJobData>(queueName, {
      connection: getBullMqConnectionOptions(),
    });
    const workerHandle = createWhatsappOutboundWorker({
      queueName,
      whatsappClient: fakeClient,
    });
    await workerHandle.worker.waitUntilReady();

    try {
      const job = await queue.add(
        WHATSAPP_OUTBOUND_JOB,
        {
          kind: "text",
          restaurantId: ISOLATED_HOTEL_ID,
          customerId: customer.id,
          body: "Should fail once",
        },
        {
          attempts: 5,
          backoff: { type: "fixed", delay: 100 },
        }
      );

      await waitForCondition(async () => {
        const refreshed = await queue.getJob(job.id!);
        return (await refreshed?.getState()) === "failed";
      });

      expect(sendTextMock).toHaveBeenCalledTimes(1);
    } finally {
      await workerHandle.close();
      await queue.obliterate({ force: true });
      await queue.close();
    }
  });

  it("enforces per-hotel-number rate limits independently in Redis", async () => {
    const phoneA = `test_rl_a_${Date.now()}`;
    const phoneB = `test_rl_b_${Date.now()}`;

    const a1 = await checkHotelNumberRateLimit(redisClient, phoneA, 2, 2000);
    const a2 = await checkHotelNumberRateLimit(redisClient, phoneA, 2, 2000);
    const a3 = await checkHotelNumberRateLimit(redisClient, phoneA, 2, 2000);
    const b1 = await checkHotelNumberRateLimit(redisClient, phoneB, 2, 2000);

    expect(a1.allowed).toBe(true);
    expect(a2.allowed).toBe(true);
    expect(a3.allowed).toBe(false);
    expect(a3.retryAfterMs).toBeGreaterThan(0);
    expect(b1.allowed).toBe(true);

    await redisClient.del(`wa:outbound:rl:${phoneA}`, `wa:outbound:rl:${phoneB}`);
  });
});
