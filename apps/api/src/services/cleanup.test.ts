import crypto from "crypto";
import fs from "fs/promises";
import os from "os";
import path from "path";
import bcrypt from "bcrypt";
import jwt from "jsonwebtoken";
import request from "supertest";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { OrderStatus, OrderType, PaymentMethod, PaymentStatus, Role } from "@prisma/client";
import type { Queue } from "bullmq";
import app from "../app";
import { env } from "../config/env";
import { systemPrisma as prisma } from "../config/prisma";
import { runWithTenant } from "../config/tenantContext";
import { loadRetentionConfig, RETENTION_DEFAULTS } from "../config/retention";
import { LocalStorageProvider } from "../storage/localStorageProvider";
import { CleanupService } from "./cleanup.service";
import { whatsappRepository } from "../repositories/whatsapp.repository";
import { pushRepository } from "../repositories/push.repository";
import { processPushJob } from "../queues/push.worker";
import {
  RETENTION_CLEANUP_JOB,
  RETENTION_CLEANUP_SCHEDULER_ID,
  syncDailyCleanupSchedule,
  type CleanupJobData,
} from "../queues/cleanup.queue";
import { processCleanupJob } from "../queues/cleanup.worker";
import { logger } from "../utils/logger";
import { OrderService } from "./order.service";

