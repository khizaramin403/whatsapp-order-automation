import { OrderStatus, Prisma } from "@prisma/client";
import { systemPrisma as prisma } from "../config/prisma";
import { storageProvider } from "../storage/localStorageProvider";
import type { IStorageProvider } from "../storage/storageProvider";

export interface CleanupCutoffs {
  now: Date;
  webhookPayloadBefore: Date;
  refreshTokenBefore: Date;
  eventRecordBefore: Date;
  idleBotSessionBefore: Date;
  paymentProofBefore: Date;
}

export interface CleanupCounts {
  webhookPayloadsCleared: number;
  refreshTokensDeleted: number;
  pushSubscriptionsDeleted: number;
  orderEventsDeleted: number;
  botSessionsReset: number;
  paymentProofsExpired: number;
  paymentProofFilesDeleted: number;
  batchesExecuted: number;
}

export interface RunBatchedCleanupInput {
  cutoffs: CleanupCutoffs;
  pushMaxFailures: number;
  batchSize: number;
  dryRun: boolean;
  storage?: IStorageProvider;
}

const COMPLETED_PROOF_ORDER_STATUSES: OrderStatus[] = [
  OrderStatus.COMPLETED,
  OrderStatus.DELIVERED,
  OrderStatus.CANCELLED,
  OrderStatus.REJECTED,
];

export class CleanupRepository {
  private async runIdBatches(
    fetchIds: (cursorId?: string) => Promise<Array<{ id: string }>>,
    applyBatch: (ids: string[]) => Promise<number>,
    batchSize: number
  ): Promise<{ total: number; batches: number }> {
    let total = 0;
    let batches = 0;
    let cursorId: string | undefined;

    while (true) {
      const rows = await fetchIds(cursorId);
      if (rows.length === 0) break;

      const ids = rows.map((r) => r.id);
      const affected = await applyBatch(ids);
      total += affected;
      batches += 1;
      cursorId = ids[ids.length - 1];

      if (rows.length < batchSize) break;
    }

    return { total, batches };
  }

