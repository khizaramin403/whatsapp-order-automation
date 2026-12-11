import crypto from "crypto";
import { describe, it, expect, beforeEach, afterAll, vi } from "vitest";
import { Queue } from "bullmq";
import Redis from "ioredis";
import { env } from "../config/env";
import { prisma } from "../config/prisma";
import { logger } from "../utils/logger";
import { FIXTURE_HOTEL_A } from "../test/multiTenantFixture";
import { IWhatsappClient } from "../whatsapp/client.interface";
import { WhatsappPermanentError, WhatsappTokenError, WhatsappTransientError } from "../whatsapp/errors";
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
  const REAL_TOKEN = "EAAB_REAL_OUTBOUND_SECRET_TOKEN_XYZ";
  const createdCustomerIds: string[] = [];
  const createdMessageIds: string[] = [];
  const redisClient = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 3 });

  let originalAccessTokenEnc: string;

  beforeEach(async () => {
    vi.restoreAllMocks();
    const existing = await prisma.restaurantWhatsapp.findUniqueOrThrow({
      where: { restaurant_id: FIXTURE_HOTEL_A.id },
    });
    originalAccessTokenEnc = existing.access_token_enc;

    await prisma.restaurantWhatsapp.update({
      where: { restaurant_id: FIXTURE_HOTEL_A.id },
      data: { access_token_enc: encryptWhatsappToken(REAL_TOKEN) },
    });
  });

  afterAll(async () => {
    if (originalAccessTokenEnc) {
      await prisma.restaurantWhatsapp.update({
        where: { restaurant_id: FIXTURE_HOTEL_A.id },
        data: { access_token_enc: originalAccessTokenEnc },
      });
    }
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
    if (redisClient.status !== "end" && redisClient.status !== "close") {
      await redisClient.quit();
    }
  });

  it("records last_inbound_at on customer upsert and sends outbound text saving it to messages", async () => {
    const phone = `+92300${Math.floor(1000000 + Math.random() * 8999999)}`;
    const customer = await whatsappRepository.upsertCustomerByPhone(
      FIXTURE_HOTEL_A.id,
      phone,
      "Outbound Happy Customer"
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

    const queue = new Queue<WhatsappOutboundJobData>("whatsapp-outbound", {
      connection: getBullMqConnectionOptions(),
    });
    const workerHandle = createWhatsappOutboundWorker({ whatsappClient: fakeClient });
    await workerHandle.worker.waitUntilReady();

    try {
      const job = await queue.add(WHATSAPP_OUTBOUND_JOB, {
        kind: "text",
        restaurantId: FIXTURE_HOTEL_A.id,
        customerId: customer.id,
        body: "Order received!",
      });

      await waitForCondition(async () => {
        const refreshed = await queue.getJob(job.id!);
        return (await refreshed?.getState()) === "completed";
      });

      expect(fakeClient.sendText).toHaveBeenCalledWith(
        expect.objectContaining({
          phoneNumberId: FIXTURE_HOTEL_A.whatsapp.phone_number_id,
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
      expect(savedMsg?.restaurant_id).toBe(FIXTURE_HOTEL_A.id);

      const allLogs = JSON.stringify([...logSpyInfo.mock.calls, ...logSpyError.mock.calls]);
      expect(allLogs).not.toContain(REAL_TOKEN);

      await job.remove();
    } finally {
      await workerHandle.close();
      await queue.close();
    }
  });

  it("refuses outbound message when 24h window is closed and stores nothing", async () => {
    const phone = `+92300${Math.floor(1000000 + Math.random() * 8999999)}`;
    const closedDate = new Date(Date.now() - 25 * 60 * 60 * 1000);
    const customer = await whatsappRepository.upsertCustomerByPhone(
      FIXTURE_HOTEL_A.id,
      phone,
      "Closed Window Customer",
      "en",
      closedDate
    );
    createdCustomerIds.push(customer.id);

    const fakeClient: IWhatsappClient = {
      sendText: vi.fn().mockResolvedValue({ status: "window_closed" }),
      sendButtons: vi.fn(),
      sendList: vi.fn(),
      markAsRead: vi.fn(),
      downloadMedia: vi.fn(),
    };

    const queue = new Queue<WhatsappOutboundJobData>("whatsapp-outbound", {
      connection: getBullMqConnectionOptions(),
    });
    const workerHandle = createWhatsappOutboundWorker({ whatsappClient: fakeClient });
    await workerHandle.worker.waitUntilReady();

    try {
      const job = await queue.add(WHATSAPP_OUTBOUND_JOB, {
        kind: "text",
        restaurantId: FIXTURE_HOTEL_A.id,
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
      await job.remove();
    } finally {
      await workerHandle.close();
      await queue.close();
    }
  });

  it("retries on 5xx temporary error with backoff and succeeds on next attempt", async () => {
    const phone = `+92300${Math.floor(1000000 + Math.random() * 8999999)}`;
    const customer = await whatsappRepository.upsertCustomerByPhone(
      FIXTURE_HOTEL_A.id,
      phone,
      "Retry Customer"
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

    const queue = new Queue<WhatsappOutboundJobData>("whatsapp-outbound", {
      connection: getBullMqConnectionOptions(),
    });
    const workerHandle = createWhatsappOutboundWorker({ whatsappClient: fakeClient });
    await workerHandle.worker.waitUntilReady();

    try {
      const job = await queue.add(
        WHATSAPP_OUTBOUND_JOB,
        {
          kind: "text",
          restaurantId: FIXTURE_HOTEL_A.id,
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
      await job.remove();
    } finally {
      await workerHandle.close();
      await queue.close();
    }
  });

  it("stops retrying immediately on invalid/expired token and logs clear error without exposing token", async () => {
    const phone = `+92300${Math.floor(1000000 + Math.random() * 8999999)}`;
    const customer = await whatsappRepository.upsertCustomerByPhone(
      FIXTURE_HOTEL_A.id,
      phone,
      "Bad Token Customer"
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

    const queue = new Queue<WhatsappOutboundJobData>("whatsapp-outbound", {
      connection: getBullMqConnectionOptions(),
    });
    const workerHandle = createWhatsappOutboundWorker({ whatsappClient: fakeClient });
    await workerHandle.worker.waitUntilReady();

    try {
      const job = await queue.add(
        WHATSAPP_OUTBOUND_JOB,
        {
          kind: "text",
          restaurantId: FIXTURE_HOTEL_A.id,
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

      // Must only execute ONCE (no retries!)
      expect(sendTextMock).toHaveBeenCalledTimes(1);

      const errorCallsJson = JSON.stringify(errorSpy.mock.calls);
      expect(errorCallsJson).toContain(
        `WhatsApp token invalid or expired for hotel ${FIXTURE_HOTEL_A.id}`
      );
      expect(errorCallsJson).not.toContain(REAL_TOKEN);

      await job.remove();
    } finally {
      await workerHandle.close();
      await queue.close();
    }
  });

  it("stops retrying immediately on permanent invalid recipient error", async () => {
    const phone = `+92300${Math.floor(1000000 + Math.random() * 8999999)}`;
    const customer = await whatsappRepository.upsertCustomerByPhone(
      FIXTURE_HOTEL_A.id,
      phone,
      "Bad Recipient Customer"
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

    const queue = new Queue<WhatsappOutboundJobData>("whatsapp-outbound", {
      connection: getBullMqConnectionOptions(),
    });
    const workerHandle = createWhatsappOutboundWorker({ whatsappClient: fakeClient });
    await workerHandle.worker.waitUntilReady();

    try {
      const job = await queue.add(
        WHATSAPP_OUTBOUND_JOB,
        {
          kind: "text",
          restaurantId: FIXTURE_HOTEL_A.id,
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
      await job.remove();
    } finally {
      await workerHandle.close();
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
