import autocannon from "autocannon";
import {
  assertSafeLoadDatabaseUrl,
  percentile,
  prepareLoadFixtures,
} from "./helpers";

export interface DashboardLoadResult {
  concurrentUsers: number;
  durationSec: number;
  totalRequests: number;
  rps: number;
  p50Ms: number;
  p95Ms: number;
  status2xxCount: number;
  status429Count: number;
  otherNon2xxCount: number;
  transportErrorCount: number;
  errorRatePct: number;
  burstRateLimitTotal: number;
  burstRateLimit429Count: number;
  burstRetryAfterSeconds: string | null;
  fairnessHotelBBaselineP50Ms: number;
  fairnessHotelBBaselineP95Ms: number;
  fairnessHotelBDuringBurstP50Ms: number;
  fairnessHotelBDuringBurstP95Ms: number;
}

async function timedAuthedGet(
  baseUrl: string,
  path: string,
  token: string
): Promise<{ status: number; latencyMs: number; retryAfter: string | null }> {
  const t0 = performance.now();
  const res = await fetch(`${baseUrl}${path}`, {
    method: "GET",
    headers: { Authorization: `Bearer ${token}` },
  });
  await res.arrayBuffer();
  return {
    status: res.status,
    latencyMs: performance.now() - t0,
    retryAfter: res.headers.get("retry-after"),
  };
}

