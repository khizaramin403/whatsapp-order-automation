import crypto from "crypto";
import { Queue } from "bullmq";
import { getLogContext } from "../config/requestContext";
import type { PushEventType } from "../push/i18n";
import { logger } from "../utils/logger";
import { sanitizeErrorForLog } from "../utils/mask";
import { getBullMqConnectionOptions } from "./connection";

export const WEB_PUSH_QUEUE = "web-push";
export const WEB_PUSH_JOB = "send-web-push";

export interface PushJobData {
  type: PushEventType;
  restaurantId: string;
  orderId: string;
  orderNumber: string;
  totalMinor: number;
  requestId?: string;
}

export type PushEnqueuer = (data: PushJobData) => Promise<void>;

let pushQueueInstance: Queue<PushJobData> | null = null;

export function getPushQueue(): Queue<PushJobData> {
  if (!pushQueueInstance) {
    pushQueueInstance = new Queue<PushJobData>(WEB_PUSH_QUEUE, {
      connection: getBullMqConnectionOptions(),
      defaultJobOptions: {
        attempts: 4,
        backoff: {
          type: "exponential",
          delay: 1000,
        },
        removeOnComplete: 1000,
        removeOnFail: 2000,
      },
    });
  }
  return pushQueueInstance;
}

export async function enqueuePushNotification(data: PushJobData): Promise<string> {
  const queue = getPushQueue();
  const requestId = data.requestId ?? getLogContext().requestId ?? crypto.randomUUID();
  const job = await queue.add(WEB_PUSH_JOB, { ...data, requestId });
  return job.id ?? "";
}

/**
 * Enqueues a Web Push notification without ever throwing,
 * so order creation or bot handling never breaks if Redis is unavailable.
 */
export async function safeEnqueuePushNotification(data: PushJobData): Promise<void> {
  try {
    await enqueuePushNotification(data);
  } catch (err) {
    logger.error(
      {
        error: sanitizeErrorForLog(err),
        type: data.type,
        orderId: data.orderId,
        restaurantId: data.restaurantId,
      },
      "Failed to enqueue Web Push notification"
    );
  }
}

export async function closePushQueue(): Promise<void> {
  if (pushQueueInstance) {
    await pushQueueInstance.close();
    pushQueueInstance = null;
  }
}
