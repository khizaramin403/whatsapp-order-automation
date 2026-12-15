import crypto from "crypto";
import { Queue } from "bullmq";
import { getLogContext, runWithLogContext } from "../config/requestContext";
import { runWithTenantIfAbsent } from "../config/tenantContext";
import { emailRepository, EmailRepository } from "../repositories/email.repository";
import { logger } from "../utils/logger";
import { sanitizeErrorForLog } from "../utils/mask";
import { getBullMqConnectionOptions } from "./connection";

export const EMAIL_QUEUE = "email";
export const EMAIL_NEW_ORDER_JOB = "send-new-order-email";
export const EMAIL_DAILY_SUMMARY_TRIGGER_JOB = "trigger-daily-summary";
export const EMAIL_DAILY_SUMMARY_JOB = "send-daily-summary-email";

export const DAILY_SUMMARY_HOUR = 23;
export const DAILY_SUMMARY_MINUTE = 0;

export type EmailJobData =
  | {
      kind: "new-order";
      restaurantId: string;
      orderId: string;
      requestId?: string;
    }
  | {
      kind: "daily-summary-trigger";
      restaurantId: string;
      requestId?: string;
    }
  | {
      kind: "daily-summary";
      restaurantId: string;
      dateKey: string;
      requestId?: string;
    };

export type NewOrderEmailEnqueuer = (
  restaurantId: string,
  orderId: string,
  proofId?: string
) => Promise<boolean>;

let emailQueueInstance: Queue<EmailJobData> | null = null;

export function getDailySummaryJobId(restaurantId: string, dateKey: string): string {
  return `daily-summary-${restaurantId}-${dateKey}`;
}

export function getDailySummarySchedulerId(restaurantId: string): string {
  return `daily-summary-cron-${restaurantId}`;
}

export function getEmailQueue(): Queue<EmailJobData> {
  if (!emailQueueInstance) {
    emailQueueInstance = new Queue<EmailJobData>(EMAIL_QUEUE, {
      connection: getBullMqConnectionOptions(),
      defaultJobOptions: {
        attempts: 4,
        backoff: {
          type: "exponential",
          delay: 2000,
        },
        removeOnComplete: 1000,
        removeOnFail: 2000,
      },
    });
  }
  return emailQueueInstance;
}

/**
 * Enqueues a new-order or re-uploaded payment proof owner email ONLY if email_on_new_order is enabled.
 * Returns true if queued, false if skipped or if an error was logged safely.
 */
export async function enqueueNewOrderEmailIfEnabled(
  restaurantId: string,
  orderId: string,
  proofIdOrDeps?:
    | string
    | { emailRepo?: EmailRepository; queue?: Queue<EmailJobData> },
  maybeDeps: { emailRepo?: EmailRepository; queue?: Queue<EmailJobData> } = {}
): Promise<boolean> {
  const proofId = typeof proofIdOrDeps === "string" ? proofIdOrDeps : undefined;
  const deps = typeof proofIdOrDeps === "object" && proofIdOrDeps !== null ? proofIdOrDeps : maybeDeps;
  const repo = deps.emailRepo ?? emailRepository;
  try {
    const enabled = await runWithTenantIfAbsent(restaurantId, () =>
      repo.isNewOrderEmailEnabled(restaurantId)
    );
    if (!enabled) {
      return false;
    }

    const queue = deps.queue ?? getEmailQueue();
    const jobId = proofId
      ? `payment-proof-email-${restaurantId}-${orderId}-${proofId}`
      : `new-order-email-${restaurantId}-${orderId}`;

    const requestId = getLogContext().requestId;
    await queue.add(
      EMAIL_NEW_ORDER_JOB,
      {
        kind: "new-order",
        restaurantId,
        orderId,
        ...(requestId ? { requestId } : {}),
      },
      {
        jobId,
      }
    );
    return true;
  } catch (err) {
    logger.error(
      {
        error: sanitizeErrorForLog(err),
        restaurantId,
        orderId,
      },
      "Failed to enqueue new-order email"
    );
    return false;
  }
}

/**
 * Enqueues an idempotent daily summary email job for a specific hotel and calendar date (YYYY-MM-DD).
 */
export async function enqueueDailySummaryEmail(
  restaurantId: string,
  dateKey: string,
  queueOverride?: Queue<EmailJobData>
): Promise<string> {
  const queue = queueOverride ?? getEmailQueue();
  const requestId = getLogContext().requestId ?? crypto.randomUUID();
  const job = await runWithLogContext({ requestId, restaurantId }, () =>
    queue.add(
      EMAIL_DAILY_SUMMARY_JOB,
      {
        kind: "daily-summary",
        restaurantId,
        dateKey,
        requestId,
      },
      {
        jobId: getDailySummaryJobId(restaurantId, dateKey),
      }
    )
  );
  return job.id ?? getDailySummaryJobId(restaurantId, dateKey);
}

/**
 * Registers or removes the repeatable daily summary BullMQ scheduler (23:00 in the hotel's timezone).
 */
export async function upsertHotelDailySummarySchedule(
  restaurantId: string,
  timezone: string,
  enabled: boolean,
  queueOverride?: Queue<EmailJobData>
): Promise<void> {
  const queue = queueOverride ?? getEmailQueue();
  const schedulerId = getDailySummarySchedulerId(restaurantId);

  if (!enabled) {
    await queue.removeJobScheduler(schedulerId);
    return;
  }

  await queue.upsertJobScheduler(
    schedulerId,
    {
      pattern: `${DAILY_SUMMARY_MINUTE} ${DAILY_SUMMARY_HOUR} * * *`,
      tz: timezone || "UTC",
    },
    {
      name: EMAIL_DAILY_SUMMARY_TRIGGER_JOB,
      data: {
        kind: "daily-summary-trigger",
        restaurantId,
      },
    }
  );
}

export async function syncAllHotelDailySummarySchedules(
  repo: EmailRepository = emailRepository
): Promise<void> {
  try {
    const hotels = await repo.findActiveHotelsForDailySummary();
    for (const hotel of hotels) {
      await upsertHotelDailySummarySchedule(
        hotel.id,
        hotel.timezone,
        hotel.daily_summary_email
      );
    }
  } catch (err) {
    logger.error(
      { error: sanitizeErrorForLog(err) },
      "Failed to synchronize hotel daily summary schedules"
    );
  }
}

export async function closeEmailQueue(): Promise<void> {
  if (emailQueueInstance) {
    await emailQueueInstance.close();
    emailQueueInstance = null;
  }
}
