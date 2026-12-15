import crypto from "crypto";
import path from "path";
import dotenv from "dotenv";
import { closePrisma, closeRedis } from "../apps/api/src/config";
import { handleInboundMessage } from "../apps/api/src/bot/botRunner";
import { createWhatsappWorker } from "../apps/api/src/queues/whatsapp.worker";
import { closeWhatsappQueue } from "../apps/api/src/queues/whatsapp.queue";
import { createWhatsappOutboundWorker } from "../apps/api/src/queues/whatsappOutbound.worker";
import { closeWhatsappOutboundQueue } from "../apps/api/src/queues/whatsappOutbound.queue";
import type { IWhatsappClient, WhatsappSendResult } from "../apps/api/src/whatsapp/client.interface";
import { assertSafeLoadDatabaseUrl } from "./helpers";

dotenv.config({ path: path.resolve(__dirname, "../apps/api/.env") });
assertSafeLoadDatabaseUrl(process.env.DATABASE_URL);

const fakeLoadWhatsappClient: IWhatsappClient = {
  async sendText(): Promise<WhatsappSendResult> {
    return { status: "sent", waMessageId: `wamid.fake.load.${crypto.randomUUID()}` };
  },
  async sendButtons(): Promise<WhatsappSendResult> {
    return { status: "sent", waMessageId: `wamid.fake.load.${crypto.randomUUID()}` };
  },
  async sendList(): Promise<WhatsappSendResult> {
    return { status: "sent", waMessageId: `wamid.fake.load.${crypto.randomUUID()}` };
  },
  async markAsRead(): Promise<{ success: boolean }> {
    return { success: true };
  },
  async downloadMedia(): Promise<{
    buffer: Buffer;
    mimeType: string;
    sha256?: string;
    fileSize?: number;
  }> {
    return {
      buffer: Buffer.from([]),
      mimeType: "image/jpeg",
    };
  },
};

const inboundHandle = createWhatsappWorker({
  concurrency: 10,
  handleInbound: (jobData) =>
    handleInboundMessage(jobData, { whatsappClient: fakeLoadWhatsappClient }),
});

const outboundHandle = createWhatsappOutboundWorker({
  concurrency: 10,
  whatsappClient: fakeLoadWhatsappClient,
});

process.stdout.write(`LOAD_WORKER_PID:${process.pid}\n`);
process.stdout.write("LOAD_WORKER_READY\n");

let stopping = false;
async function shutdown(): Promise<void> {
  if (stopping) return;
  stopping = true;
  await Promise.all([inboundHandle.close(), outboundHandle.close()]);
  await Promise.all([closeWhatsappQueue(), closeWhatsappOutboundQueue()]);
  await closePrisma();
  await closeRedis();
  process.exit(0);
}

process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());
