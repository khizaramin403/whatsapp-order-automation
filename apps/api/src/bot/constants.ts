/**
 * Bot business constants (Section 12, Step 4.4 & Step 4.5).
 */
import { env } from "../config/env.js";

export const BOT_LIMITS = {
  /** Maximum quantity allowed for a single menu item in a customer's cart. */
  MAX_QTY_PER_ITEM: 20,
  /** Default human agent takeover window duration (2 hours, configurable). */
  HUMAN_HANDOFF_DURATION_MS: env.BOT_HUMAN_TAKEOVER_HOURS * 60 * 60 * 1000,
  /** Conversation inactivity timeout before resetting stale in-progress state (2 hours, configurable). */
  IDLE_RESET_MS: env.BOT_IDLE_RESET_HOURS * 60 * 60 * 1000,
  /** Maximum inbound messages per customer and hotel within a 60-second window. */
  SPAM_MAX_MESSAGES_PER_MIN: env.BOT_SPAM_MAX_PER_MIN,
  /** Fixed 60-second sliding/fixed window for per-customer spam counting. */
  SPAM_WINDOW_SECONDS: 60,
  /** Temporary mute duration in minutes when spam threshold is exceeded. */
  SPAM_BLOCK_MINUTES: env.BOT_SPAM_BLOCK_MINUTES,
  /** Maximum file size for uploaded payment proof screenshots/PDFs (5 MB). */
  MAX_PROOF_FILE_BYTES: 5 * 1024 * 1024,
  /** Minimum character length for a typed delivery address. */
  MIN_ADDRESS_LENGTH: 4,
} as const;

export const ALLOWED_PROOF_MIME_TYPES = new Set<string>([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
  "application/pdf",
]);

export function normalizeProofMimeType(mimeType: string | null | undefined): string {
  if (!mimeType) return "";
  return mimeType.split(";")[0].trim().toLowerCase();
}
