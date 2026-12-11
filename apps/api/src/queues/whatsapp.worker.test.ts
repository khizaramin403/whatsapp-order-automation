import crypto from "crypto";
import { describe, it, expect, afterAll, vi } from "vitest";
import { Queue } from "bullmq";
import Redis from "ioredis";
import type { Job } from "bullmq";
import { env } from "../config/env";
import { getBullMqConnectionOptions } from "./connection";
import { withConversationLock } from "./conversationLock";
import { listFailedInboundJobs, WHATSAPP_INBOUND_JOB } from "./whatsapp.queue";
import type { WhatsappInboundJobData } from "./whatsapp.queue";
import {
  createWhatsappWorker,
  processWhatsappInboundJob,
  sendTemporaryFailureApology,
} from "./whatsapp.worker";
import * as botRunner from "../bot/botRunner";
import { logger } from "../utils/logger";
import { maskSensitiveText, sanitizeErrorForLog } from "../utils/mask";

describe("WhatsApp Worker & Per-Conversation Redis Lock", () => {
  const redisClient = new Redis(env.REDIS_URL, {
    maxRetriesPerRequest: 3,
    enableReadyCheck: true,
  });

  afterAll(async () => {
    if (redisClient.status !== "end" && redisClient.status !== "close") {
      await redisClient.quit();
    }
  });

  it("logs 'message received' with hotel id and message id", async () => {
    const infoSpy = vi.spyOn(logger, "info").mockImplementation(() => logger);
    const botSpy = vi.spyOn(botRunner, "handleInboundMessage").mockResolvedValue(null);

    const fakeJob = {
      id: "job-1",
      data: {
        restaurantId: "11111111-1111-4000-8000-000000000001",
        customerId: "11111111-1111-4000-8000-000000000030",
        messageId: "msg-uuid-123",
        waMessageId: "wamid.worker.123",
        phoneNumberId: "alpha_wa_111",
        messageType: "text",
        body: "Hello",
        receivedAt: new Date().toISOString(),
      },
    } as Job<WhatsappInboundJobData>;

    await processWhatsappInboundJob(fakeJob, redisClient);

    expect(infoSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        restaurantId: "11111111-1111-4000-8000-000000000001",
        messageId: "msg-uuid-123",
      }),
      "message received"
    );
    expect(botSpy).toHaveBeenCalledWith(fakeJob.data);

    botSpy.mockRestore();
    infoSpy.mockRestore();
  });

  it("processes messages of the SAME customer sequentially (never overlapping) and different customers in parallel", async () => {
    const restaurantId = "11111111-1111-4000-8000-000000000001";
    const sameCustomerId = `cust-seq-${Date.now()}`;
    const otherCustomerId = `cust-par-${Date.now()}`;

    const timeline: string[] = [];
    let sameCustomerActive = 0;
    let maxSameCustomerConcurrency = 0;

    // Start two concurrent jobs for sameCustomerId and one for otherCustomerId
    const p1 = withConversationLock(redisClient, restaurantId, sameCustomerId, async () => {
      sameCustomerActive += 1;
      maxSameCustomerConcurrency = Math.max(maxSameCustomerConcurrency, sameCustomerActive);
      timeline.push("c1-m1-start");
      await new Promise((r) => setTimeout(r, 80));
      timeline.push("c1-m1-end");
      sameCustomerActive -= 1;
    });

    const p2 = withConversationLock(redisClient, restaurantId, sameCustomerId, async () => {
      sameCustomerActive += 1;
      maxSameCustomerConcurrency = Math.max(maxSameCustomerConcurrency, sameCustomerActive);
      timeline.push("c1-m2-start");
      await new Promise((r) => setTimeout(r, 40));
      timeline.push("c1-m2-end");
      sameCustomerActive -= 1;
    });

    let otherFinishedBeforeFirstEnded = false;
    const pOther = withConversationLock(redisClient, restaurantId, otherCustomerId, async () => {
      timeline.push("c2-m1-start");
      await new Promise((r) => setTimeout(r, 20));
      if (!timeline.includes("c1-m1-end")) {
        otherFinishedBeforeFirstEnded = true;
      }
      timeline.push("c2-m1-end");
    });

    await Promise.all([p1, p2, pOther]);

    expect(maxSameCustomerConcurrency).toBe(1);
    expect(otherFinishedBeforeFirstEnded).toBe(true);
    expect(timeline.indexOf("c1-m1-end")).toBeLessThan(timeline.indexOf("c1-m2-start"));
  });

  it("serializes quick double messages for the same customer inside processWhatsappInboundJob so state is never overwritten", async () => {
    const restaurantId = `lock-rest-${crypto.randomUUID()}`;
    const customerId = `lock-cust-${crypto.randomUUID()}`;
    const observedStateSnapshots: string[] = [];
    let currentState = "MENU";

    const fakeHandleInbound = vi.fn(async (jobData: WhatsappInboundJobData) => {
      const before = currentState;
      if (jobData.body === "1") {
        await new Promise((r) => setTimeout(r, 60));
        currentState = "CART";
      } else if (jobData.body === "2") {
        currentState = `${before}->CONFIRMED`;
      }
      observedStateSnapshots.push(`${jobData.body}:saw=${before},after=${currentState}`);
      return null;
    });

    const job1 = {
      id: "dbl-1",
      data: {
        restaurantId,
        customerId,
        messageId: "msg-dbl-1",
        waMessageId: "wamid.dbl.1",
        phoneNumberId: "pn-dbl",
        messageType: "text",
        body: "1",
        receivedAt: new Date().toISOString(),
      },
    } as Job<WhatsappInboundJobData>;

    const job2 = {
      id: "dbl-2",
      data: {
        restaurantId,
        customerId,
        messageId: "msg-dbl-2",
        waMessageId: "wamid.dbl.2",
        phoneNumberId: "pn-dbl",
        messageType: "text",
        body: "2",
        receivedAt: new Date().toISOString(),
      },
    } as Job<WhatsappInboundJobData>;

    // Fire job1 then job2 nearly simultaneously
    await Promise.all([
      processWhatsappInboundJob(job1, redisClient, { handleInbound: fakeHandleInbound }),
      (async () => {
        await new Promise((r) => setTimeout(r, 10));
        await processWhatsappInboundJob(job2, redisClient, { handleInbound: fakeHandleInbound });
      })(),
    ]);

    expect(observedStateSnapshots).toEqual([
      "1:saw=MENU,after=CART",
      "2:saw=CART,after=CART->CONFIRMED",
    ]);
  });

  it("keeps the worker alive when a job exhausts retries, logs masked errors with message id, inspects failed jobs, and apologizes once if window is open", async () => {
    const queueName = `whatsapp-inbound-resilience-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const queue = new Queue<WhatsappInboundJobData>(queueName, {
      connection: getBullMqConnectionOptions(),
    });

    const restaurantId = `res-rest-${crypto.randomUUID()}`;
    const customerId = `res-cust-${crypto.randomUUID()}`;
    const secretToken = "EAAB_SUPER_SECRET_WORKER_TOKEN_987654";
    const fullPhone = "+923009876543";
    const sentApologies: Array<{ body: string; restaurantId: string; customerId: string }> = [];

    const errorSpy = vi.spyOn(logger, "error").mockImplementation(() => logger);
    const processedSecond: string[] = [];

    const fakeBotRepo = {
      findCustomerForBot: vi.fn(async () => ({
        id: customerId,
        restaurant_id: restaurantId,
        phone: fullPhone,
        language: "ur-Latn",
        last_address: null,
        last_inbound_at: new Date(), // 24h window OPEN
      })),
      getHotelSettingsForBot: vi.fn(async () => ({
        id: restaurantId,
        name: "Resilience Hotel",
        currency: "PKR",
        default_language: "en",
      })),
    };

    const workerHandle = createWhatsappWorker({
      queueName,
      concurrency: 2,
      botRepo: fakeBotRepo as never,
      enqueueOutbound: async (data) => {
        if (data.kind === "text") {
          sentApologies.push({
            body: data.body,
            restaurantId: data.restaurantId,
            customerId: data.customerId,
          });
        }
        return `apology-${sentApologies.length}`;
      },
      handleInbound: async (jobData) => {
        if (jobData.messageId === "msg-fail-1") {
          throw new Error(`Transient upstream failure for ${fullPhone} with ${secretToken}`);
        }
        processedSecond.push(jobData.messageId);
        return null;
      },
    });
    await workerHandle.worker.waitUntilReady();

    try {
      await queue.add(
        WHATSAPP_INBOUND_JOB,
        {
          restaurantId,
          customerId,
          messageId: "msg-fail-1",
          waMessageId: "wamid.fail.1",
          phoneNumberId: "pn-res",
          messageType: "text",
          body: "hi",
          receivedAt: new Date().toISOString(),
        },
        {
          jobId: "msg-fail-1",
          attempts: 2,
          backoff: { type: "fixed", delay: 30 },
        }
      );

      // Wait until the exhausted job enters BullMQ's failed list
      const deadline = Date.now() + 8000;
      let failedList = await listFailedInboundJobs(0, 10, queue);
      while (failedList.length === 0 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 40));
        failedList = await listFailedInboundJobs(0, 10, queue);
      }

      // Now submit a healthy second job to verify the worker did not crash
      const healthyJob = await queue.add(
        WHATSAPP_INBOUND_JOB,
        {
          restaurantId,
          customerId: `res-cust-ok-${crypto.randomUUID()}`,
          messageId: "msg-ok-2",
          waMessageId: "wamid.ok.2",
          phoneNumberId: "pn-res",
          messageType: "text",
          body: "menu",
          receivedAt: new Date().toISOString(),
        },
        { jobId: "msg-ok-2" }
      );

      const okDeadline = Date.now() + 5000;
      while (processedSecond.length === 0 && Date.now() < okDeadline) {
        await new Promise((r) => setTimeout(r, 30));
      }
      expect(processedSecond).toEqual(["msg-ok-2"]);
      expect(healthyJob.id).toBe("msg-ok-2");

      // Inspectable failed list has masked failure reason & exact message id
      expect(failedList).toHaveLength(1);
      expect(failedList[0]).toMatchObject({
        jobId: "msg-fail-1",
        restaurantId,
        customerId,
        messageId: "msg-fail-1",
        waMessageId: "wamid.fail.1",
        attemptsMade: 2,
      });
      expect(failedList[0]!.failedReason).not.toContain(fullPhone);
      expect(failedList[0]!.failedReason).not.toContain(secretToken);
      expect(failedList[0]!.failedReason).toContain("+92300****543");
      expect(failedList[0]!.failedReason).toContain("EAAB****7654");

      // Logged errors never contain the unmasked phone or token and always include messageId
      const serializedLogs = JSON.stringify(errorSpy.mock.calls);
      expect(serializedLogs).not.toContain(fullPhone);
      expect(serializedLogs).not.toContain(secretToken);
      expect(serializedLogs).toContain("msg-fail-1");
      expect(serializedLogs).toContain("wamid.fail.1");

      // Customer got a localized Roman Urdu apology ONCE after retries exhausted
      expect(sentApologies).toHaveLength(1);
      expect(sentApologies[0]!.body).toContain("aarzi masla");

      // Calling sendTemporaryFailureApology again for the same messageId is deduplicated
      const secondTry = await sendTemporaryFailureApology(
        {
          restaurantId,
          customerId,
          messageId: "msg-fail-1",
          waMessageId: "wamid.fail.1",
          phoneNumberId: "pn-res",
          messageType: "text",
          body: "hi",
          receivedAt: new Date().toISOString(),
        },
        redisClient,
        { botRepo: fakeBotRepo as never, enqueueOutbound: async () => "never" }
      );
      expect(secondTry).toBe(false);
    } finally {
      errorSpy.mockRestore();
      await redisClient.del(`wa:bot:apology:${restaurantId}:msg-fail-1`);
      await workerHandle.close();
      await queue.obliterate({ force: true });
      await queue.close();
    }
  });

  it("does NOT send an apology when the 24-hour customer window is closed", async () => {
    const restaurantId = `closed-win-rest-${crypto.randomUUID()}`;
    const customerId = `closed-win-cust-${crypto.randomUUID()}`;
    const enqueueSpy = vi.fn(async () => "never");

    const fakeBotRepo = {
      findCustomerForBot: vi.fn(async () => ({
        id: customerId,
        restaurant_id: restaurantId,
        phone: "+923001234567",
        language: "en",
        last_address: null,
        last_inbound_at: new Date(Date.now() - 25 * 60 * 60 * 1000), // CLOSED
      })),
      getHotelSettingsForBot: vi.fn(async () => ({
        id: restaurantId,
        name: "Closed Window Hotel",
        currency: "PKR",
        default_language: "en",
      })),
    };

    try {
      const sent = await sendTemporaryFailureApology(
        {
          restaurantId,
          customerId,
          messageId: "msg-closed-win",
          waMessageId: "wamid.closed.win",
          phoneNumberId: "pn-cw",
          messageType: "text",
          body: "hi",
          receivedAt: new Date().toISOString(),
        },
        redisClient,
        { botRepo: fakeBotRepo as never, enqueueOutbound: enqueueSpy }
      );

      expect(sent).toBe(false);
      expect(enqueueSpy).not.toHaveBeenCalled();
    } finally {
      await redisClient.del(`wa:bot:apology:${restaurantId}:msg-closed-win`);
    }
  });

  it("masks phone numbers, bearer tokens, Meta tokens, and hex keys in text & error sanitization helpers", () => {
    const raw =
      "Authorization Bearer my.jwt.token_abc failed for EAAK1234567890SECRETTOKEN on +923001234567 with key 0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    const masked = maskSensitiveText(raw);
    expect(masked).not.toContain("my.jwt.token_abc");
    expect(masked).not.toContain("EAAK1234567890SECRETTOKEN");
    expect(masked).not.toContain("+923001234567");
    expect(masked).not.toContain("0123456789abcdef0123456789abcdef");
    expect(masked).toContain("+92300****567");
    expect(masked).toContain("Bearer [REDACTED]");
    expect(masked).toContain("[REDACTED_KEY]");

    const sanitized = sanitizeErrorForLog(new Error(raw));
    expect(sanitized.name).toBe("Error");
    expect(sanitized.message).not.toContain("+923001234567");
    expect(sanitized.message).not.toContain("EAAK1234567890SECRETTOKEN");
  });
});
