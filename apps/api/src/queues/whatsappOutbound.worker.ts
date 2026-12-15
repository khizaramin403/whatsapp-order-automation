import crypto from "crypto";
import { DelayedError, Job, UnrecoverableError, Worker } from "bullmq";
import Redis from "ioredis";
import { env } from "../config/env";
import { runWithLogContext } from "../config/requestContext";
import { captureExhaustedJobException } from "../config/sentry";
import { runWithTenantIfAbsent } from "../config/tenantContext";
import {
  WhatsappRepository,
  whatsappRepository,
} from "../repositories/whatsapp.repository";
import { logger } from "../utils/logger";
import { maskPhone, maskSensitiveText, sanitizeErrorForLog } from "../utils/mask";
import { IWhatsappClient, WhatsappSendResult } from "../whatsapp/client.interface";
import {
  WhatsappPermanentError,
  WhatsappTokenError,
  WhatsappValidationError,
} from "../whatsapp/errors";
import { metaWhatsappClient } from "../whatsapp/metaClient";
import { decryptWhatsappToken } from "../whatsapp/tokenCrypto";
import { getBullMqConnectionOptions } from "./connection";
import { withConversationLock } from "./conversationLock";
import {
  WHATSAPP_OUTBOUND_QUEUE,
  WhatsappOutboundJobData,
} from "./whatsappOutbound.queue";

const RATE_LIMIT_LUA = `
local current = redis.call("INCR", KEYS[1])
if current == 1 then
  redis.call("PEXPIRE", KEYS[1], ARGV[1])
end
local pttl = redis.call("PTTL", KEYS[1])
return { current, pttl }
`;

export interface OutboundRateLimitResult {
  allowed: boolean;
  retryAfterMs: number;
}

/**
 * Enforce a per-hotel-number sliding fixed-window rate limit in Redis.
 */
export async function checkHotelNumberRateLimit(
  redisClient: Redis,
  phoneNumberId: string,
  maxRequests: number = env.WA_OUTBOUND_RATE_MAX,
  durationMs: number = env.WA_OUTBOUND_RATE_DURATION_MS
): Promise<OutboundRateLimitResult> {
  const key = `wa:outbound:rl:${phoneNumberId}`;
  const raw = (await redisClient.eval(RATE_LIMIT_LUA, 1, key, String(durationMs))) as [
    number,
    number,
  ];
  const count = Number(raw[0]);
  const pttl = Number(raw[1]);

  if (count > maxRequests) {
    return {
      allowed: false,
      retryAfterMs: Math.max(pttl > 0 ? pttl : durationMs, 50),
    };
  }

  return { allowed: true, retryAfterMs: 0 };
}

function serializeOutboundBody(data: WhatsappOutboundJobData): {
  type: string;
  body: string;
} {
  if (data.kind === "text") {
    return { type: "text", body: data.body };
  }
  if (data.kind === "buttons") {
    return {
      type: "interactive",
      body: JSON.stringify({
        kind: "button",
        body: data.body,
        buttons: data.buttons,
      }),
    };
  }
  return {
    type: "interactive",
    body: JSON.stringify({
      kind: "list",
      body: data.body,
      buttonText: data.buttonText,
      sections: data.sections,
    }),
  };
}

export interface ProcessOutboundDeps {
  repository?: WhatsappRepository;
  whatsappClient?: IWhatsappClient;
  rateLimitRedis?: Redis;
  lockRedis?: Redis;
  rateMax?: number;
  rateDurationMs?: number;
}

