import crypto from "crypto";
import { Job, Worker } from "bullmq";
import { runWithLogContext } from "../config/requestContext";
import { captureExhaustedJobException } from "../config/sentry";
import { runWithTenantIfAbsent } from "../config/tenantContext";
import { buildPushNotificationPayload } from "../push/i18n";
import { IPushClient, webPushClient } from "../push/pushClient";
import { pushRepository, PushRepository } from "../repositories/push.repository";
import { logger } from "../utils/logger";
import { sanitizeErrorForLog } from "../utils/mask";
import { getBullMqConnectionOptions } from "./connection";
import { PushJobData, WEB_PUSH_QUEUE } from "./push.queue";

export interface ProcessPushDeps {
  repository?: PushRepository;
  pushClient?: IPushClient;
}

export interface ProcessPushResult {
  sent: number;
  removedExpired: number;
  skipped: number;
}

export async function processPushJob(
  data: PushJobData,
  deps: ProcessPushDeps = {}
): Promise<ProcessPushResult> {
  return runWithTenantIfAbsent(data.restaurantId, () => executePushJob(data, deps));
}

async function executePushJob(
  data: PushJobData,
  deps: ProcessPushDeps = {}
): Promise<ProcessPushResult> {
  const repository = deps.repository ?? pushRepository;
  const pushClient = deps.pushClient ?? webPushClient;

  if (!pushClient.isConfigured()) {
    logger.debug(
      { restaurantId: data.restaurantId, orderId: data.orderId, type: data.type },
      "Skipping Web Push job because VAPID keys are not configured"
    );
    return { sent: 0, removedExpired: 0, skipped: 1 };
  }

  const target = await repository.findOptedInRecipientsForHotel(data.restaurantId);
  if (!target || target.recipients.length === 0) {
    return { sent: 0, removedExpired: 0, skipped: 0 };
  }

  let sent = 0;
  let removedExpired = 0;
  let retryableError: Error | null = null;

  for (const recipient of target.recipients) {
    const payload = buildPushNotificationPayload({
      type: data.type,
      language: recipient.language,
      hotelName: target.hotelName,
      currency: target.currency,
      orderId: data.orderId,
      orderNumber: data.orderNumber,
      totalMinor: data.totalMinor,
    });

    try {
      await pushClient.sendNotification(
        { endpoint: recipient.endpoint, keys: recipient.keys },
        JSON.stringify(payload)
      );
      if ((recipient.failureCount ?? 0) > 0) {
        await repository.recordDeliverySuccess?.(recipient.subscriptionId);
      }
      sent += 1;
    } catch (err) {
      const statusCode = (err as { statusCode?: number }).statusCode;

      // Remove expired or unsubscribed endpoints immediately
      if (statusCode === 404 || statusCode === 410) {
        await repository.deleteSubscriptionByEndpoint(recipient.endpoint);
        removedExpired += 1;
        logger.info(
          {
            restaurantId: data.restaurantId,
            userId: recipient.userId,
            subscriptionId: recipient.subscriptionId,
            statusCode,
          },
          "Removed expired Web Push subscription"
        );
        continue;
      }

      if (statusCode && statusCode >= 400 && statusCode < 500 && statusCode !== 429) {
        await repository.recordDeliveryFailure?.(recipient.subscriptionId);
        logger.warn(
          {
            restaurantId: data.restaurantId,
            userId: recipient.userId,
            subscriptionId: recipient.subscriptionId,
            statusCode,
            error: sanitizeErrorForLog(err),
          },
          "Permanent Web Push delivery error; not retrying subscription"
        );
        continue;
      }

      await repository.recordDeliveryFailure?.(recipient.subscriptionId);
      logger.warn(
        {
          restaurantId: data.restaurantId,
          userId: recipient.userId,
          subscriptionId: recipient.subscriptionId,
          statusCode,
          error: sanitizeErrorForLog(err),
        },
        "Transient Web Push delivery failure; will retry"
      );
      retryableError = err instanceof Error ? err : new Error("Web Push delivery failed");
    }
  }

  if (retryableError) {
    throw retryableError;
  }

  return { sent, removedExpired, skipped: 0 };
}

export function createPushWorker(concurrency = 5): Worker<PushJobData> {
  const worker = new Worker<PushJobData>(
    WEB_PUSH_QUEUE,
    async (job: Job<PushJobData>) =>
      runWithLogContext(
        {
          requestId: job.data.requestId ?? String(job.id ?? crypto.randomUUID()),
          restaurantId: job.data.restaurantId,
        },
        () => processPushJob(job.data)
      ),
    {
      connection: getBullMqConnectionOptions(),
      concurrency,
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
            orderId: job?.data?.orderId,
            attemptsMade: job?.attemptsMade,
            error: sanitizeErrorForLog(err),
          },
          "Web Push job failed"
        );
        captureExhaustedJobException(WEB_PUSH_QUEUE, job, err);
      }
    );
  });

  return worker;
}
