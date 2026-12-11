/**
 * Bot business constants (Section 12, Step 4.4 & Step 4.5).
 */
export const BOT_LIMITS = {
  /** Maximum quantity allowed for a single menu item in a customer's cart. */
  MAX_QTY_PER_ITEM: 20,
  /** Default human agent takeover window duration (30 minutes). */
  HUMAN_HANDOFF_DURATION_MS: 30 * 60 * 1000,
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