async function executeOutboundJob(
  job: Job<WhatsappOutboundJobData>,
  token: string | undefined,
  deps: ProcessOutboundDeps
): Promise<WhatsappSendResult> {
  const repository = deps.repository ?? whatsappRepository;
  const whatsappClient = deps.whatsappClient ?? metaWhatsappClient;
  const { restaurantId, customerId } = job.data;
  const orderId = job.data.kind === "text" ? job.data.orderId : undefined;
  const orderEventId = job.data.kind === "text" ? job.data.orderEventId : undefined;

  // Idempotency guard: never send the same order_event notification twice
  if (orderEventId) {
    const existingState = await repository.findOrderEventNotificationState(
      restaurantId,
      orderEventId
    );
    if (
      existingState &&
      existingState.customer_notified !== null &&
      existingState.customer_notified !== undefined
    ) {
      logger.debug(
        { restaurantId, customerId, orderId, orderEventId },
        "Skipping duplicate outbound notification for already-processed order_events row"
      );
      return existingState.customer_notified
        ? { status: "sent", waMessageId: "idempotent-skip" }
        : { status: "window_closed" };
    }
  }

  const credentials = await repository.findWhatsappCredentialsByRestaurantId(restaurantId);
  if (!credentials) {
    logger.error(
      { restaurantId },
      `WhatsApp credentials missing for hotel ${restaurantId}`
    );
    throw new UnrecoverableError(`WhatsApp credentials missing for hotel ${restaurantId}`);
  }

  if (credentials.restaurant && !credentials.restaurant.is_active) {
    logger.warn(
      { restaurantId },
      `Skipping outbound WhatsApp message: hotel ${restaurantId} is inactive`
    );
    throw new UnrecoverableError(`Hotel ${restaurantId} is inactive`);
  }

  const customer = await repository.findCustomerForOutbound(restaurantId, customerId);
  if (!customer) {
    logger.error(
      { restaurantId, customerId },
      "Cannot send WhatsApp message: customer not found for hotel"
    );
    throw new UnrecoverableError("Customer not found for hotel");
  }

  // Enforce per-hotel-number messages/sec rate limit without delaying other hotels
  if (deps.rateLimitRedis) {
    const rateCheck = await checkHotelNumberRateLimit(
      deps.rateLimitRedis,
      credentials.phone_number_id,
      deps.rateMax ?? env.WA_OUTBOUND_RATE_MAX,
      deps.rateDurationMs ?? env.WA_OUTBOUND_RATE_DURATION_MS
    );
    if (!rateCheck.allowed) {
      await job.moveToDelayed(Date.now() + rateCheck.retryAfterMs, token);
      throw new DelayedError();
    }
  }

  let accessToken: string;
  try {
    accessToken = decryptWhatsappToken(credentials.access_token_enc);
  } catch (err) {
    logger.error(
      { restaurantId, phoneNumberId: credentials.phone_number_id, error: sanitizeErrorForLog(err) },
      `WhatsApp token invalid or expired for hotel ${restaurantId}`
    );
    throw new UnrecoverableError(`WhatsApp token invalid or expired for hotel ${restaurantId}`);
  }

  try {
    let result: WhatsappSendResult;

    if (job.data.kind === "text") {
      result = await whatsappClient.sendText({
        phoneNumberId: credentials.phone_number_id,
        accessToken,
        to: customer.phone,
        lastInboundAt: customer.last_inbound_at,
        restaurantId,
        customerId,
        body: job.data.body,
        previewUrl: job.data.previewUrl,
      });
    } else if (job.data.kind === "buttons") {
      result = await whatsappClient.sendButtons({
        phoneNumberId: credentials.phone_number_id,
        accessToken,
        to: customer.phone,
        lastInboundAt: customer.last_inbound_at,
        restaurantId,
        customerId,
        body: job.data.body,
        buttons: job.data.buttons,
        headerText: job.data.headerText,
        footerText: job.data.footerText,
      });
    } else {
      result = await whatsappClient.sendList({
        phoneNumberId: credentials.phone_number_id,
        accessToken,
        to: customer.phone,
        lastInboundAt: customer.last_inbound_at,
        restaurantId,
        customerId,
        body: job.data.body,
        buttonText: job.data.buttonText,
        sections: job.data.sections,
        headerText: job.data.headerText,
        footerText: job.data.footerText,
      });
    }

    if (result.status === "window_closed") {
      logger.info(
        {
          restaurantId,
          customerId,
          orderId,
          orderEventId,
          reason: "window_closed",
        },
        "Skipped WhatsApp customer notification: 24-hour window closed"
      );
      if (orderEventId) {
        await repository.markOrderEventCustomerNotified(restaurantId, orderEventId, false);
      }
      return result;
    }

    const serialized = serializeOutboundBody(job.data);
    await repository.createOutboundMessage({
      restaurantId,
      customerId,
      waMessageId: result.waMessageId,
      type: serialized.type,
      body: serialized.body,
    });

    if (orderEventId) {
      await repository.markOrderEventCustomerNotified(restaurantId, orderEventId, true);
    }

    return result;
  } catch (err) {
    if (err instanceof WhatsappTokenError) {
      logger.error(
        {
          restaurantId,
          phoneNumberId: credentials.phone_number_id,
          statusCode: err.statusCode,
          metaCode: err.metaCode,
        },
        `WhatsApp token invalid or expired for hotel ${restaurantId}`
      );
      throw new UnrecoverableError(`WhatsApp token invalid or expired for hotel ${restaurantId}`);
    }

    if (err instanceof WhatsappPermanentError || err instanceof WhatsappValidationError) {
      logger.error(
        {
          restaurantId,
          customerId,
          phone: maskPhone(customer.phone),
          errorName: err.name,
          errorMessage: maskSensitiveText(err.message),
        },
        "Permanent WhatsApp send error; will not retry"
      );
      throw new UnrecoverableError(err.message);
    }

    // Transient errors (network, 429, 5xx) propagate to BullMQ for retry with exponential backoff
    logger.warn(
      {
        restaurantId,
        customerId,
        phone: maskPhone(customer.phone),
        attemptsMade: job.attemptsMade,
        errorMessage: maskSensitiveText((err as Error).message),
      },
      "Temporary WhatsApp send failure; scheduling retry"
    );
    throw err;
  }
}

