import { z } from "zod";
import dotenv from "dotenv";

dotenv.config();

/**
 * Validated data retention constants and cleanup configuration (Step 6.3).
 *
 * - Orders, order_items, and customers are NEVER deleted by retention jobs.
 * - Messages keep their unique `wa_message_id` row for duplicate detection while clearing `body`.
 * - Payment proof rows stay in `payment_proofs` as `"expired"` for the audit trail while the file is deleted.
 */
export const RETENTION_DEFAULTS = {
  WEBHOOK_PAYLOAD_DAYS: 30,
  REFRESH_TOKEN_DAYS: 7,
  PUSH_SUBSCRIPTION_MAX_FAILURES: 5,
  EVENT_RECORD_DAYS: 90,
  IDLE_BOT_SESSION_DAYS: 30,
  PAYMENT_PROOF_DAYS: 180,
  CLEANUP_BATCH_SIZE: 500,
  /** Runs daily at 03:00 UTC (quiet hour). */
  CLEANUP_CRON: "0 3 * * *",
} as const;

const retentionEnvSchema = z.object({
  WEBHOOK_PAYLOAD_RETENTION_DAYS: z.coerce
    .number()
    .int()
    .min(1)
    .max(3650)
    .default(RETENTION_DEFAULTS.WEBHOOK_PAYLOAD_DAYS),
  REFRESH_TOKEN_RETENTION_DAYS: z.coerce
    .number()
    .int()
    .min(1)
    .max(3650)
    .default(RETENTION_DEFAULTS.REFRESH_TOKEN_DAYS),
  PUSH_SUBSCRIPTION_MAX_FAILURES: z.coerce
    .number()
    .int()
    .min(1)
    .max(100)
    .default(RETENTION_DEFAULTS.PUSH_SUBSCRIPTION_MAX_FAILURES),
  EVENT_RECORD_RETENTION_DAYS: z.coerce
    .number()
    .int()
    .min(1)
    .max(3650)
    .default(RETENTION_DEFAULTS.EVENT_RECORD_DAYS),
  IDLE_BOT_SESSION_DAYS: z.coerce
    .number()
    .int()
    .min(1)
    .max(3650)
    .default(RETENTION_DEFAULTS.IDLE_BOT_SESSION_DAYS),
  PAYMENT_PROOF_RETENTION_DAYS: z.coerce
    .number()
    .int()
    .min(1)
    .max(3650)
    .default(RETENTION_DEFAULTS.PAYMENT_PROOF_DAYS),
  CLEANUP_BATCH_SIZE: z.coerce
    .number()
    .int()
    .min(1)
    .max(5000)
    .default(RETENTION_DEFAULTS.CLEANUP_BATCH_SIZE),
  CLEANUP_CRON: z.string().trim().min(5).default(RETENTION_DEFAULTS.CLEANUP_CRON),
  CLEANUP_DRY_RUN: z.preprocess(
    (val) => val === true || val === "true" || val === "1",
    z.boolean().default(false)
  ),
});

export type RetentionConfig = z.infer<typeof retentionEnvSchema>;

export function loadRetentionConfig(
  source: Record<string, string | undefined> = process.env
): RetentionConfig {
  const parsed = retentionEnvSchema.safeParse(source);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((i) => `${i.path.join(".")}: ${i.message}`)
      .join("; ");
    throw new Error(`Invalid retention configuration: ${details}`);
  }
  return parsed.data;
}

export const retentionConfig: RetentionConfig = loadRetentionConfig();
