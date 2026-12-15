import crypto from "crypto";
import { captureApiException, flushSentry, initSentry, isSentryEnabled } from "../config/sentry";
import { logger } from "../utils/logger";

async function main(): Promise<void> {
  if (!isSentryEnabled()) {
    logger.warn("SENTRY_DSN is not set; Sentry is disabled. Set SENTRY_DSN in apps/api/.env to send a test event.");
    return;
  }

  initSentry();
  const requestId = crypto.randomUUID();
  const testErr = new Error(
    "Step 6.6 Sentry verification error (test phone +923001234567 should be masked)"
  );

  const eventId = captureApiException(testErr, {
    restaurantId: "00000000-0000-4000-8000-000000000001",
    role: "owner",
    requestId,
    source: "cli:sentry:test",
    extra: {
      phone: "+923001234567",
      address: "123 Secret Street",
      body: "Private customer message",
      token: "Bearer super_secret_token_12345",
    },
  });

  await flushSentry(5000);
  logger.info({ eventId, requestId }, "Sent scrubbed test error to Sentry");
}

main().catch((err) => {
  logger.error({ err }, "Failed to send Sentry test error");
  process.exit(1);
});
