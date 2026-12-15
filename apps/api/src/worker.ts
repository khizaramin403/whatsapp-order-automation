import { initSentry, captureApiException, flushSentry } from "./config/sentry";

initSentry();

import { closePrisma, closeRedis } from "./config";
import { createWhatsappWorker } from "./queues/whatsapp.worker";
import { closeWhatsappQueue } from "./queues/whatsapp.queue";
import { createWhatsappOutboundWorker } from "./queues/whatsappOutbound.worker";
import { closeWhatsappOutboundQueue } from "./queues/whatsappOutbound.queue";
import { createPushWorker } from "./queues/push.worker";
import { closePushQueue } from "./queues/push.queue";
import { createEmailWorker } from "./queues/email.worker";
import { closeEmailQueue, syncAllHotelDailySummarySchedules } from "./queues/email.queue";
import { createCleanupWorker } from "./queues/cleanup.worker";
import { closeCleanupQueue, syncDailyCleanupSchedule } from "./queues/cleanup.queue";
import { logger } from "./utils/logger";
import { sanitizeErrorForLog } from "./utils/mask";

const inboundHandle = createWhatsappWorker(10);
const outboundHandle = createWhatsappOutboundWorker();
const pushHandle = createPushWorker(5);
const emailHandle = createEmailWorker(5);
const cleanupHandle = createCleanupWorker();

void syncAllHotelDailySummarySchedules();
void syncDailyCleanupSchedule();

logger.info("BullMQ workers started (whatsapp inbound + outbound + web-push + email + cleanup)");

let shuttingDown = false;

const shutdown = async (signal: string) => {
  if (shuttingDown) return;
  shuttingDown = true;

  logger.info(`Worker received ${signal}. Shutting down gracefully...`);

  const forceTimer = setTimeout(() => {
    logger.error("Worker graceful shutdown timed out. Forcing exit.");
    process.exit(1);
  }, 10000);
  forceTimer.unref();

  try {
    // Wait for running jobs in all workers to finish before closing queues & connections
    await Promise.all([
      inboundHandle.close(),
      outboundHandle.close(),
      pushHandle.close(),
      emailHandle.close(),
      cleanupHandle.close(),
    ]);
    await Promise.all([
      closeWhatsappQueue(),
      closeWhatsappOutboundQueue(),
      closePushQueue(),
      closeEmailQueue(),
      closeCleanupQueue(),
    ]);
    await closePrisma();
    await closeRedis();
    await flushSentry(2000);
    logger.info("Worker connections closed cleanly. Exiting.");
    process.exit(0);
  } catch (err) {
    logger.error({ error: sanitizeErrorForLog(err) }, "Error during worker shutdown");
    captureApiException(err, { source: "worker:shutdown" });
    await flushSentry(1000);
    process.exit(1);
  }
};

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("unhandledRejection", (err) => {
  logger.error({ error: sanitizeErrorForLog(err) }, "Unhandled promise rejection in worker");
  captureApiException(err, { source: "worker:unhandledRejection" });
});
process.on("uncaughtException", (err) => {
  logger.error({ error: sanitizeErrorForLog(err) }, "Uncaught exception in worker");
  captureApiException(err, { source: "worker:uncaughtException" });
  void flushSentry(2000).finally(() => process.exit(1));
});
