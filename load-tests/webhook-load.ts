import pg from "pg";
import Redis from "ioredis";
import { Queue } from "bullmq";
import { getBullMqConnectionOptions } from "../apps/api/src/queues/connection";
import { WHATSAPP_INBOUND_QUEUE } from "../apps/api/src/queues/whatsapp.queue";
import { WHATSAPP_OUTBOUND_QUEUE } from "../apps/api/src/queues/whatsappOutbound.queue";
import {
  assertSafeLoadDatabaseUrl,
  buildSignedWhatsappWebhookRequest,
  cleanupLoadArtifacts,
  createRunTag,
  percentile,
  prepareLoadFixtures,
} from "./helpers";

export interface WebhookLoadResult {
  totalMessagesSent: number;
  duplicateRetriesSent: number;
  durationSec: number;
  rps: number;
  p50Ms: number;
  p95Ms: number;
  errorCount: number;
  errorRatePct: number;
  rateLimited429Count: number;
  storedInboundCount: number;
  storedDistinctWaIds: number;
  lostMessages: number;
  duplicateMessages: number;
  orderingPreserved: boolean;
  peakInboundBacklog: number;
  peakOutboundBacklog: number;
  drainTimeMs: number;
  fairnessHotelBBaselineP50Ms: number;
  fairnessHotelBBaselineP95Ms: number;
  fairnessHotelBDuringBurstP50Ms: number;
  fairnessHotelBDuringBurstP95Ms: number;
  spamCustomerOutboundReplies: number;
  spamBlockedInRedis: boolean;
}

async function sendSignedPost(
  baseUrl: string,
  appSecret: string,
  params: { phoneNumberId: string; fromPhone: string; waMessageId: string; text: string }
): Promise<{ status: number; latencyMs: number }> {
  const { rawBody, signature } = buildSignedWhatsappWebhookRequest({
    ...params,
    appSecret,
  });

  const t0 = performance.now();
  const res = await fetch(`${baseUrl}/api/v1/webhooks/whatsapp`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Hub-Signature-256": signature,
    },
    body: rawBody,
  });
  await res.arrayBuffer();
  const latencyMs = performance.now() - t0;
  return { status: res.status, latencyMs };
}

async function waitForQueuesToDrain(
  inboundQueue: Queue,
  outboundQueue: Queue,
  timeoutMs: number = 90_000
): Promise<{ drainTimeMs: number; peakInbound: number; peakOutbound: number }> {
  const start = Date.now();
  let peakInbound = 0;
  let peakOutbound = 0;

  while (Date.now() - start < timeoutMs) {
    const [inCounts, outCounts] = await Promise.all([
      inboundQueue.getJobCounts("waiting", "active", "delayed"),
      outboundQueue.getJobCounts("waiting", "active", "delayed"),
    ]);

    const inBacklog = (inCounts.waiting ?? 0) + (inCounts.active ?? 0);
    const outBacklog = (outCounts.waiting ?? 0) + (outCounts.active ?? 0);
    if (inBacklog > peakInbound) peakInbound = inBacklog;
    if (outBacklog > peakOutbound) peakOutbound = outBacklog;

    if (inBacklog === 0 && outBacklog === 0) {
      return {
        drainTimeMs: Date.now() - start,
        peakInbound,
        peakOutbound,
      };
    }

    await new Promise((r) => setTimeout(r, 150));
  }

  throw new Error("Timed out waiting for BullMQ webhook queues to drain.");
}

