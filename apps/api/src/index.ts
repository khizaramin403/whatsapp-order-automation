import { initSentry, captureApiException, flushSentry } from "./config/sentry";

initSentry();

import app from "./app";
import { env, closePrisma, closeRedis } from "./config";
import { closeWhatsappQueue } from "./queues/whatsapp.queue";
import { closeWhatsappOutboundQueue } from "./queues/whatsappOutbound.queue";
import { closePushQueue } from "./queues/push.queue";
import { closeEmailQueue } from "./queues/email.queue";
import { closeCleanupQueue } from "./queues/cleanup.queue";
import { eventHub } from "./events/eventHub";
import { logger } from "./utils/logger";
import { sanitizeErrorForLog } from "./utils/mask";

const server = app.listen(env.PORT, () => {
  logger.info(
    { port: env.PORT, env: env.NODE_ENV },
    `API server running in ${env.NODE_ENV} mode on port ${env.PORT}`
  );
  logger.info(`Health check available at http://localhost:${env.PORT}/health`);
  logger.info(`Readiness check available at http://localhost:${env.PORT}/ready`);
  logger.info(`API v1 root available at http://localhost:${env.PORT}/api/v1`);
});

let shuttingDown = false;

const shutdown = async (signal: string) => {
  if (shuttingDown) return;
  shuttingDown = true;

  logger.info(`Received ${signal}. Shutting down server gracefully...`);

  const forceTimer = setTimeout(() => {
    logger.error("Graceful shutdown timed out. Forcing process exit.");
    process.exit(1);
  }, 10000);
  forceTimer.unref();

  try {
    // Stop accepting new connections and allow in-flight requests to complete
    await new Promise<void>((resolve, reject) => {
      server.close((err) => {
        if (err) reject(err);
        else resolve();
      });
      if (typeof server.closeIdleConnections === "function") {
        server.closeIdleConnections();
      }
    });
    logger.info("HTTP server closed.");

    await Promise.all([
      eventHub.close(),
      closeWhatsappQueue(),
      closeWhatsappOutboundQueue(),
      closePushQueue(),
      closeEmailQueue(),
      closeCleanupQueue(),
    ]);
    await closePrisma();
    await closeRedis();
    await flushSentry(2000);
    logger.info("All connections closed. Exiting process.");
    process.exit(0);
  } catch (err) {
    logger.error({ error: sanitizeErrorForLog(err) }, "Error during API graceful shutdown");
    captureApiException(err, { source: "api:shutdown" });
    await flushSentry(1000);
    process.exit(1);
  }
};

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("unhandledRejection", (err) => {
  logger.error({ error: sanitizeErrorForLog(err) }, "Unhandled promise rejection in API");
  captureApiException(err, { source: "api:unhandledRejection" });
});
process.on("uncaughtException", (err) => {
  logger.error({ error: sanitizeErrorForLog(err) }, "Uncaught exception in API");
  captureApiException(err, { source: "api:uncaughtException" });
  void flushSentry(2000).finally(() => process.exit(1));
});
