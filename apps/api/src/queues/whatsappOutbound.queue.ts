import { Queue } from "bullmq";
import { getBullMqConnectionOptions } from "./connection";
import type { ListSectionOption, ReplyButtonOption } from "../whatsapp/client.interface";

export const WHATSAPP_OUTBOUND_QUEUE = "whatsapp-outbound";
export const WHATSAPP_OUTBOUND_JOB = "send-outbound-message";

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

export async function closeWhatsappOutboundQueue(): Promise<void> {
  if (outboundQueueInstance) {
    await outboundQueueInstance.close();
    outboundQueueInstance = null;
  }
}
