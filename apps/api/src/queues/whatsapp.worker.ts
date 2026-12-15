import crypto from "crypto";
import { Job, UnrecoverableError, Worker } from "bullmq";
import Redis from "ioredis";
import * as botRunner from "../bot/botRunner";
import { normalizeBotLanguage, t } from "../bot/i18n";
import { env } from "../config/env";
import { runWithLogContext } from "../config/requestContext";
import { captureExhaustedJobException } from "../config/sentry";
import { runWithTenantIfAbsent } from "../config/tenantContext";
import { BotRepository, botRepository } from "../repositories/bot.repository";
import { logger } from "../utils/logger";
import { maskPhone, sanitizeErrorForLog } from "../utils/mask";
import { isCustomerWindowOpen } from "../whatsapp/metaClient";
import { getBullMqConnectionOptions } from "./connection";
import { withConversationLock } from "./conversationLock";
import {
  WHATSAPP_INBOUND_QUEUE,
  WhatsappInboundJobData,
} from "./whatsapp.queue";
import { enqueueOutboundMessage, WhatsappOutboundJobData } from "./whatsappOutbound.queue";

export interface InboundWorkerDeps {
  handleInbound?: (jobData: WhatsappInboundJobData) => Promise<unknown>;
  botRepo?: BotRepository;
  enqueueOutbound?: (data: WhatsappOutboundJobData) => Promise<string>;
}

export async function processWhatsappInboundJob(
  job: Job<WhatsappInboundJobData>,
  lockRedis: Redis,
  deps: Pick<InboundWorkerDeps, "handleInbound"> = {}
): Promise<void> {
  const { restaurantId, customerId, messageId, waMessageId, messageType } = job.data;
  const handleInbound = deps.handleInbound ?? botRunner.handleInboundMessage;

  await withConversationLock(lockRedis, restaurantId, customerId, async () => {
    logger.info(
      {
        restaurantId,
        customerId,
        messageId,
        waMessageId,
        messageType,
      },
      "message received"
    );

    try {
      await handleInbound(job.data);
    } catch (err) {
      logger.error(
        {
          jobId: job.id,
          restaurantId,
          customerId,
          messageId,
          waMessageId,
          attemptsMade: job.attemptsMade,
          error: sanitizeErrorForLog(err),
        },
        "Error processing inbound WhatsApp message"
      );
      throw err;
    }
  });
}

/**
 * Sends a short apology to the customer ONCE after all retries for a temporary error
 * are exhausted, provided the 24-hour customer service window is open. Never throws.
 */
export async function sendTemporaryFailureApology(
  jobData: WhatsappInboundJobData,
  lockRedis: Redis,
  deps: Pick<InboundWorkerDeps, "botRepo" | "enqueueOutbound"> = {}
): Promise<boolean> {
  const botRepo = deps.botRepo ?? botRepository;
  const enqueueOutbound = deps.enqueueOutbound ?? enqueueOutboundMessage;
  const { restaurantId, customerId, messageId, waMessageId } = jobData;

  return runWithTenantIfAbsent(restaurantId, async () => {
    try {
      const dedupeKey = `wa:bot:apology:${restaurantId}:${messageId}`;
    const acquired = await lockRedis.set(dedupeKey, "1", "EX", 86_400, "NX");
    if (acquired !== "OK") {
      return false;
    }

    const [customer, hotel] = await Promise.all([
      botRepo.findCustomerForBot(restaurantId, customerId),
      botRepo.getHotelSettingsForBot(restaurantId),
    ]);

    if (!customer || !hotel) {
      return false;
    }

    if (!isCustomerWindowOpen(customer.last_inbound_at)) {
      logger.warn(
        {
          restaurantId,
          customerId,
          messageId,
          waMessageId,
          phone: maskPhone(customer.phone),
        },
        "Skipping temporary-failure apology: 24-hour customer service window is closed"
      );
      return false;
    }

    const lang = normalizeBotLanguage(customer.language || hotel.default_language);
    await enqueueOutbound({
      kind: "text",
      restaurantId,
      customerId,
      body: t(lang, "errors.temporaryFailure"),
    });

    logger.info(
      {
        restaurantId,
        customerId,
        messageId,
        waMessageId,
        phone: maskPhone(customer.phone),
        language: lang,
      },
      "Sent temporary-failure apology to customer"
    );
    return true;
  } catch (err) {
      logger.error(
        {
          restaurantId,
          customerId,
          messageId,
          waMessageId,
          error: sanitizeErrorForLog(err),
        },
        "Failed while attempting to send temporary-failure apology (non-fatal)"
      );
      return false;
    }
  });
}

