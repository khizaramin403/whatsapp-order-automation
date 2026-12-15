import {
  loadRetentionConfig,
  type RetentionConfig,
} from "../config/retention";
import {
  cleanupRepository,
  type CleanupCounts,
  type CleanupCutoffs,
  type CleanupRepository,
} from "../repositories/cleanup.repository";
import type { IStorageProvider } from "../storage/storageProvider";
import { logger } from "../utils/logger";

const MS_PER_DAY = 24 * 60 * 60 * 1000;

export interface RunCleanupOptions {
  now?: Date;
  dryRun?: boolean;
  config?: RetentionConfig;
  storage?: IStorageProvider;
}

export interface CleanupRunReport extends CleanupCounts {
  dryRun: boolean;
  executedAt: string;
  durationMs: number;
  retentionDays: {
    webhookPayloads: number;
    refreshTokens: number;
    pushMaxFailures: number;
    orderEvents: number;
    idleBotSessions: number;
    paymentProofs: number;
  };
}

export function computeCleanupCutoffs(now: Date, config: RetentionConfig): CleanupCutoffs {
  const t = now.getTime();
  return {
    now,
    webhookPayloadBefore: new Date(t - config.WEBHOOK_PAYLOAD_RETENTION_DAYS * MS_PER_DAY),
    refreshTokenBefore: new Date(t - config.REFRESH_TOKEN_RETENTION_DAYS * MS_PER_DAY),
    eventRecordBefore: new Date(t - config.EVENT_RECORD_RETENTION_DAYS * MS_PER_DAY),
    idleBotSessionBefore: new Date(t - config.IDLE_BOT_SESSION_DAYS * MS_PER_DAY),
    paymentProofBefore: new Date(t - config.PAYMENT_PROOF_RETENTION_DAYS * MS_PER_DAY),
  };
}

export class CleanupService {
  constructor(private readonly repo: CleanupRepository = cleanupRepository) {}

  async runCleanup(options: RunCleanupOptions = {}): Promise<CleanupRunReport> {
    const startedAt = Date.now();
    const config = options.config ?? loadRetentionConfig();
    const now = options.now ?? new Date();
    const dryRun = options.dryRun ?? config.CLEANUP_DRY_RUN;

    const cutoffs = computeCleanupCutoffs(now, config);
    const counts = await this.repo.executeCleanup({
      cutoffs,
      pushMaxFailures: config.PUSH_SUBSCRIPTION_MAX_FAILURES,
      batchSize: config.CLEANUP_BATCH_SIZE,
      dryRun,
      storage: options.storage,
    });

    const report: CleanupRunReport = {
      ...counts,
      dryRun,
      executedAt: now.toISOString(),
      durationMs: Date.now() - startedAt,
      retentionDays: {
        webhookPayloads: config.WEBHOOK_PAYLOAD_RETENTION_DAYS,
        refreshTokens: config.REFRESH_TOKEN_RETENTION_DAYS,
        pushMaxFailures: config.PUSH_SUBSCRIPTION_MAX_FAILURES,
        orderEvents: config.EVENT_RECORD_RETENTION_DAYS,
        idleBotSessions: config.IDLE_BOT_SESSION_DAYS,
        paymentProofs: config.PAYMENT_PROOF_RETENTION_DAYS,
      },
    };

    // Safe aggregate summary log with zero PII
    logger.info(
      {
        dryRun: report.dryRun,
        durationMs: report.durationMs,
        batchesExecuted: report.batchesExecuted,
        counts: {
          webhookPayloadsCleared: report.webhookPayloadsCleared,
          refreshTokensDeleted: report.refreshTokensDeleted,
          pushSubscriptionsDeleted: report.pushSubscriptionsDeleted,
          orderEventsDeleted: report.orderEventsDeleted,
          botSessionsReset: report.botSessionsReset,
          paymentProofsExpired: report.paymentProofsExpired,
          paymentProofFilesDeleted: report.paymentProofFilesDeleted,
        },
        retentionDays: report.retentionDays,
      },
      dryRun
        ? "Daily retention cleanup dry-run completed (no records modified)"
        : "Daily retention cleanup completed"
    );

    return report;
  }
}

export const cleanupService = new CleanupService();