describe("Step 6.3: Retention Cleanup Jobs, Dry-Run, Batching & Expired Payment Proofs", () => {
  const HOTEL_ID = "cccccccc-cccc-4000-8000-000000000001";
  const OWNER_ID = "cccccccc-cccc-4000-8000-000000000002";
  const CUST_ID = "cccccccc-cccc-4000-8000-000000000003";
  const CAT_ID = "cccccccc-cccc-4000-8000-000000000004";
  const ITEM_ID = "cccccccc-cccc-4000-8000-000000000005";

  let tempDir: string;
  let testStorage: LocalStorageProvider;
  let ownerToken: string;

  beforeAll(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "cleanup-proofs-test-"));
    testStorage = new LocalStorageProvider(tempDir);

    await prisma.restaurant.upsert({
      where: { id: HOTEL_ID },
      create: {
        id: HOTEL_ID,
        name: "Cleanup Test Hotel",
        slug: "cleanup-test-hotel",
        currency: "PKR",
        timezone: "Asia/Karachi",
        is_active: true,
      },
      update: { is_active: true },
    });

    const hash = await bcrypt.hash("Password123!", 10);
    await prisma.user.upsert({
      where: { id: OWNER_ID },
      create: {
        id: OWNER_ID,
        restaurant_id: HOTEL_ID,
        name: "Cleanup Owner",
        email: "cleanup_owner@test.local",
        password_hash: hash,
        role: Role.owner,
        is_active: true,
      },
      update: { is_active: true },
    });

    ownerToken = jwt.sign(
      { userId: OWNER_ID, restaurantId: HOTEL_ID, role: Role.owner },
      env.JWT_SECRET,
      { expiresIn: "15m" }
    );

    await prisma.customer.upsert({
      where: { id: CUST_ID },
      create: {
        id: CUST_ID,
        restaurant_id: HOTEL_ID,
        phone: "+923009991111",
        name: "Cleanup Customer",
        language: "en",
      },
      update: {},
    });

    await prisma.menuCategory.upsert({
      where: { id: CAT_ID },
      create: { id: CAT_ID, restaurant_id: HOTEL_ID, sort_order: 1 },
      update: {},
    });

    await prisma.menuItem.upsert({
      where: { id: ITEM_ID },
      create: {
        id: ITEM_ID,
        restaurant_id: HOTEL_ID,
        category_id: CAT_ID,
        price: 50000,
        is_available: true,
        sort_order: 1,
      },
      update: {},
    });
  });

  afterAll(async () => {
    await prisma.paymentProof.deleteMany({ where: { restaurant_id: HOTEL_ID } });
    await prisma.orderEvent.deleteMany({ where: { restaurant_id: HOTEL_ID } });
    await prisma.orderItem.deleteMany({ where: { restaurant_id: HOTEL_ID } });
    await prisma.order.deleteMany({ where: { restaurant_id: HOTEL_ID } });
    await prisma.message.deleteMany({ where: { restaurant_id: HOTEL_ID } });
    await prisma.conversation.deleteMany({ where: { restaurant_id: HOTEL_ID } });
    await prisma.pushSubscription.deleteMany({ where: { restaurant_id: HOTEL_ID } });
    await prisma.refreshToken.deleteMany({ where: { restaurant_id: HOTEL_ID } });
    await prisma.customer.deleteMany({ where: { restaurant_id: HOTEL_ID } });
    await prisma.menuItem.deleteMany({ where: { restaurant_id: HOTEL_ID } });
    await prisma.menuCategory.deleteMany({ where: { restaurant_id: HOTEL_ID } });
    await prisma.user.deleteMany({ where: { restaurant_id: HOTEL_ID } });
    await prisma.restaurant.deleteMany({ where: { id: HOTEL_ID } });
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it("validates retention defaults and custom configuration overrides", () => {
    const defaults = loadRetentionConfig({});
    expect(defaults.WEBHOOK_PAYLOAD_RETENTION_DAYS).toBe(RETENTION_DEFAULTS.WEBHOOK_PAYLOAD_DAYS);
    expect(defaults.REFRESH_TOKEN_RETENTION_DAYS).toBe(RETENTION_DEFAULTS.REFRESH_TOKEN_DAYS);
    expect(defaults.PUSH_SUBSCRIPTION_MAX_FAILURES).toBe(
      RETENTION_DEFAULTS.PUSH_SUBSCRIPTION_MAX_FAILURES
    );
    expect(defaults.EVENT_RECORD_RETENTION_DAYS).toBe(RETENTION_DEFAULTS.EVENT_RECORD_DAYS);
    expect(defaults.IDLE_BOT_SESSION_DAYS).toBe(RETENTION_DEFAULTS.IDLE_BOT_SESSION_DAYS);
    expect(defaults.PAYMENT_PROOF_RETENTION_DAYS).toBe(RETENTION_DEFAULTS.PAYMENT_PROOF_DAYS);
    expect(defaults.CLEANUP_DRY_RUN).toBe(false);

    const custom = loadRetentionConfig({
      PAYMENT_PROOF_RETENTION_DAYS: "90",
      CLEANUP_BATCH_SIZE: "2",
      CLEANUP_DRY_RUN: "true",
    });
    expect(custom.PAYMENT_PROOF_RETENTION_DAYS).toBe(90);
    expect(custom.CLEANUP_BATCH_SIZE).toBe(2);
    expect(custom.CLEANUP_DRY_RUN).toBe(true);

    expect(() => loadRetentionConfig({ PAYMENT_PROOF_RETENTION_DAYS: "0" })).toThrow();
    expect(() => loadRetentionConfig({ CLEANUP_BATCH_SIZE: "99999" })).toThrow();
  });

  it("applies every retention rule accurately via time travel, preserves orders/customers/wa_message_id, supports dry-run & batches, and expires proof files", async () => {
    const baseNow = new Date("2026-12-15T03:00:00.000Z");
    const daysAgo = (days: number) => new Date(baseNow.getTime() - days * 24 * 60 * 60 * 1000);

    // 1. Messages: 3 old (>30d) + 1 fresh (<30d)
    const oldWaIds = [`wamid.old1.${Date.now()}`, `wamid.old2.${Date.now()}`, `wamid.old3.${Date.now()}`];
    const freshWaId = `wamid.fresh.${Date.now()}`;
    await prisma.message.createMany({
      data: [
        ...oldWaIds.map((waId) => ({
          restaurant_id: HOTEL_ID,
          customer_id: CUST_ID,
          wa_message_id: waId,
          direction: "inbound",
          type: "text",
          body: '{"secret":"old payload"}',
          created_at: daysAgo(45),
        })),
        {
          restaurant_id: HOTEL_ID,
          customer_id: CUST_ID,
          wa_message_id: freshWaId,
          direction: "inbound",
          type: "text",
          body: "recent hello",
          created_at: daysAgo(5),
        },
      ],
    });

    // 2. Refresh tokens: 2 expired/revoked (>7d) + 1 recently revoked (2d) + 1 active
    const oldExpiredTok = await prisma.refreshToken.create({
      data: {
        user_id: OWNER_ID,
        restaurant_id: HOTEL_ID,
        token_hash: `hash_exp_${crypto.randomUUID()}`,
        expires_at: daysAgo(10),
      },
    });
    const oldRevokedTok = await prisma.refreshToken.create({
      data: {
        user_id: OWNER_ID,
        restaurant_id: HOTEL_ID,
        token_hash: `hash_rev_${crypto.randomUUID()}`,
        expires_at: new Date(baseNow.getTime() + 5 * 86400_000),
        revoked_at: daysAgo(9),
      },
    });
    const recentRevokedTok = await prisma.refreshToken.create({
      data: {
        user_id: OWNER_ID,
        restaurant_id: HOTEL_ID,
        token_hash: `hash_recent_rev_${crypto.randomUUID()}`,
        expires_at: new Date(baseNow.getTime() + 10 * 86400_000),
        revoked_at: daysAgo(2),
      },
    });
    const activeTok = await prisma.refreshToken.create({
      data: {
        user_id: OWNER_ID,
        restaurant_id: HOTEL_ID,
        token_hash: `hash_act_${crypto.randomUUID()}`,
        expires_at: new Date(baseNow.getTime() + 10 * 86400_000),
      },
    });

    // 3. Push subscriptions: 1 repeatedly failed (5 failures) + 1 healthy (1 failure)
    const deadPush = await prisma.pushSubscription.create({
      data: {
        restaurant_id: HOTEL_ID,
        user_id: OWNER_ID,
        endpoint: `https://push.test/dead-${crypto.randomUUID()}`,
        keys: { p256dh: "k1", auth: "a1" },
        failure_count: 5,
        last_failed_at: daysAgo(1),
      },
    });
    const healthyPush = await prisma.pushSubscription.create({
      data: {
        restaurant_id: HOTEL_ID,
        user_id: OWNER_ID,
        endpoint: `https://push.test/ok-${crypto.randomUUID()}`,
        keys: { p256dh: "k2", auth: "a2" },
        failure_count: 1,
      },
    });

    // 4. Orders + order_events + payment_proofs
    // Order A: completed 200 days ago with real proof file on disk -> proof expires, events > 90d pruned, order untouched!
    const storedOld = await testStorage.savePaymentProof({
      restaurantId: HOTEL_ID,
      buffer: Buffer.from("fake-jpeg-old"),
      mimeType: "image/jpeg",
    });
    const oldCompletedOrder = await prisma.order.create({
      data: {
        restaurant_id: HOTEL_ID,
        customer_id: CUST_ID,
        number: `CLN-${Date.now()}-1`,
        type: OrderType.delivery,
        status: OrderStatus.COMPLETED,
        payment_method: PaymentMethod.online,
        payment_status: PaymentStatus.verified,
        subtotal: 50000,
        delivery_fee: 0,
        total: 50000,
        created_at: daysAgo(200),
        updated_at: daysAgo(200),
        items: {
          create: {
            restaurant_id: HOTEL_ID,
            menu_item_id: ITEM_ID,
            name_snapshot: "Cleanup Dish",
            price_snapshot: 50000,
            qty: 1,
          },
        },
      },
    });
    const oldProof = await prisma.paymentProof.create({
      data: {
        restaurant_id: HOTEL_ID,
        order_id: oldCompletedOrder.id,
        storage_key: storedOld.storageKey,
        created_at: daysAgo(200),
      },
    });
    const oldEvent1 = await prisma.orderEvent.create({
      data: {
        restaurant_id: HOTEL_ID,
        order_id: oldCompletedOrder.id,
        status: OrderStatus.PENDING,
        created_at: daysAgo(120),
      },
    });
    const oldEvent2 = await prisma.orderEvent.create({
      data: {
        restaurant_id: HOTEL_ID,
        order_id: oldCompletedOrder.id,
        status: OrderStatus.COMPLETED,
        created_at: daysAgo(100),
      },
    });
    const recentEvent = await prisma.orderEvent.create({
      data: {
        restaurant_id: HOTEL_ID,
        order_id: oldCompletedOrder.id,
        status: OrderStatus.COMPLETED,
        note: "recent audit note",
        created_at: daysAgo(20),
      },
    });

    // Order B: completed 30 days ago with real proof file -> proof stays active!
    const storedRecent = await testStorage.savePaymentProof({
      restaurantId: HOTEL_ID,
      buffer: Buffer.from("fake-jpeg-recent"),
      mimeType: "image/jpeg",
    });
    const recentCompletedOrder = await prisma.order.create({
      data: {
        restaurant_id: HOTEL_ID,
        customer_id: CUST_ID,
        number: `CLN-${Date.now()}-2`,
        type: OrderType.delivery,
        status: OrderStatus.COMPLETED,
        payment_method: PaymentMethod.online,
        payment_status: PaymentStatus.verified,
        subtotal: 50000,
        delivery_fee: 0,
        total: 50000,
        created_at: daysAgo(30),
        updated_at: daysAgo(30),
      },
    });
    const recentProof = await prisma.paymentProof.create({
      data: {
        restaurant_id: HOTEL_ID,
        order_id: recentCompletedOrder.id,
        storage_key: storedRecent.storageKey,
        created_at: daysAgo(30),
      },
    });

    // 5. Conversations: 1 idle > 30d + 1 active (<30d)
    const oldConv = await prisma.conversation.create({
      data: {
        restaurant_id: HOTEL_ID,
        customer_id: CUST_ID,
        state: "CART",
        cart_json: { items: [{ menuItemId: ITEM_ID, qty: 2 }] },
        context_json: { pendingItemId: ITEM_ID },
        human_until: daysAgo(35),
      },
    });
    await prisma.$executeRaw`UPDATE "conversations" SET "updated_at" = ${daysAgo(40)} WHERE "id" = ${oldConv.id}`;

    const freshConv = await prisma.conversation.create({
      data: {
        restaurant_id: HOTEL_ID,
        customer_id: CUST_ID,
        state: "MENU",
        cart_json: { items: [{ menuItemId: ITEM_ID, qty: 1 }] },
        context_json: { menuView: "categories" },
      },
    });

    const cleanupSvc = new CleanupService();
    const batchConfig = loadRetentionConfig({
      CLEANUP_BATCH_SIZE: "2",
      PAYMENT_PROOF_RETENTION_DAYS: "180",
    });

    const logSpy = vi.spyOn(logger, "info");

    // --- A) DRY RUN: deletes nothing, logs aggregate counts without PII ---
    const dryReport = await cleanupSvc.runCleanup({
      now: baseNow,
      dryRun: true,
      config: batchConfig,
      storage: testStorage,
    });

    expect(dryReport.dryRun).toBe(true);
    expect(dryReport.webhookPayloadsCleared).toBeGreaterThanOrEqual(3);
    expect(dryReport.refreshTokensDeleted).toBeGreaterThanOrEqual(2);
    expect(dryReport.pushSubscriptionsDeleted).toBeGreaterThanOrEqual(1);
    expect(dryReport.orderEventsDeleted).toBeGreaterThanOrEqual(2);
    expect(dryReport.botSessionsReset).toBeGreaterThanOrEqual(1);
    expect(dryReport.paymentProofsExpired).toBeGreaterThanOrEqual(1);

    const logCallStr = JSON.stringify(logSpy.mock.calls.at(-1));
    expect(logCallStr).not.toContain("+923009991111");
    expect(logCallStr).not.toContain("cleanup_owner@test.local");
    expect(logCallStr).not.toContain("secret");

    // Verify dry-run changed NOTHING
    expect(
      (await prisma.message.findUnique({ where: { wa_message_id: oldWaIds[0] } }))?.body
    ).toBe('{"secret":"old payload"}');
    expect(
      await testStorage.getPaymentProof({ restaurantId: HOTEL_ID, storageKey: storedOld.storageKey })
    ).not.toBeNull();
    expect((await prisma.paymentProof.findUnique({ where: { id: oldProof.id } }))?.status).toBe(
      "active"
    );

    // --- B) REAL RUN WITH BATCH SIZE 2 ---
    const realReport = await cleanupSvc.runCleanup({
      now: baseNow,
      dryRun: false,
      config: batchConfig,
      storage: testStorage,
    });

    expect(realReport.dryRun).toBe(false);
    expect(realReport.batchesExecuted).toBeGreaterThanOrEqual(3);
    expect(realReport.webhookPayloadsCleared).toBeGreaterThanOrEqual(3);
    expect(realReport.refreshTokensDeleted).toBeGreaterThanOrEqual(2);
    expect(realReport.pushSubscriptionsDeleted).toBeGreaterThanOrEqual(1);
    expect(realReport.orderEventsDeleted).toBeGreaterThanOrEqual(2);
    expect(realReport.botSessionsReset).toBeGreaterThanOrEqual(1);
    expect(realReport.paymentProofsExpired).toBeGreaterThanOrEqual(1);
    expect(realReport.paymentProofFilesDeleted).toBeGreaterThanOrEqual(1);

    // 1. Webhook payloads cleared, wa_message_id kept for dedupe; fresh kept
    for (const oldWa of oldWaIds) {
      const msg = await prisma.message.findUnique({ where: { wa_message_id: oldWa } });
      expect(msg).not.toBeNull();
      expect(msg?.body).toBeNull();
      const dupCheck = await runWithTenant(HOTEL_ID, () =>
        whatsappRepository.createInboundMessageIfNotExists({
          restaurantId: HOTEL_ID,
          customerId: CUST_ID,
          waMessageId: oldWa,
          type: "text",
          body: "replay",
        })
      );
      expect(dupCheck.created).toBe(false);
    }
    expect(
      (await prisma.message.findUnique({ where: { wa_message_id: freshWaId } }))?.body
    ).toBe("recent hello");

    // 2. Refresh tokens: old expired & old revoked deleted; recent revoked & active kept
    expect(await prisma.refreshToken.findUnique({ where: { id: oldExpiredTok.id } })).toBeNull();
    expect(await prisma.refreshToken.findUnique({ where: { id: oldRevokedTok.id } })).toBeNull();
    expect(
      await prisma.refreshToken.findUnique({ where: { id: recentRevokedTok.id } })
    ).not.toBeNull();
    expect(await prisma.refreshToken.findUnique({ where: { id: activeTok.id } })).not.toBeNull();

    // 3. Push subscriptions: >=5 failures deleted, <5 kept
    expect(await prisma.pushSubscription.findUnique({ where: { id: deadPush.id } })).toBeNull();
    expect(
      await prisma.pushSubscription.findUnique({ where: { id: healthyPush.id } })
    ).not.toBeNull();

    // 4. Order events > 90d deleted, < 90d kept
    expect(await prisma.orderEvent.findUnique({ where: { id: oldEvent1.id } })).toBeNull();
    expect(await prisma.orderEvent.findUnique({ where: { id: oldEvent2.id } })).toBeNull();
    expect(await prisma.orderEvent.findUnique({ where: { id: recentEvent.id } })).not.toBeNull();

    // 5. Idle bot conversation > 30d reset, fresh untouched
    const reloadedOldConv = await prisma.conversation.findUnique({ where: { id: oldConv.id } });
    expect(reloadedOldConv?.state).toBe("START");
    expect(reloadedOldConv?.cart_json).toBeNull();
    expect(reloadedOldConv?.human_until).toBeNull();

    const reloadedFreshConv = await prisma.conversation.findUnique({ where: { id: freshConv.id } });
    expect(reloadedFreshConv?.state).toBe("MENU");
    expect(reloadedFreshConv?.cart_json).not.toBeNull();

    // 6. Payment proof: file deleted, DB row preserved as "expired", recent proof untouched
    const reloadedOldProof = await prisma.paymentProof.findUnique({ where: { id: oldProof.id } });
    expect(reloadedOldProof?.status).toBe("expired");
    expect(reloadedOldProof?.expired_at).toEqual(baseNow);
    expect(
      await testStorage.getPaymentProof({ restaurantId: HOTEL_ID, storageKey: storedOld.storageKey })
    ).toBeNull();

    const reloadedRecentProof = await prisma.paymentProof.findUnique({
      where: { id: recentProof.id },
    });
    expect(reloadedRecentProof?.status).toBe("active");
    expect(
      await testStorage.getPaymentProof({
        restaurantId: HOTEL_ID,
        storageKey: storedRecent.storageKey,
      })
    ).not.toBeNull();

    // Dashboard API shows expired status on order detail and returns 410 PAYMENT_PROOF_EXPIRED on image fetch
    const orderDetailRes = await request(app)
      .get(`/api/v1/orders/${oldCompletedOrder.id}`)
      .set("Authorization", `Bearer ${ownerToken}`);
    expect(orderDetailRes.status).toBe(200);
    expect(orderDetailRes.body.data.payment_proofs[0].status).toBe("expired");

    const svcWithTempStorage = new OrderService(undefined, testStorage);
    await expect(
      svcWithTempStorage.getPaymentProof(
        { userId: OWNER_ID, restaurantId: HOTEL_ID, role: Role.owner },
        oldCompletedOrder.id
      )
    ).rejects.toMatchObject({
      statusCode: 410,
      code: "PAYMENT_PROOF_EXPIRED",
    });

    // Orders, order_items, and customers are NEVER deleted
    expect(
      await prisma.order.findUnique({ where: { id: oldCompletedOrder.id } })
    ).not.toBeNull();
    expect(
      await prisma.orderItem.count({ where: { order_id: oldCompletedOrder.id } })
    ).toBe(1);
    expect(await prisma.customer.findUnique({ where: { id: CUST_ID } })).not.toBeNull();

    // Idempotent second run finds 0 items
    const secondRun = await cleanupSvc.runCleanup({
      now: baseNow,
      dryRun: false,
      config: batchConfig,
      storage: testStorage,
    });
    expect(secondRun.webhookPayloadsCleared).toBe(0);
    expect(secondRun.paymentProofsExpired).toBe(0);

    logSpy.mockRestore();
  });

  it("tracks push delivery failures in push_subscriptions and registers daily BullMQ scheduler", async () => {
    const endpoint = `https://push.test/fail-track-${crypto.randomUUID()}`;
    const saved = await runWithTenant(HOTEL_ID, () =>
      pushRepository.upsertSubscription({
        restaurantId: HOTEL_ID,
        userId: OWNER_ID,
        endpoint,
        keys: { p256dh: "pk", auth: "ak" },
        pushEnabled: true,
      })
    );

    // Simulate 2 permanent 400 delivery failures -> failure_count becomes 2
    const failingClient = {
      isConfigured: () => true,
      sendNotification: vi.fn(async () => {
        const err = new Error("Bad subscription") as Error & { statusCode?: number };
        err.statusCode = 400;
        throw err;
      }),
    };

    await processPushJob(
      {
        type: "order.created",
        restaurantId: HOTEL_ID,
        orderId: "ord-push-fail",
        orderNumber: "9001",
        totalMinor: 10000,
      },
      { pushClient: failingClient }
    );
    await processPushJob(
      {
        type: "order.created",
        restaurantId: HOTEL_ID,
        orderId: "ord-push-fail-2",
        orderNumber: "9002",
        totalMinor: 10000,
      },
      { pushClient: failingClient }
    );

    const subAfterFail = await prisma.pushSubscription.findUnique({ where: { id: saved.id } });
    expect(subAfterFail?.failure_count).toBeGreaterThanOrEqual(2);
    expect(subAfterFail?.last_failed_at).not.toBeNull();

    // Verify BullMQ scheduler registration and worker handler delegation
    const upsertSpy = vi.fn(async () => undefined);
    const fakeQueue = {
      upsertJobScheduler: upsertSpy,
    } as unknown as Queue<CleanupJobData>;
    await syncDailyCleanupSchedule(fakeQueue);
    expect(upsertSpy).toHaveBeenCalledWith(
      RETENTION_CLEANUP_SCHEDULER_ID,
      expect.objectContaining({ pattern: RETENTION_DEFAULTS.CLEANUP_CRON }),
      expect.objectContaining({ name: RETENTION_CLEANUP_JOB })
    );

    const fakeCleanupSvc = {
      runCleanup: vi.fn(async () => ({
        dryRun: true,
        executedAt: new Date().toISOString(),
        durationMs: 1,
        webhookPayloadsCleared: 0,
        refreshTokensDeleted: 0,
        pushSubscriptionsDeleted: 0,
        orderEventsDeleted: 0,
        botSessionsReset: 0,
        paymentProofsExpired: 0,
        paymentProofFilesDeleted: 0,
        batchesExecuted: 0,
        retentionDays: {
          webhookPayloads: 30,
          refreshTokens: 7,
          pushMaxFailures: 5,
          orderEvents: 90,
          idleBotSessions: 30,
          paymentProofs: 180,
        },
      })),
    } as unknown as CleanupService;

    const workerRes = await processCleanupJob({ triggeredBy: "schedule" }, { service: fakeCleanupSvc });
    expect(workerRes.dryRun).toBe(true);
    expect(fakeCleanupSvc.runCleanup).toHaveBeenCalledTimes(1);
  });
});