  async executeCleanup(input: RunBatchedCleanupInput): Promise<CleanupCounts> {
    const { cutoffs, pushMaxFailures, batchSize, dryRun } = input;
    const storage = input.storage ?? storageProvider;
    let batchesExecuted = 0;

    // 1. Raw webhook payloads older than 30 days -> clear body, keep wa_message_id row
    const webhookWhere: Prisma.MessageWhereInput = {
      created_at: { lt: cutoffs.webhookPayloadBefore },
      body: { not: null },
    };
    let webhookPayloadsCleared: number;
    if (dryRun) {
      webhookPayloadsCleared = await prisma.message.count({ where: webhookWhere });
    } else {
      const res = await this.runIdBatches(
        () =>
          prisma.message.findMany({
            where: webhookWhere,
            select: { id: true },
            orderBy: { id: "asc" },
            take: batchSize,
          }),
        async (ids) => {
          const updated = await prisma.message.updateMany({
            where: { id: { in: ids } },
            data: { body: null },
          });
          return updated.count;
        },
        batchSize
      );
      webhookPayloadsCleared = res.total;
      batchesExecuted += res.batches;
    }

    // 2. Expired and revoked refresh tokens older than 7 days
    const tokenWhere: Prisma.RefreshTokenWhereInput = {
      OR: [
        { expires_at: { lt: cutoffs.refreshTokenBefore } },
        { revoked_at: { not: null, lt: cutoffs.refreshTokenBefore } },
      ],
    };
    let refreshTokensDeleted: number;
    if (dryRun) {
      refreshTokensDeleted = await prisma.refreshToken.count({ where: tokenWhere });
    } else {
      const res = await this.runIdBatches(
        () =>
          prisma.refreshToken.findMany({
            where: tokenWhere,
            select: { id: true },
            orderBy: { id: "asc" },
            take: batchSize,
          }),
        async (ids) => {
          const deleted = await prisma.refreshToken.deleteMany({
            where: { id: { in: ids } },
          });
          return deleted.count;
        },
        batchSize
      );
      refreshTokensDeleted = res.total;
      batchesExecuted += res.batches;
    }

    // 3. Push subscriptions that failed repeatedly
    const pushWhere: Prisma.PushSubscriptionWhereInput = {
      failure_count: { gte: pushMaxFailures },
    };
    let pushSubscriptionsDeleted: number;
    if (dryRun) {
      pushSubscriptionsDeleted = await prisma.pushSubscription.count({ where: pushWhere });
    } else {
      const res = await this.runIdBatches(
        () =>
          prisma.pushSubscription.findMany({
            where: pushWhere,
            select: { id: true },
            orderBy: { id: "asc" },
            take: batchSize,
          }),
        async (ids) => {
          const deleted = await prisma.pushSubscription.deleteMany({
            where: { id: { in: ids } },
          });
          return deleted.count;
        },
        batchSize
      );
      pushSubscriptionsDeleted = res.total;
      batchesExecuted += res.batches;
    }

    // 4. Old order_events records older than 90 days (orders & customers stay intact)
    const eventWhere: Prisma.OrderEventWhereInput = {
      created_at: { lt: cutoffs.eventRecordBefore },
    };
    let orderEventsDeleted: number;
    if (dryRun) {
      orderEventsDeleted = await prisma.orderEvent.count({ where: eventWhere });
    } else {
      const res = await this.runIdBatches(
        () =>
          prisma.orderEvent.findMany({
            where: eventWhere,
            select: { id: true },
            orderBy: { id: "asc" },
            take: batchSize,
          }),
        async (ids) => {
          const deleted = await prisma.orderEvent.deleteMany({
            where: { id: { in: ids } },
          });
          return deleted.count;
        },
        batchSize
      );
      orderEventsDeleted = res.total;
      batchesExecuted += res.batches;
    }

    // 5. Very old idle bot sessions -> mark as reset (state=START, clear cart/context/human_until)
    const convWhere: Prisma.ConversationWhereInput = {
      updated_at: { lt: cutoffs.idleBotSessionBefore },
      OR: [
        { state: { not: "START" } },
        { cart_json: { not: Prisma.DbNull } },
        { human_until: { not: null } },
      ],
    };
    let botSessionsReset: number;
    if (dryRun) {
      botSessionsReset = await prisma.conversation.count({ where: convWhere });
    } else {
      const res = await this.runIdBatches(
        () =>
          prisma.conversation.findMany({
            where: convWhere,
            select: { id: true },
            orderBy: { id: "asc" },
            take: batchSize,
          }),
        async (ids) => {
          const updated = await prisma.conversation.updateMany({
            where: { id: { in: ids } },
            data: {
              state: "START",
              cart_json: Prisma.DbNull,
              context_json: {},
              human_until: null,
            },
          });
          return updated.count;
        },
        batchSize
      );
      botSessionsReset = res.total;
      batchesExecuted += res.batches;
    }

    // 6. Payment proof images older than N days after order completion -> delete file, mark row "expired"
    const proofWhere: Prisma.PaymentProofWhereInput = {
      status: "active",
      order: {
        status: { in: COMPLETED_PROOF_ORDER_STATUSES },
        updated_at: { lt: cutoffs.paymentProofBefore },
      },
    };
    let paymentProofsExpired = 0;
    let paymentProofFilesDeleted = 0;
    if (dryRun) {
      paymentProofsExpired = await prisma.paymentProof.count({ where: proofWhere });
      paymentProofFilesDeleted = paymentProofsExpired;
    } else {
      while (true) {
        const proofs = await prisma.paymentProof.findMany({
          where: proofWhere,
          select: {
            id: true,
            restaurant_id: true,
            storage_key: true,
          },
          orderBy: { id: "asc" },
          take: batchSize,
        });

        if (proofs.length === 0) break;

        for (const proof of proofs) {
          const deletedFile = await storage.deletePaymentProof({
            restaurantId: proof.restaurant_id,
            storageKey: proof.storage_key,
          });
          if (deletedFile) {
            paymentProofFilesDeleted += 1;
          }
        }

        const updated = await prisma.paymentProof.updateMany({
          where: { id: { in: proofs.map((p) => p.id) } },
          data: {
            status: "expired",
            expired_at: cutoffs.now,
          },
        });

        paymentProofsExpired += updated.count;
        batchesExecuted += 1;

        if (proofs.length < batchSize) break;
      }
    }

    return {
      webhookPayloadsCleared,
      refreshTokensDeleted,
      pushSubscriptionsDeleted,
      orderEventsDeleted,
      botSessionsReset,
      paymentProofsExpired,
      paymentProofFilesDeleted,
      batchesExecuted,
    };
  }
}

export const cleanupRepository = new CleanupRepository();
