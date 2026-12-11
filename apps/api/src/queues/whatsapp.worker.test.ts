import { describe, it, expect, afterAll, vi } from "vitest";
import Redis from "ioredis";
import type { Job } from "bullmq";
import { env } from "../config/env";
import { withConversationLock } from "./conversationLock";
import { processWhatsappInboundJob } from "./whatsapp.worker";
import type { WhatsappInboundJobData } from "./whatsapp.queue";
import * as botRunner from "../bot/botRunner";
import { logger } from "../utils/logger";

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
});
