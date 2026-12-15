import { closePrisma, closeRedis } from "./config";
import { createWhatsappWorker } from "./queues/whatsapp.worker";
import { createWhatsappOutboundWorker } from "./queues/whatsappOutbound.worker";
import { createPushWorker } from "./queues/push.worker";
import { createEmailWorker } from "./queues/email.worker";
import { syncAllHotelDailySummarySchedules } from "./queues/email.queue";
import { createCleanupWorker } from "./queues/cleanup.worker";
import { syncDailyCleanupSchedule } from "./queues/cleanup.queue";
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
    await Promise.all([
      inboundHandle.close(),
      outboundHandle.close(),
      pushHandle.close(),
      emailHandle.close(),
      cleanupHandle.close(),
    ]);
    await closePrisma();
    await closeRedis();
    logger.info("Worker connections closed cleanly. Exiting.");
    process.exit(0);
  } catch (err) {
    logger.error({ err }, "Error during worker shutdown");
    process.exit(1);
  }
};

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("unhandledRejection", (err) => {
  logger.error({ error: sanitizeErrorForLog(err) }, "Unhandled promise rejection in worker");
});