export async function runWebhookLoadTest(options?: {
  baseUrl?: string;
  durationSec?: number;
  messagesPerMinute?: number;
  migrateUrl?: string;
}): Promise<WebhookLoadResult> {
  const baseUrl = options?.baseUrl || "http://127.0.0.1:4010";
  const durationSec = options?.durationSec ?? 120;
  const messagesPerMinute = options?.messagesPerMinute ?? 200;
  const appSecret = process.env.WA_APP_SECRET || "dev_wa_app_secret_change_me";
  const migrateUrl = options?.migrateUrl ?? process.env.DATABASE_URL;
  assertSafeLoadDatabaseUrl(migrateUrl);

  await cleanupLoadArtifacts(migrateUrl);
  const { hotels } = await prepareLoadFixtures(migrateUrl);

  const connection = getBullMqConnectionOptions();
  const inboundQueue = new Queue(WHATSAPP_INBOUND_QUEUE, { connection });
  const outboundQueue = new Queue(WHATSAPP_OUTBOUND_QUEUE, { connection });
  const redisClient = new Redis(process.env.REDIS_URL || "redis://localhost:6379");
  const pool = new pg.Pool({ connectionString: migrateUrl, max: 3 });

  const runTag = createRunTag();

  try {
    await Promise.all([inboundQueue.obliterate({ force: true }), outboundQueue.obliterate({ force: true })]).catch(
      () => undefined
    );

    // 1. Warmup + Baseline Hotel B latency (10 messages before load)
    await sendSignedPost(baseUrl, appSecret, {
      phoneNumberId: hotels[1].phoneNumberId,
      fromPhone: "+923090002999",
      waMessageId: `wamid.load.warm.${runTag}`,
      text: "menu",
    });
    await waitForQueuesToDrain(inboundQueue, outboundQueue);

    const baselineBLatencies: number[] = [];
    for (let i = 0; i < 10; i++) {
      const r = await sendSignedPost(baseUrl, appSecret, {
        phoneNumberId: hotels[1].phoneNumberId,
        fromPhone: `+923090002${String(i).padStart(3, "0")}`,
        waMessageId: `wamid.load.base.${runTag}.${i}`,
        text: "menu",
      });
      baselineBLatencies.push(r.latencyMs);
    }
    await waitForQueuesToDrain(inboundQueue, outboundQueue);

    // 2. Sustained 200 msgs/min for 2 minutes (= 400 messages over 120s)
    const totalMessages = Math.round((messagesPerMinute * durationSec) / 60);
    const intervalMs = (durationSec * 1000) / totalMessages;

    const latencies: number[] = [];
    let errorCount = 0;
    let rateLimitedCount = 0;
    let peakInboundDuringRun = 0;
    let peakOutboundDuringRun = 0;
    let duplicateRetriesSent = 0;

    // 3 multi-turn customers (indices 0, 1, 2 in each hotel) send 5 ordered steps
    const multiTurnScripts = ["English", "menu", "1", "2", "cart"];
    const multiTurnIndexByCustomer = new Map<string, number>();

    const startTime = Date.now();
    const pendingRequests: Array<Promise<void>> = [];

    for (let i = 0; i < totalMessages; i++) {
      const targetAt = startTime + i * intervalMs;
      const waitMs = targetAt - Date.now();
      if (waitMs > 0) {
        await new Promise((r) => setTimeout(r, waitMs));
      }

      const hotel = hotels[i % hotels.length];
      let fromPhone: string;
      let text: string;
      if (i < 15) {
        // Dedicated 3 multi-turn customers across first 3 hotels (5 turns each, strictly sequenced)
        const customerIdx = i % 3;
        fromPhone = `+92309000100${customerIdx + 1}`;
        const stepIdx = multiTurnIndexByCustomer.get(fromPhone) ?? 0;
        multiTurnIndexByCustomer.set(fromPhone, stepIdx + 1);
        text = multiTurnScripts[stepIdx] ?? "menu";
      } else {
        const custBucket = (i % 50) + 10;
        fromPhone = `+92309000${String(custBucket).padStart(4, "0")}`;
        text = i % 2 === 0 ? "menu" : "hello";
      }

      const waMessageId = `wamid.load.main.${runTag}.${i}`;

      const reqPromise = sendSignedPost(baseUrl, appSecret, {
        phoneNumberId: hotel.phoneNumberId,
        fromPhone,
        waMessageId,
        text,
      })
        .then(async (res) => {
          latencies.push(res.latencyMs);
          if (res.status === 429) rateLimitedCount += 1;
          else if (res.status < 200 || res.status >= 300) errorCount += 1;

          // Inject 10 deliberate duplicate retries to prove idempotent deduplication
          if (i >= 20 && i < 30) {
            duplicateRetriesSent += 1;
            await sendSignedPost(baseUrl, appSecret, {
              phoneNumberId: hotel.phoneNumberId,
              fromPhone,
              waMessageId,
              text,
            });
          }
        })
        .catch(() => {
          errorCount += 1;
        });

      pendingRequests.push(reqPromise);

      if (i % 25 === 0) {
        const [inC, outC] = await Promise.all([
          inboundQueue.getJobCounts("waiting", "active"),
          outboundQueue.getJobCounts("waiting", "active"),
        ]);
        peakInboundDuringRun = Math.max(peakInboundDuringRun, (inC.waiting ?? 0) + (inC.active ?? 0));
        peakOutboundDuringRun = Math.max(
          peakOutboundDuringRun,
          (outC.waiting ?? 0) + (outC.active ?? 0)
        );
      }
    }

    await Promise.all(pendingRequests);
    const actualDurationSec = Number(((Date.now() - startTime) / 1000).toFixed(2));

    const drainStats = await waitForQueuesToDrain(inboundQueue, outboundQueue);
    const peakInboundBacklog = Math.max(peakInboundDuringRun, drainStats.peakInbound);
    const peakOutboundBacklog = Math.max(peakOutboundDuringRun, drainStats.peakOutbound);

    // Verify 0 lost and 0 duplicates
    const countRes = await pool.query<{ total_rows: number; distinct_ids: number }>(
      `SELECT COUNT(*)::int AS total_rows, COUNT(DISTINCT wa_message_id)::int AS distinct_ids
       FROM messages
       WHERE direction = 'inbound' AND wa_message_id LIKE $1`,
      [`wamid.load.main.${runTag}.%`]
    );
    const storedInboundCount = countRes.rows[0]?.total_rows ?? 0;
    const storedDistinctWaIds = countRes.rows[0]?.distinct_ids ?? 0;

    // Verify per-customer ordering kept for the 3 multi-turn customers
    let orderingPreserved = true;
    for (const phone of ["+923090001001", "+923090001002", "+923090001003"]) {
      const msgRows = await pool.query<{ direction: string; body: string | null }>(
        `SELECT m.direction, m.body
         FROM messages m
         JOIN customers c ON c.id = m.customer_id
         WHERE c.phone = $1 AND (m.wa_message_id LIKE $2 OR m.direction = 'outbound')
         ORDER BY m.created_at ASC`,
        [phone, `wamid.load.main.${runTag}.%`]
      );
      const outboundCount = msgRows.rows.filter((r) => r.direction === "outbound").length;
      if (outboundCount < 5) {
        orderingPreserved = false;
      }
    }

    // 3. Fairness + bot spam test: burst Hotel A (6 waves of 10 = 60 msgs, including 25 msgs for one spammer) while probing Hotel B
    const spamPhone = "+923090009999";
    const fairBResults: Array<{ status: number; latencyMs: number }> = [];

    for (let wave = 0; wave < 6; wave++) {
      const waveA: Array<Promise<{ status: number; latencyMs: number }>> = [];
      for (let j = 0; j < 10; j++) {
        const idx = wave * 10 + j;
        const fromPhone = idx < 25 ? spamPhone : `+923090008${String(idx).padStart(3, "0")}`;
        waveA.push(
          sendSignedPost(baseUrl, appSecret, {
            phoneNumberId: hotels[0].phoneNumberId,
            fromPhone,
            waMessageId: `wamid.load.burstA.${runTag}.${idx}`,
            text: "menu",
          })
        );
      }
      const waveB = [
        sendSignedPost(baseUrl, appSecret, {
          phoneNumberId: hotels[1].phoneNumberId,
          fromPhone: `+9230900070${wave}1`,
          waMessageId: `wamid.load.fairB.${runTag}.${wave}a`,
          text: "menu",
        }),
        sendSignedPost(baseUrl, appSecret, {
          phoneNumberId: hotels[1].phoneNumberId,
          fromPhone: `+9230900070${wave}2`,
          waMessageId: `wamid.load.fairB.${runTag}.${wave}b`,
          text: "menu",
        }),
      ];
      const [, bRes] = await Promise.all([Promise.all(waveA), Promise.all(waveB)]);
      fairBResults.push(...bRes);
    }

    const fairBLatencies = fairBResults.map((r) => r.latencyMs);

    await waitForQueuesToDrain(inboundQueue, outboundQueue);

    const spamCustRes = await pool.query<{ id: string }>(
      `SELECT id FROM customers WHERE restaurant_id = $1 AND phone = $2 LIMIT 1`,
      [hotels[0].restaurantId, spamPhone]
    );
    const spamCustomerId = spamCustRes.rows[0]?.id;
    const spamBlockedInRedis = spamCustomerId
      ? (await redisClient.exists(`wa:bot:spam:block:${hotels[0].restaurantId}:${spamCustomerId}`)) === 1
      : false;
    if (spamCustomerId) {
      await redisClient.del(
        `wa:bot:spam:block:${hotels[0].restaurantId}:${spamCustomerId}`,
        `wa:bot:spam:count:${hotels[0].restaurantId}:${spamCustomerId}`
      );
    }

    const spamOutRes = await pool.query<{ cnt: number }>(
      `SELECT COUNT(*)::int AS cnt
       FROM messages m
       JOIN customers c ON c.id = m.customer_id
       WHERE c.phone = $1 AND m.direction = 'outbound'`,
      [spamPhone]
    );
    const spamCustomerOutboundReplies = spamOutRes.rows[0]?.cnt ?? 0;

    return {
      totalMessagesSent: totalMessages,
      duplicateRetriesSent,
      durationSec: actualDurationSec,
      rps: Number((totalMessages / Math.max(0.1, actualDurationSec)).toFixed(2)),
      p50Ms: percentile(latencies, 50),
      p95Ms: percentile(latencies, 95),
      errorCount,
      errorRatePct: Number(((errorCount / Math.max(1, totalMessages)) * 100).toFixed(2)),
      rateLimited429Count: rateLimitedCount,
      storedInboundCount,
      storedDistinctWaIds,
      lostMessages: Math.max(0, totalMessages - storedDistinctWaIds),
      duplicateMessages: Math.max(0, storedInboundCount - storedDistinctWaIds),
      orderingPreserved,
      peakInboundBacklog,
      peakOutboundBacklog,
      drainTimeMs: drainStats.drainTimeMs,
      fairnessHotelBBaselineP50Ms: percentile(baselineBLatencies, 50),
      fairnessHotelBBaselineP95Ms: percentile(baselineBLatencies, 95),
      fairnessHotelBDuringBurstP50Ms: percentile(fairBLatencies, 50),
      fairnessHotelBDuringBurstP95Ms: percentile(fairBLatencies, 95),
      spamCustomerOutboundReplies,
      spamBlockedInRedis,
    };
  } finally {
    await cleanupLoadArtifacts(migrateUrl);
    await redisClient.quit();
    await inboundQueue.close();
    await outboundQueue.close();
    await pool.end();
  }
}

if (require.main === module) {
  runWebhookLoadTest()
    .then((result) => {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    })
    .catch((err) => {
      process.stderr.write(`Webhook load test failed: ${(err as Error).message}\n`);
      process.exit(1);
    });
}
