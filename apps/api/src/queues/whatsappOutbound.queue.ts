import { Queue } from "bullmq";
import { maskSensitiveText } from "../utils/mask";
import { getBullMqConnectionOptions } from "./connection";
import type { ListSectionOption, ReplyButtonOption } from "../whatsapp/client.interface";

export const WHATSAPP_OUTBOUND_QUEUE = "whatsapp-outbound";
export const WHATSAPP_OUTBOUND_JOB = "send-outbound-message";

export interface FailedOutboundJobInspection {
  jobId: string;
  kind: string;
  restaurantId: string;
  customerId: string;
  attemptsMade: number;
  failedReason: string;
  finishedOn: number | null;
}

export type WhatsappOutboundJobData =
  | {
      kind: "text";
      restaurantId: string;
      customerId: string;
      body: string;
      previewUrl?: boolean;
    }
  | {
      kind: "buttons";
      restaurantId: string;
      customerId: string;
      body: string;
      buttons: ReplyButtonOption[];
      headerText?: string;
      footerText?: string;
    }
  | {
      kind: "list";
      restaurantId: string;
      customerId: string;
      body: string;
      buttonText: string;
      sections: ListSectionOption[];
      headerText?: string;
      footerText?: string;
    };

let outboundQueueInstance: Queue<WhatsappOutboundJobData> | null = null;

export function getWhatsappOutboundQueue(): Queue<WhatsappOutboundJobData> {
  if (!outboundQueueInstance) {
    outboundQueueInstance = new Queue<WhatsappOutboundJobData>(WHATSAPP_OUTBOUND_QUEUE, {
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
  return outboundQueueInstance;
}

export async function enqueueOutboundMessage(data: WhatsappOutboundJobData): Promise<string> {
  const queue = getWhatsappOutboundQueue();
  const job = await queue.add(WHATSAPP_OUTBOUND_JOB, data);
  return job.id ?? "";
}

/**
 * Inspect failed outbound jobs retained in BullMQ's failed set with masked error reasons.
 */
export async function listFailedOutboundJobs(
  start = 0,
  end = 49,
  queueOverride?: Queue<WhatsappOutboundJobData>
): Promise<FailedOutboundJobInspection[]> {
  const queue = queueOverride ?? getWhatsappOutboundQueue();
  const failedJobs = await queue.getFailed(start, end);
  return failedJobs.map((job) => ({
    jobId: String(job.id ?? ""),
    kind: job.data?.kind ?? "unknown",
    restaurantId: job.data?.restaurantId ?? "",
    customerId: job.data?.customerId ?? "",
    attemptsMade: job.attemptsMade,
    failedReason: maskSensitiveText(job.failedReason),
    finishedOn: job.finishedOn ?? null,
  }));
}

export async function closeWhatsappOutboundQueue(): Promise<void> {
  if (outboundQueueInstance) {
    await outboundQueueInstance.close();
    outboundQueueInstance = null;
  }
}
