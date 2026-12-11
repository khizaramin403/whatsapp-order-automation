import { DelayedError, Job, UnrecoverableError, Worker } from "bullmq";
import Redis from "ioredis";
import { env } from "../config/env";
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
  rateMax?: number;
  rateDurationMs?: number;
}

export async function processWhatsappOutboundJob(
  job: Job<WhatsappOutboundJobData>,
  token?: string,
  deps: ProcessOutboundDeps = {}
): Promise<WhatsappSendResult> {
  const repository = deps.repository ?? whatsappRepository;
  const whatsappClient = deps.whatsappClient ?? metaWhatsappClient;
  const { restaurantId, customerId } = job.data;

  const credentials = await repository.findWhatsappCredentialsByRestaurantId(restaurantId);
  if (!credentials) {
    logger.error(
      { restaurantId },
      `WhatsApp credentials missing for hotel ${restaurantId}`
    );
    throw new UnrecoverableError(`WhatsApp credentials missing for hotel ${restaurantId}`);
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
      processWhatsappOutboundJob(job, token, {
        ...deps,
        rateLimitRedis,
      }),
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
