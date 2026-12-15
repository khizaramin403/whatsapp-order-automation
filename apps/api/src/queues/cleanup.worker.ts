import crypto from "crypto";
import { Job, Worker } from "bullmq";
import { runWithLogContext } from "../config/requestContext";
import { captureExhaustedJobException } from "../config/sentry";
import { cleanupService, type CleanupRunReport, type CleanupService } from "../services/cleanup.service";
import { logger } from "../utils/logger";
import { sanitizeErrorForLog } from "../utils/mask";
import { getBullMqConnectionOptions } from "./connection";
import { RETENTION_CLEANUP_QUEUE, type CleanupJobData } from "./cleanup.queue";

export interface ProcessCleanupDeps {
  service?: CleanupService;
}

export async function processCleanupJob(
  _data: CleanupJobData,
  deps: ProcessCleanupDeps = {}
): Promise<CleanupRunReport> {
  const service = deps.service ?? cleanupService;
  return service.runCleanup();
}

export function createCleanupWorker(): Worker<CleanupJobData> {
  const worker = new Worker<CleanupJobData>(
    RETENTION_CLEANUP_QUEUE,
    async (job: Job<CleanupJobData>) =>
      runWithLogContext(
        {
          requestId: job.data?.requestId ?? String(job.id ?? crypto.randomUUID()),
        },
        () => processCleanupJob(job.data)
      ),
    {
      connection: getBullMqConnectionOptions(),
      concurrency: 1,
    }
  );

  worker.on("failed", (job, err) => {
    runWithLogContext(
      {
        requestId: job?.data?.requestId ?? (job?.id ? String(job.id) : undefined),
      },
      () => {
        logger.error(
          {
            jobId: job?.id,
            attemptsMade: job?.attemptsMade,
            error: sanitizeErrorForLog(err),
          },
          "Retention cleanup job failed"
        );
        captureExhaustedJobException(RETENTION_CLEANUP_QUEUE, job, err);
      }
    );
  });

  return worker;
}