export async function runDashboardLoadTest(options?: {
  baseUrl?: string;
  durationSec?: number;
  connections?: number;
  overallRate?: number;
  migrateUrl?: string;
}): Promise<DashboardLoadResult> {
  const baseUrl = options?.baseUrl || "http://127.0.0.1:4010";
  const durationSec = options?.durationSec ?? 120;
  const connections = options?.connections ?? 100;
  const overallRate = options?.overallRate ?? 150;
  const migrateUrl = options?.migrateUrl ?? process.env.DATABASE_URL;
  assertSafeLoadDatabaseUrl(migrateUrl);

  const { users } = await prepareLoadFixtures(migrateUrl);
  if (users.length < 100) {
    throw new Error(`Expected 100 load test owners, got ${users.length}`);
  }

  // Verify real POST /api/v1/auth/login succeeds for a load user
  const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: users[0].email, password: "LoadTest123!" }),
  });
  if (loginRes.status !== 200) {
    throw new Error(`Sample login failed with status ${loginRes.status}`);
  }

  // 1. Warm up + Baseline Hotel B reads before heavy load
  const hotelBUser = users.find((u) => u.email === "owner2@load.local") ?? users[1];
  await timedAuthedGet(baseUrl, "/api/v1/orders?page=1&pageSize=20", hotelBUser.token);
  await timedAuthedGet(baseUrl, "/api/v1/analytics/summary?range=30d", hotelBUser.token);

  const baselineBLatencies: number[] = [];
  for (let i = 0; i < 15; i++) {
    const endpoint =
      i % 3 === 0
        ? "/api/v1/orders?page=1&pageSize=20"
        : i % 3 === 1
        ? "/api/v1/menu/items?page=1&pageSize=20"
        : "/api/v1/analytics/summary?range=30d";
    const r = await timedAuthedGet(baseUrl, endpoint, hotelBUser.token);
    baselineBLatencies.push(r.latencyMs);
  }

  // 2. 100 concurrent logged-in dashboard users for 2 minutes spread across 50 hotels
  // (Reserve coowner50@load.local for the dedicated 429 burst check below)
  const benchUsers = users.filter((u) => u.email !== "coowner50@load.local");
  const responseTimes: number[] = [];
  let status2xxCount = 0;
  let status429Count = 0;
  let otherNon2xxCount = 0;
  let transportErrorCount = 0;
  let clientCounter = 0;

  const acResult = await new Promise<autocannon.Result>((resolve, reject) => {
    const instance = autocannon(
      {
        url: baseUrl,
        connections,
        duration: durationSec,
        overallRate,
        setupClient: (client) => {
          const user = benchUsers[clientCounter % benchUsers.length];
          clientCounter += 1;
          const headers = { authorization: `Bearer ${user.token}` };
          client.setRequests([
            { method: "GET", path: "/api/v1/orders?page=1&pageSize=20", headers },
            { method: "GET", path: "/api/v1/menu/items?page=1&pageSize=20", headers },
            { method: "GET", path: "/api/v1/menu/categories", headers },
            { method: "GET", path: "/api/v1/analytics/summary?range=30d", headers },
          ]);
        },
      },
      (err, result) => {
        if (err) reject(err);
        else resolve(result);
      }
    );

    instance.on("response", (_client, statusCode, _resBytes, responseTime) => {
      responseTimes.push(responseTime);
      if (statusCode >= 200 && statusCode < 300) status2xxCount += 1;
      else if (statusCode === 429) status429Count += 1;
      else otherNon2xxCount += 1;
    });

    instance.on("reqError", () => {
      transportErrorCount += 1;
    });
  });

  // 3. Fairness + 429 verification: burst 125 requests for reserved Hotel 50 user while reading Hotel B
  const hotelABurstUser = users.find((u) => u.email === "coowner50@load.local") ?? users[users.length - 1];
  const burstResults: Array<{ status: number; retryAfter: string | null }> = [];
  const fairBResults: Array<{ status: number; latencyMs: number }> = [];

  for (let wave = 0; wave < 5; wave++) {
    const waveBurst: Array<Promise<{ status: number; retryAfter: string | null }>> = [];
    for (let j = 0; j < 25; j++) {
      waveBurst.push(
        timedAuthedGet(baseUrl, "/api/v1/menu/categories", hotelABurstUser.token)
      );
    }
    const waveFairB = [
      timedAuthedGet(baseUrl, "/api/v1/orders?page=1&pageSize=20", hotelBUser.token),
      timedAuthedGet(baseUrl, "/api/v1/menu/categories", hotelBUser.token),
    ];
    const [bRes, fRes] = await Promise.all([Promise.all(waveBurst), Promise.all(waveFairB)]);
    burstResults.push(...bRes);
    fairBResults.push(...fRes);
  }

  const burst429 = burstResults.filter((r) => r.status === 429);
  const burstRetryAfterSeconds = burst429[0]?.retryAfter ?? null;
  const fairBLatencies = fairBResults.map((r) => r.latencyMs);

  const totalRequests = status2xxCount + status429Count + otherNon2xxCount + transportErrorCount;
  const unexpectedErrors = otherNon2xxCount + transportErrorCount;

  return {
    concurrentUsers: connections,
    durationSec: acResult.duration,
    totalRequests,
    rps: Number(acResult.requests.average.toFixed(2)),
    p50Ms: percentile(responseTimes, 50),
    p95Ms: percentile(responseTimes, 95),
    status2xxCount,
    status429Count,
    otherNon2xxCount,
    transportErrorCount,
    errorRatePct: Number(((unexpectedErrors / Math.max(1, totalRequests)) * 100).toFixed(3)),
    burstRateLimitTotal: burstResults.length,
    burstRateLimit429Count: burst429.length,
    burstRetryAfterSeconds,
    fairnessHotelBBaselineP50Ms: percentile(baselineBLatencies, 50),
    fairnessHotelBBaselineP95Ms: percentile(baselineBLatencies, 95),
    fairnessHotelBDuringBurstP50Ms: percentile(fairBLatencies, 50),
    fairnessHotelBDuringBurstP95Ms: percentile(fairBLatencies, 95),
  };
}

if (require.main === module) {
  runDashboardLoadTest()
    .then((result) => {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    })
    .catch((err) => {
      process.stderr.write(`Dashboard load test failed: ${(err as Error).message}\n`);
      process.exit(1);
    });
}