export async function processWhatsappOutboundJob(
  job: Job<WhatsappOutboundJobData>,
  token?: string,
  deps: ProcessOutboundDeps = {}
): Promise<WhatsappSendResult> {
  return runWithTenantIfAbsent(job.data.restaurantId, () => {
    const lockClient = deps.lockRedis ?? deps.rateLimitRedis;
    if (lockClient) {
      return withConversationLock(
        lockClient,
        job.data.restaurantId,
        job.data.customerId,
        () => executeOutboundJob(job, token, deps),
        { keyPrefix: "wa:out:lock" }
      );
    }
    return executeOutboundJob(job, token, deps);
  });
}

export interface WhatsappOutboundWorkerHandle {
  worker: Worker<WhatsappOutboundJobData, WhatsappSendResult>;
  close: () => Promise<void>;
}

export function createWhatsappOutboundWorker(
  deps: Omit<ProcessOutboundDeps, "rateLimitRedis"> & {
    concurrency?: number;
    queueName?: string;
  } = {}
): WhatsappOutboundWorkerHandle {
  const rateLimitRedis = new Redis(env.REDIS_URL, {
    maxRetriesPerRequest: 3,
    enableReadyCheck: true,
    retryStrategy(times) {
      if (env.NODE_ENV === "test") return null;
      return Math.min(times * 200, 5000);
    },
  });

  rateLimitRedis.on("error", (err) => {
    logger.error({ error: sanitizeErrorForLog(err) }, "Outbound rate limit Redis connection error");
  });

  const concurrency = deps.concurrency ?? 10;
  const queueName = deps.queueName ?? WHATSAPP_OUTBOUND_QUEUE;

  const worker = new Worker<WhatsappOutboundJobData, WhatsappSendResult>(
    queueName,
    async (job, token) =>
      runWithLogContext(
        {
          requestId: job.data.requestId ?? String(job.id ?? crypto.randomUUID()),
          restaurantId: job.data.restaurantId,
        },
        () =>
          processWhatsappOutboundJob(job, token, {
            ...deps,
            rateLimitRedis,
          })
      ),
    {
      connection: getBullMqConnectionOptions(),
      concurrency,
      limiter: {
        max: env.WA_OUTBOUND_RATE_MAX * 5,
        duration: env.WA_OUTBOUND_RATE_DURATION_MS,
      },
    }
  );

  worker.on("failed", (job, err) => {
    runWithLogContext(
      {
        requestId: job?.data?.requestId ?? (job?.id ? String(job.id) : undefined),
        restaurantId: job?.data?.restaurantId,
      },
      () => {
        logger.error(
          {
            jobId: job?.id,
            restaurantId: job?.data?.restaurantId,
            customerId: job?.data?.customerId,
            attemptsMade: job?.attemptsMade,
            error: sanitizeErrorForLog(err),
          },
          "WhatsApp outbound job failed"
        );
        captureExhaustedJobException(queueName, job, err);
      }
    );
  });

  worker.on("error", (err) => {
    logger.error({ error: sanitizeErrorForLog(err) }, "WhatsApp outbound BullMQ worker error");
  });

  const close = async () => {
    await worker.close();
    if (rateLimitRedis.status !== "end" && rateLimitRedis.status !== "close") {
      await rateLimitRedis.quit();
    }
  };

  return { worker, close };
}
