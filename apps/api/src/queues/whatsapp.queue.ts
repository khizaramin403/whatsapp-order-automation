import crypto from "crypto";
import { Queue } from "bullmq";
import { getLogContext } from "../config/requestContext";
import { maskSensitiveText } from "../utils/mask";
import { getBullMqConnectionOptions } from "./connection";

export const WHATSAPP_INBOUND_QUEUE = "whatsapp-inbound";
export const WHATSAPP_INBOUND_JOB = "process-inbound-message";

export interface WhatsappInboundJobData {
  restaurantId: string;
  customerId: string;
  messageId: string;
  waMessageId: string;
  phoneNumberId: string;
  messageType: string;
  body: string | null;
  receivedAt: string;
  requestId?: string;
}

export interface FailedInboundJobInspection {
  jobId: string;
  restaurantId: string;
  customerId: string;
  messageId: string;
  waMessageId: string;
  attemptsMade: number;
  failedReason: string;
  finishedOn: number | null;
}

let queueInstance: Queue<WhatsappInboundJobData> | null = null;

export function getWhatsappQueue(): Queue<WhatsappInboundJobData> {
  if (!queueInstance) {
    queueInstance = new Queue<WhatsappInboundJobData>(WHATSAPP_INBOUND_QUEUE, {
      connection: getBullMqConnectionOptions(),
      defaultJobOptions: {
        attempts: 5,
        backoff: {
          type: "exponential",
          delay: 1000,
        },
        removeOnComplete: 1000,
        removeOnFail: 5000,
      },
    });
  }
  return queueInstance;
}

export async function enqueueInboundMessage(data: WhatsappInboundJobData): Promise<void> {
  const queue = getWhatsappQueue();
  const requestId = data.requestId ?? getLogContext().requestId ?? crypto.randomUUID();
  await queue.add(
    WHATSAPP_INBOUND_JOB,
    { ...data, requestId },
    {
      jobId: data.messageId,
    }
  );
}

/**
 * Inspect failed inbound jobs retained in BullMQ's failed set with masked error reasons.
 */
export async function listFailedInboundJobs(
  start = 0,
  end = 49,
  queueOverride?: Queue<WhatsappInboundJobData>
): Promise<FailedInboundJobInspection[]> {
  const queue = queueOverride ?? getWhatsappQueue();
  const failedJobs = await queue.getFailed(start, end);
  return failedJobs.map((job) => ({
    jobId: String(job.id ?? ""),
    restaurantId: job.data?.restaurantId ?? "",
    customerId: job.data?.customerId ?? "",
    messageId: job.data?.messageId ?? "",
    waMessageId: job.data?.waMessageId ?? "",
    attemptsMade: job.attemptsMade,
    failedReason: maskSensitiveText(job.failedReason),
    finishedOn: job.finishedOn ?? null,
  }));
}

export async function closeWhatsappQueue(): Promise<void> {
  if (queueInstance) {
    await queueInstance.close();
    queueInstance = null;
  }
}
