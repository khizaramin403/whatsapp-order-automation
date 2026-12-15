import { closeRedis } from "../config";
import { closeCleanupQueue, getCleanupQueue } from "../queues/cleanup.queue";
import { closeEmailQueue, getEmailQueue } from "../queues/email.queue";
import { closePushQueue, getPushQueue } from "../queues/push.queue";
import { closeWhatsappQueue, getWhatsappQueue } from "../queues/whatsapp.queue";
import { closeWhatsappOutboundQueue, getWhatsappOutboundQueue } from "../queues/whatsappOutbound.queue";
import { logger } from "../utils/logger";
import { sanitizeErrorForLog } from "../utils/mask";

export interface QueueCountSnapshot {
  queue: string;
  waiting: number;
  active: number;
  failed: number;
  delayed: number;
  completed: number;
}

export async function collectQueueStatus(): Promise<QueueCountSnapshot[]> {
  const queues = [
    getWhatsappQueue(),
    getWhatsappOutboundQueue(),
    getPushQueue(),
    getEmailQueue(),
    getCleanupQueue(),
  ];

  const snapshots: QueueCountSnapshot[] = [];
  for (const queue of queues) {
    const counts = await queue.getJobCounts("waiting", "active", "failed", "delayed", "completed");
    snapshots.push({
      queue: queue.name,
      waiting: counts.waiting ?? 0,
      active: counts.active ?? 0,
      failed: counts.failed ?? 0,
      delayed: counts.delayed ?? 0,
      completed: counts.completed ?? 0,
    });
  }
  return snapshots;
}

async function main(): Promise<void> {
  const snapshots = await collectQueueStatus();
  const header = "Queue                | waiting | active | failed | delayed | completed";
  const divider = "-".repeat(header.length);
  process.stdout.write(`${header}\n${divider}\n`);
  for (const row of snapshots) {
    process.stdout.write(
      `${row.queue.padEnd(20)} | ${String(row.waiting).padStart(7)} | ${String(row.active).padStart(6)} | ${String(row.failed).padStart(6)} | ${String(row.delayed).padStart(7)} | ${String(row.completed).padStart(9)}\n`
    );
  }
}

const isEntrypoint =
  process.argv[1] && process.argv[1].toLowerCase().includes("queuesstatus");

if (isEntrypoint) {
  main()
    .catch((err) => {
      logger.error({ error: sanitizeErrorForLog(err) }, "Failed to inspect BullMQ queue counts");
      process.exitCode = 1;
    })
    .finally(async () => {
      await Promise.all([
        closeWhatsappQueue(),
        closeWhatsappOutboundQueue(),
        closePushQueue(),
        closeEmailQueue(),
        closeCleanupQueue(),
        closeRedis(),
      ]);
    });
}
