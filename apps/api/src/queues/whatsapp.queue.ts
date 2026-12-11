import { Queue } from "bullmq";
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
  await queue.add(WHATSAPP_INBOUND_JOB, data, {
    jobId: data.messageId,
  });
}

export async function closeWhatsappQueue(): Promise<void> {
  if (queueInstance) {
    await queueInstance.close();
    queueInstance = null;
  }
}
