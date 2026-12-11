/**
 * Bot business constants (Section 12 & Step 4.4).
 */
export const BOT_LIMITS = {
  /** Maximum quantity allowed for a single menu item in a customer's cart. */
  MAX_QTY_PER_ITEM: 20,
  /** Default human agent takeover window duration (30 minutes). */
  HUMAN_HANDOFF_DURATION_MS: 30 * 60 * 1000,
} as const;
