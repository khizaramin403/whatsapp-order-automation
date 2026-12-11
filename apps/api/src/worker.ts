import { closePrisma, closeRedis } from "./config";
import { createWhatsappWorker } from "./queues/whatsapp.worker";
import { logger } from "./utils/logger";

const handle = createWhatsappWorker(10);

logger.info("WhatsApp BullMQ worker process started");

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
    await handle.close();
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
