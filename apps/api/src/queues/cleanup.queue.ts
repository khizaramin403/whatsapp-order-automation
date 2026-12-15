import { Queue } from "bullmq";
import { retentionConfig } from "../config/retention";
import { logger } from "../utils/logger";
import { sanitizeErrorForLog } from "../utils/mask";
import { getBullMqConnectionOptions } from "./connection";

export const RETENTION_CLEANUP_QUEUE = "retention-cleanup";
export const RETENTION_CLEANUP_JOB = "run-daily-cleanup";
export const RETENTION_CLEANUP_SCHEDULER_ID = "daily-retention-cleanup";

export interface CleanupJobData {
  triggeredBy?: "schedule" | "manual";
  requestId?: string;
}

let cleanupQueueInstance: Queue<CleanupJobData> | null = null;

export function getCleanupQueue(): Queue<CleanupJobData> {
  if (!cleanupQueueInstance) {
    cleanupQueueInstance = new Queue<CleanupJobData>(RETENTION_CLEANUP_QUEUE, {
      connection: getBullMqConnectionOptions(),
      defaultJobOptions: {
        attempts: 3,
        backoff: {
          type: "exponential",
          delay: 5000,
        },
        removeOnComplete: 100,
        removeOnFail: 200,
      },
    });
  }
  return cleanupQueueInstance;
}

/**
 * Registers the repeatable daily BullMQ cleanup job at the configured quiet-hour cron.
 * Idempotent: safe to call on every worker boot.
 */
export async function syncDailyCleanupSchedule(
  queueOverride?: Queue<CleanupJobData>
): Promise<void> {
  try {
    const queue = queueOverride ?? getCleanupQueue();
    await queue.upsertJobScheduler(
      RETENTION_CLEANUP_SCHEDULER_ID,
      {
        pattern: retentionConfig.CLEANUP_CRON,
        tz: "UTC",
      },
      {
        name: RETENTION_CLEANUP_JOB,
        data: { triggeredBy: "schedule" },
      }
    );
    logger.info(
      { cron: retentionConfig.CLEANUP_CRON, dryRun: retentionConfig.CLEANUP_DRY_RUN },
      "Daily retention cleanup BullMQ scheduler registered"
    );
  } catch (err) {
    logger.warn(
      { error: sanitizeErrorForLog(err) },
      "Failed to register daily retention cleanup scheduler (non-fatal)"
    );
  }
}

export async function closeCleanupQueue(): Promise<void> {
  if (cleanupQueueInstance) {
    await cleanupQueueInstance.close();
    cleanupQueueInstance = null;
  }
}
