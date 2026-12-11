import { Job, Worker } from "bullmq";
import Redis from "ioredis";
import * as botRunner from "../bot/botRunner";
import { env } from "../config/env";
import { logger } from "../utils/logger";
import { getBullMqConnectionOptions } from "./connection";
import { withConversationLock } from "./conversationLock";
import {
  WHATSAPP_INBOUND_QUEUE,
  WhatsappInboundJobData,
} from "./whatsapp.queue";

export async function processWhatsappInboundJob(
  job: Job<WhatsappInboundJobData>,
  lockRedis: Redis
): Promise<void> {
  const { restaurantId, customerId, messageId, waMessageId, messageType } = job.data;

  await withConversationLock(lockRedis, restaurantId, customerId, async () => {
    logger.info(
      {
        restaurantId,
        messageId,
        waMessageId,
        messageType,
      },
      "message received"
    );

    await botRunner.handleInboundMessage(job.data);
  });
}

export interface WhatsappWorkerHandle {
  worker: Worker<WhatsappInboundJobData>;
  close: () => Promise<void>;
}

export function createWhatsappWorker(concurrency = 10): WhatsappWorkerHandle {
  const lockRedis = new Redis(env.REDIS_URL, {
    maxRetriesPerRequest: 3,
    enableReadyCheck: true,
    retryStrategy(times) {
      if (env.NODE_ENV === "test") return null;
      return Math.min(times * 200, 5000);
    },
  });

  lockRedis.on("error", (err) => {
    logger.error({ err }, "Worker lock Redis connection error");
  });

  const worker = new Worker<WhatsappInboundJobData>(
    WHATSAPP_INBOUND_QUEUE,
    async (job) => processWhatsappInboundJob(job, lockRedis),
    {
      connection: getBullMqConnectionOptions(),
      concurrency,
    }
  );

  worker.on("failed", (job, err) => {
    logger.error(
      {
        err,
        jobId: job?.id,
        restaurantId: job?.data?.restaurantId,
        messageId: job?.data?.messageId,
        attemptsMade: job?.attemptsMade,
      },
      "WhatsApp inbound job failed"
    );
  });

  worker.on("error", (err) => {
    logger.error({ err }, "WhatsApp BullMQ worker error");
  });

  const close = async () => {
    await worker.close();
    if (lockRedis.status !== "end" && lockRedis.status !== "close") {
      await lockRedis.quit();
    }
  };

  return { worker, close };
}