export async function handleFailedInboundJob(
  job: Job<WhatsappInboundJobData> | undefined,
  err: Error,
  lockRedis: Redis,
  deps: Pick<InboundWorkerDeps, "botRepo" | "enqueueOutbound"> = {}
): Promise<void> {
  try {
    logger.error(
      {
        jobId: job?.id,
        restaurantId: job?.data?.restaurantId,
        customerId: job?.data?.customerId,
        messageId: job?.data?.messageId,
        waMessageId: job?.data?.waMessageId,
        attemptsMade: job?.attemptsMade,
        error: sanitizeErrorForLog(err),
      },
      "WhatsApp inbound job failed"
    );

    if (!job?.data) return;

    const maxAttempts = job.opts?.attempts ?? 1;
    const retriesExhausted = job.attemptsMade >= maxAttempts;
    if (retriesExhausted && !(err instanceof UnrecoverableError)) {
      await sendTemporaryFailureApology(job.data, lockRedis, deps);
    }
  } catch (handlerErr) {
    logger.error(
      {
        jobId: job?.id,
        messageId: job?.data?.messageId,
        error: sanitizeErrorForLog(handlerErr),
      },
      "Unexpected error in inbound failed-job handler (non-fatal)"
    );
  }
}

export interface WhatsappWorkerHandle {
  worker: Worker<WhatsappInboundJobData>;
  close: () => Promise<void>;
}

export interface CreateWhatsappWorkerOptions extends InboundWorkerDeps {
  concurrency?: number;
  queueName?: string;
}

export function createWhatsappWorker(
  concurrencyOrOptions: number | CreateWhatsappWorkerOptions = 10
): WhatsappWorkerHandle {
  const options: CreateWhatsappWorkerOptions =
    typeof concurrencyOrOptions === "number"
      ? { concurrency: concurrencyOrOptions }
      : concurrencyOrOptions;
  const concurrency = options.concurrency ?? 10;
  const queueName = options.queueName ?? WHATSAPP_INBOUND_QUEUE;

  const lockRedis = new Redis(env.REDIS_URL, {
    maxRetriesPerRequest: 3,
    enableReadyCheck: true,
    retryStrategy(times) {
      if (env.NODE_ENV === "test") return null;
      return Math.min(times * 200, 5000);
    },
  });

  lockRedis.on("error", (err) => {
    logger.error({ error: sanitizeErrorForLog(err) }, "Worker lock Redis connection error");
  });

  const worker = new Worker<WhatsappInboundJobData>(
    queueName,
    async (job) =>
      runWithLogContext(
        {
          requestId: job.data.requestId ?? String(job.id ?? crypto.randomUUID()),
          restaurantId: job.data.restaurantId,
        },
        () => processWhatsappInboundJob(job, lockRedis, options)
      ),
    {
      connection: getBullMqConnectionOptions(),
      concurrency,
    }
  );

  worker.on("failed", (job, err) => {
    void runWithLogContext(
      {
        requestId: job?.data?.requestId ?? (job?.id ? String(job.id) : undefined),
        restaurantId: job?.data?.restaurantId,
      },
      async () => {
        captureExhaustedJobException(queueName, job, err);
        await handleFailedInboundJob(job, err, lockRedis, options);
      }
    );
  });

  worker.on("error", (err) => {
    logger.error({ error: sanitizeErrorForLog(err) }, "WhatsApp BullMQ worker error");
  });

  const close = async () => {
    await worker.close();
    if (lockRedis.status !== "end" && lockRedis.status !== "close") {
      await lockRedis.quit();
    }
  };

  return { worker, close };
}
