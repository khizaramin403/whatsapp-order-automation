import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import http from "node:http";
import https from "node:https";

export interface SmokeOptions {
  url: string;
  httpPort?: number;
  local: boolean;
  ownerEmail: string;
  ownerPassword: string;
  waAppSecret: string;
  waVerifyToken: string;
  waPhoneNumberId: string;
  fakePhone: string;
  foreignOrderId: string;
  allowedHotels: string[];
  allowedRestaurantId?: string;
  composeFile?: string;
  composeEnvFile?: string;
  sseTimeoutMs?: number;
}

export interface SmokeCheckResult {
  name: string;
  status: "PASS" | "FAIL";
  reason: string;
  durationMs: number;
}

interface HttpResponseData {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}

const DEFAULT_FAKE_PHONE = "+0005550199";
const DEFAULT_FOREIGN_ORDER_ID = "00000000-0000-4000-8000-ffffffffffff";
const DEFAULT_ALLOWED_HOTEL_SLUGS = [
  "demo-restaurant",
  "smoke-test",
  "grand-continental-hotel-suites",
];

export function isFakeSmokePhone(phone: string): boolean {
  return /^\+000555\d{4}$/.test(phone.trim());
}

export function isAllowedSmokeHotel(params: {
  email: string;
  restaurantId: string | null | undefined;
  restaurantName: string | null | undefined;
  allowedHotels?: string[];
  allowedRestaurantId?: string;
}): boolean {
  if (params.allowedRestaurantId && params.restaurantId === params.allowedRestaurantId) {
    return true;
  }

  const emailLower = params.email.trim().toLowerCase();
  if (
    emailLower.endsWith("@demo-restaurant.local") ||
    emailLower.endsWith("@demo.local") ||
    emailLower.endsWith("@smoke.local") ||
    emailLower.endsWith("@smoke-test.local")
  ) {
    return true;
  }

  const slugifiedName = (params.restaurantName ?? "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

  const allowList = (params.allowedHotels ?? DEFAULT_ALLOWED_HOTEL_SLUGS).map((h) =>
    h.trim().toLowerCase()
  );

  if (slugifiedName && allowList.includes(slugifiedName)) {
    return true;
  }

  const nameLower = (params.restaurantName ?? "").toLowerCase();
  return nameLower.includes("demo") || nameLower.includes("smoke");
}

export function hasStackTraceLeak(body: string): boolean {
  if (!body) return false;
  const patterns = [
    /"stack"\s*:/i,
    /\bat\s+[A-Za-z0-9_$.<>]+\s+\([^)]+\)/,
    /\bat\s+\/[^\s]+:\d+:\d+/,
    /node_modules[\\/]/i,
    /\.[jt]s:\d+:\d+/,
  ];
  return patterns.some((re) => re.test(body));
}

export function parseSmokeArgs(argv: string[]): {
  url?: string;
  httpPort?: number;
  local: boolean;
  help: boolean;
} {
  let url: string | undefined;
  let httpPort: number | undefined;
  let local = false;
  let help = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      help = true;
    } else if (arg === "--local") {
      local = true;
    } else if (arg === "--url" && argv[i + 1]) {
      url = argv[i + 1];
      i++;
    } else if (arg.startsWith("--url=")) {
      url = arg.slice("--url=".length);
    } else if (arg === "--http-port" && argv[i + 1]) {
      httpPort = Number.parseInt(argv[i + 1], 10);
      i++;
    } else if (arg.startsWith("--http-port=")) {
      httpPort = Number.parseInt(arg.slice("--http-port=".length), 10);
    }
  }

  return { url, httpPort, local, help };
}

function requestRaw(
  rawUrl: string,
  options: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    allowInsecureLocalhost?: boolean;
    timeoutMs?: number;
  } = {}
): Promise<HttpResponseData> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(rawUrl);
    const isHttps = parsed.protocol === "https:";
    const isLocalHost = parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
    const lib = isHttps ? https : http;

    const req = lib.request(
      parsed,
      {
        method: options.method ?? "GET",
        headers: options.headers,
        timeout: options.timeoutMs ?? 15_000,
        ...(isHttps && options.allowInsecureLocalhost && isLocalHost
          ? { rejectUnauthorized: false }
          : {}),
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      }
    );

    req.on("timeout", () => {
      req.destroy(new Error(`Request timeout (${rawUrl})`));
    });
    req.on("error", reject);

    if (options.body !== undefined) {
      req.write(options.body);
    }
    req.end();
  });
}

function waitForSseHeartbeat(
  rawUrl: string,
  accessToken: string,
  options: { allowInsecureLocalhost?: boolean; timeoutMs?: number } = {}
): Promise<{ connected: boolean; heartbeat: boolean; status: number; contentType: string }> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(rawUrl);
    const isHttps = parsed.protocol === "https:";
    const isLocalHost = parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
    const lib = isHttps ? https : http;
    const timeoutMs = options.timeoutMs ?? 35_000;

    let buffer = "";
    let connected = false;
    let heartbeat = false;
    let settled = false;

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };

    const req = lib.request(
      parsed,
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: "text/event-stream",
        },
        ...(isHttps && options.allowInsecureLocalhost && isLocalHost
          ? { rejectUnauthorized: false }
          : {}),
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const contentType = String(res.headers["content-type"] ?? "");
        if (status !== 200) {
          res.resume();
          finish(() => resolve({ connected: false, heartbeat: false, status, contentType }));
          return;
        }

        res.on("data", (chunk: Buffer) => {
          buffer += chunk.toString("utf8");
          if (buffer.includes(": connected")) {
            connected = true;
          }
          if (buffer.includes(": heartbeat")) {
            heartbeat = true;
            req.destroy();
            finish(() => resolve({ connected, heartbeat, status, contentType }));
          }
        });

        res.on("end", () => {
          finish(() => resolve({ connected, heartbeat, status, contentType }));
        });
        res.on("error", (err) => {
          if (!heartbeat) finish(() => reject(err));
        });
      }
    );

    const timer = setTimeout(() => {
      req.destroy();
      finish(() =>
        reject(
          new Error(
            `Timed out waiting ${timeoutMs}ms for SSE : heartbeat (connected=${connected})`
          )
        )
      );
    }, timeoutMs);

    req.on("error", (err) => {
      if (!heartbeat) finish(() => reject(err));
    });
    req.end();
  });
}

function checkLocalOutboundAttemptInDb(params: {
  composeFile: string;
  composeEnvFile?: string;
  fakePhone: string;
  sinceIso: string;
}): boolean {
  const args = ["-f", params.composeFile];
  if (params.composeEnvFile) {
    args.push("--env-file", params.composeEnvFile);
  }
  const sql = `SELECT COUNT(*) FROM messages m JOIN customers c ON c.id = m.customer_id WHERE c.phone = '${params.fakePhone}' AND m.direction = 'outbound' AND m.created_at >= '${params.sinceIso}'::timestamptz;`;
  args.push(
    "exec",
    "-T",
    "postgres",
    "sh",
    "-lc",
    `psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tAc "${sql}"`
  );
  const out = execFileSync("docker", ["compose", ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
  return Number.parseInt(out, 10) > 0;
}

export async function runSmokeChecks(opts: SmokeOptions): Promise<SmokeCheckResult[]> {
  const results: SmokeCheckResult[] = [];
  const errorBodies: Array<{ label: string; body: string }> = [];

  const parsedTarget = new URL(opts.url);
  if (parsedTarget.protocol !== "https:") {
    throw new Error(`Smoke test target URL must use https:// (got '${opts.url}')`);
  }
  const httpsBase = `${parsedTarget.protocol}//${parsedTarget.host}`;
  const httpPortSuffix =
    opts.httpPort && opts.httpPort !== 80 ? `:${opts.httpPort}` : "";
  const httpBase = `http://${parsedTarget.hostname}${httpPortSuffix}`;
  const allowInsecureLocalhost =
    opts.local &&
    (parsedTarget.hostname === "localhost" || parsedTarget.hostname === "127.0.0.1");

  const runCheck = async (name: string, fn: () => Promise<string>): Promise<boolean> => {
    const start = Date.now();
    try {
      const reason = await fn();
      const durationMs = Date.now() - start;
      results.push({ name, status: "PASS", reason, durationMs });
      console.log(`PASS | ${name} | ${reason} (${durationMs}ms)`);
      return true;
    } catch (err) {
      const durationMs = Date.now() - start;
      const reason = err instanceof Error ? err.message : String(err);
      results.push({ name, status: "FAIL", reason, durationMs });
      console.log(`FAIL | ${name} | ${reason} (${durationMs}ms)`);
      return false;
    }
  };

  // 1. HTTPS + main security headers + HSTS
  await runCheck("1. HTTPS & security headers + HSTS", async () => {
    const res = await requestRaw(`${httpsBase}/login`, { allowInsecureLocalhost });
    if (res.status !== 200) {
      throw new Error(`Expected 200 on ${httpsBase}/login, got ${res.status}`);
    }
    const hsts = String(res.headers["strict-transport-security"] ?? "");
    const nosniff = String(res.headers["x-content-type-options"] ?? "").toLowerCase();
    const frame = String(res.headers["x-frame-options"] ?? "").toUpperCase();
    const refPolicy = String(res.headers["referrer-policy"] ?? "");

    if (!hsts.toLowerCase().includes("max-age=")) {
      throw new Error("Missing Strict-Transport-Security (HSTS) header");
    }
    if (nosniff !== "nosniff") {
      throw new Error(`Expected X-Content-Type-Options: nosniff, got '${nosniff}'`);
    }
    if (frame !== "SAMEORIGIN" && frame !== "DENY") {
      throw new Error(`Unexpected X-Frame-Options: '${frame}'`);
    }
    if (!refPolicy) {
      throw new Error("Missing Referrer-Policy header");
    }
    return `HTTPS 200 with HSTS (${hsts.split(";")[0]}), nosniff, ${frame}`;
  });

  // 2. /health and /ready OK
  await runCheck("2. /health and /ready endpoints", async () => {
    const health = await requestRaw(`${httpsBase}/health`, { allowInsecureLocalhost });
    if (health.status !== 200) {
      throw new Error(`/health returned HTTP ${health.status}`);
    }
    const healthJson = JSON.parse(health.body) as { status?: string };
    if (healthJson.status !== "ok") {
      throw new Error(`/health unexpected body: ${health.body}`);
    }

    const ready = await requestRaw(`${httpsBase}/ready`, { allowInsecureLocalhost });
    if (ready.status !== 200) {
      throw new Error(`/ready returned HTTP ${ready.status}: ${ready.body}`);
    }
    const readyJson = JSON.parse(ready.body) as {
      status?: string;
      checks?: { postgres?: string; redis?: string };
    };
    if (
      readyJson.status !== "ready" ||
      readyJson.checks?.postgres !== "ok" ||
      readyJson.checks?.redis !== "ok"
    ) {
      throw new Error(`/ready checks unhealthy: ${ready.body}`);
    }
    return "/health=ok, /ready=ready (postgres=ok, redis=ok)";
  });

  // 3. http -> https redirect
  await runCheck("3. HTTP redirects to HTTPS", async () => {
    const res = await requestRaw(`${httpBase}/health`, { allowInsecureLocalhost });
    const location = String(res.headers.location ?? "");
    if (![301, 302, 307, 308].includes(res.status) || !location.startsWith("https://")) {
      throw new Error(`Expected 30x redirect to https://, got HTTP ${res.status} location='${location}'`);
    }
    return `HTTP ${res.status} -> ${location}`;
  });

  // 4. Login page loads
  await runCheck("4. Login page loads", async () => {
    const res = await requestRaw(`${httpsBase}/login`, { allowInsecureLocalhost });
    if (res.status !== 200 || !res.body.includes("/privacy")) {
      throw new Error(`/login failed to render expected HTML (HTTP ${res.status})`);
    }
    return "GET /login returned HTTP 200";
  });

  // 5. Privacy and Terms pages load
  await runCheck("5. Privacy and Terms pages load", async () => {
    const privacy = await requestRaw(`${httpsBase}/privacy`, { allowInsecureLocalhost });
    const terms = await requestRaw(`${httpsBase}/terms`, { allowInsecureLocalhost });
    if (privacy.status !== 200) {
      throw new Error(`/privacy returned HTTP ${privacy.status}`);
    }
    if (terms.status !== 200) {
      throw new Error(`/terms returned HTTP ${terms.status}`);
    }
    return "GET /privacy and /terms returned HTTP 200";
  });

  // 6. Login as demo/test owner (credentials from env only) + safety guard
  let accessToken = "";
  let ownerRestaurantId = "";
  const loginPassed = await runCheck("6. Demo owner login & safety check", async () => {
    if (!opts.ownerEmail || !opts.ownerPassword) {
      throw new Error("SMOKE_OWNER_EMAIL and SMOKE_OWNER_PASSWORD must be set in environment");
    }
    const res = await requestRaw(`${httpsBase}/api/v1/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: opts.ownerEmail,
        password: opts.ownerPassword,
      }),
      allowInsecureLocalhost,
    });
    if (res.status !== 200) {
      errorBodies.push({ label: "owner-login", body: res.body });
      throw new Error(`Login failed with HTTP ${res.status}: ${res.body}`);
    }
    const json = JSON.parse(res.body) as {
      data?: {
        accessToken?: string;
        user?: {
          email?: string;
          role?: string;
          restaurant_id?: string | null;
          restaurant?: { id?: string; name?: string } | null;
        };
      };
    };
    const token = json.data?.accessToken ?? "";
    const user = json.data?.user;
    if (!token || !user?.restaurant_id) {
      throw new Error("Login response missing accessToken or restaurant_id");
    }

    const allowed = isAllowedSmokeHotel({
      email: user.email || opts.ownerEmail,
      restaurantId: user.restaurant_id,
      restaurantName: user.restaurant?.name,
      allowedHotels: opts.allowedHotels,
      allowedRestaurantId: opts.allowedRestaurantId,
    });
    if (!allowed) {
      throw new Error(
        `Refusing to run smoke test against non-demo/non-test hotel '${user.restaurant?.name ?? user.restaurant_id}'`
      );
    }

    accessToken = token;
    ownerRestaurantId = user.restaurant_id;
    return `Authenticated as ${user.email} (${user.restaurant?.name ?? ownerRestaurantId})`;
  });

  if (!loginPassed) {
    throw new Error("Aborting remaining authenticated smoke checks: demo owner login/safety check failed.");
  }

  // 7. Orders list returns data only for that hotel
  await runCheck("7. Orders list tenant isolation", async () => {
    const res = await requestRaw(`${httpsBase}/api/v1/orders?page=1&pageSize=20`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      allowInsecureLocalhost,
    });
    if (res.status !== 200) {
      errorBodies.push({ label: "orders-list", body: res.body });
      throw new Error(`GET /api/v1/orders returned HTTP ${res.status}`);
    }
    const json = JSON.parse(res.body) as {
      data?: Array<{ id?: string; restaurant_id?: string }>;
    };
    const items = json.data ?? [];
    const foreign = items.find((o) => o.restaurant_id && o.restaurant_id !== ownerRestaurantId);
    if (foreign) {
      throw new Error(`Cross-tenant leak detected: order ${foreign.id} belongs to ${foreign.restaurant_id}`);
    }
    return `GET /api/v1/orders returned ${items.length} order(s), all scoped to ${ownerRestaurantId}`;
  });

  // 8. Request without token is rejected
  await runCheck("8. Unauthenticated request rejected", async () => {
    const res = await requestRaw(`${httpsBase}/api/v1/orders`, { allowInsecureLocalhost });
    errorBodies.push({ label: "unauth-orders", body: res.body });
    if (res.status !== 401) {
      throw new Error(`Expected 401 without token, got HTTP ${res.status}`);
    }
    return "GET /api/v1/orders without token returned HTTP 401";
  });

  // 9. Wrong-hotel resource ID returns 404 or 403
  await runCheck("9. Wrong-hotel resource ID returns 404/403", async () => {
    const res = await requestRaw(`${httpsBase}/api/v1/orders/${opts.foreignOrderId}`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      allowInsecureLocalhost,
    });
    errorBodies.push({ label: "wrong-hotel-order", body: res.body });
    if (res.status !== 404 && res.status !== 403) {
      throw new Error(`Expected 404 or 403 for foreign order ID, got HTTP ${res.status}`);
    }
    return `GET /api/v1/orders/${opts.foreignOrderId} returned HTTP ${res.status}`;
  });

  // 10. SSE stream connects and receives heartbeat
  await runCheck("10. SSE stream connects & receives heartbeat", async () => {
    const sse = await waitForSseHeartbeat(`${httpsBase}/api/v1/events`, accessToken, {
      allowInsecureLocalhost,
      timeoutMs: opts.sseTimeoutMs ?? 35_000,
    });
    if (sse.status !== 200 || !sse.contentType.includes("text/event-stream")) {
      throw new Error(`Unexpected SSE response: HTTP ${sse.status}, content-type='${sse.contentType}'`);
    }
    if (!sse.heartbeat) {
      throw new Error("SSE stream closed before receiving ': heartbeat'");
    }
    return `SSE HTTP 200 (${sse.contentType}), connected=${sse.connected}, heartbeat=true`;
  });

  // 11. Webhook GET verification (valid token + rejected wrong token)
  await runCheck("11. Webhook GET verification (valid & invalid tokens)", async () => {
    if (!opts.waVerifyToken) {
      throw new Error("SMOKE_WA_VERIFY_TOKEN is required");
    }
    const challenge = `smoke_${Date.now()}`;
    const validUrl = `${httpsBase}/api/v1/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=${encodeURIComponent(
      opts.waVerifyToken
    )}&hub.challenge=${challenge}`;
    const validRes = await requestRaw(validUrl, { allowInsecureLocalhost });
    if (validRes.status !== 200 || validRes.body !== challenge) {
      throw new Error(
        `Valid verify_token failed: HTTP ${validRes.status}, body='${validRes.body}'`
      );
    }

    const wrongUrl = `${httpsBase}/api/v1/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=wrong_smoke_token&hub.challenge=${challenge}`;
    const wrongRes = await requestRaw(wrongUrl, { allowInsecureLocalhost });
    errorBodies.push({ label: "webhook-wrong-verify", body: wrongRes.body });
    if (wrongRes.status !== 403 && wrongRes.status !== 401) {
      throw new Error(`Wrong verify_token was not rejected (HTTP ${wrongRes.status})`);
    }
    return `Valid token returned challenge (200); wrong token rejected (${wrongRes.status})`;
  });

  // 12. Webhook POST rejects bad signature
  await runCheck("12. Webhook POST rejects bad signature", async () => {
    const rawBody = JSON.stringify({ object: "whatsapp_business_account", entry: [] });
    const res = await requestRaw(`${httpsBase}/api/v1/webhooks/whatsapp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Hub-Signature-256": "sha256=" + "0".repeat(64),
      },
      body: rawBody,
      allowInsecureLocalhost,
    });
    errorBodies.push({ label: "webhook-bad-sig", body: res.body });
    if (res.status !== 401 && res.status !== 403) {
      throw new Error(`Expected 401/403 on bad webhook signature, got HTTP ${res.status}`);
    }
    return `Bad X-Hub-Signature-256 rejected with HTTP ${res.status}`;
  });

  // 13. Signed FAKE webhook message accepted + bot reply attempt (SMOKE_TEST / fake phone)
  await runCheck("13. Signed fake webhook accepted & bot reply attempted", async () => {
    if (!opts.waAppSecret || !opts.waPhoneNumberId) {
      throw new Error("SMOKE_WA_APP_SECRET and SMOKE_WA_PHONE_NUMBER_ID are required");
    }
    if (!isFakeSmokePhone(opts.fakePhone)) {
      throw new Error(
        `Refusing non-fake phone '${opts.fakePhone}': SMOKE_FAKE_PHONE must be in +000555xxxx range`
      );
    }

    const sinceIso = new Date().toISOString();
    const waMessageId = `wamid.smoke.${Date.now()}.${crypto.randomUUID().slice(0, 8)}`;
    const digitsPhone = opts.fakePhone.replace(/^\+/, "");
    const payload = {
      object: "whatsapp_business_account",
      entry: [
        {
          id: "000000000000000",
          changes: [
            {
              field: "messages",
              value: {
                messaging_product: "whatsapp",
                metadata: {
                  display_phone_number: "0005550100",
                  phone_number_id: opts.waPhoneNumberId,
                },
                contacts: [
                  {
                    profile: { name: "Smoke Test Sender" },
                    wa_id: digitsPhone,
                  },
                ],
                messages: [
                  {
                    from: digitsPhone,
                    id: waMessageId,
                    timestamp: String(Math.floor(Date.now() / 1000)),
                    type: "text",
                    text: { body: "hi" },
                  },
                ],
              },
            },
          ],
        },
      ],
    };

    const rawBody = JSON.stringify(payload);
    const sig =
      "sha256=" +
      crypto.createHmac("sha256", opts.waAppSecret).update(rawBody, "utf8").digest("hex");

    const res = await requestRaw(`${httpsBase}/api/v1/webhooks/whatsapp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Hub-Signature-256": sig,
      },
      body: rawBody,
      allowInsecureLocalhost,
    });

    if (res.status !== 200) {
      errorBodies.push({ label: "webhook-fake-msg", body: res.body });
      throw new Error(`Signed fake webhook returned HTTP ${res.status}: ${res.body}`);
    }

    if (opts.local && opts.composeFile) {
      let outboundRecorded = false;
      for (let i = 0; i < 15; i++) {
        if (
          checkLocalOutboundAttemptInDb({
            composeFile: opts.composeFile,
            composeEnvFile: opts.composeEnvFile,
            fakePhone: opts.fakePhone,
            sinceIso,
          })
        ) {
          outboundRecorded = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 500));
      }
      if (!outboundRecorded) {
        throw new Error(
          `Webhook accepted (200), but no outbound bot reply was recorded for ${opts.fakePhone} within 7.5s`
        );
      }
      return `Signed fake webhook accepted (200) and outbound bot reply recorded for ${opts.fakePhone} (SMOKE_TEST)`;
    }

    return `Signed fake webhook accepted (200, phone_number_id=${opts.waPhoneNumberId}, sender=${opts.fakePhone})`;
  });

  // 14. Rate limiter returns 429 after repeated wrong logins (throwaway account only)
  await runCheck("14. Rate limiter triggers 429 on throwaway login", async () => {
    const throwawayEmail = `smoke-throwaway-${Date.now()}@smoke.invalid`;
    let got429 = false;
    let retryAfter = "";

    for (let attempt = 1; attempt <= 8; attempt++) {
      const res = await requestRaw(`${httpsBase}/api/v1/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: throwawayEmail,
          password: "wrong-smoke-password-123",
        }),
        allowInsecureLocalhost,
      });
      errorBodies.push({ label: `rate-limit-${attempt}`, body: res.body });
      if (res.status === 429) {
        got429 = true;
        retryAfter = String(res.headers["retry-after"] ?? "");
        break;
      }
    }

    if (!got429) {
      throw new Error("Expected HTTP 429 after repeated failed login attempts on throwaway account");
    }
    return `HTTP 429 RATE_LIMITED returned (Retry-After=${retryAfter || "present"})`;
  });

  // 15. No stack traces appear in error responses
  await runCheck("15. No stack traces in error responses", async () => {
    const notFoundRes = await requestRaw(`${httpsBase}/api/v1/smoke-nonexistent-route`, {
      allowInsecureLocalhost,
    });
    errorBodies.push({ label: "404-probe", body: notFoundRes.body });

    for (const entry of errorBodies) {
      if (hasStackTraceLeak(entry.body)) {
        throw new Error(`Potential stack trace leak in '${entry.label}' response`);
      }
    }
    return `Scanned ${errorBodies.length} error response(s): zero stack traces found`;
  });

  return results;
}

async function main(): Promise<void> {
  const args = parseSmokeArgs(process.argv.slice(2));
  if (args.help) {
    console.log(
      "Usage: pnpm smoke --url https://your-domain\n       pnpm smoke --local [--url https://localhost]"
    );
    process.exit(0);
  }

  const targetUrl =
    args.url || process.env.SMOKE_BASE_URL || (args.local ? "https://localhost" : "");

  if (!targetUrl) {
    console.error("ERROR: Provide --url https://your-domain or --local.");
    process.exit(1);
  }

  const opts: SmokeOptions = {
    url: targetUrl,
    httpPort:
      args.httpPort ??
      (process.env.SMOKE_HTTP_PORT ? Number.parseInt(process.env.SMOKE_HTTP_PORT, 10) : undefined),
    local: args.local,
    ownerEmail: process.env.SMOKE_OWNER_EMAIL?.trim() || "",
    ownerPassword: process.env.SMOKE_OWNER_PASSWORD?.trim() || "",
    waAppSecret: process.env.SMOKE_WA_APP_SECRET?.trim() || process.env.WA_APP_SECRET?.trim() || "",
    waVerifyToken:
      process.env.SMOKE_WA_VERIFY_TOKEN?.trim() || process.env.WA_VERIFY_TOKEN?.trim() || "",
    waPhoneNumberId:
      process.env.SMOKE_WA_PHONE_NUMBER_ID?.trim() ||
      process.env.WA_PHONE_NUMBER_ID?.trim() ||
      "",
    fakePhone: process.env.SMOKE_FAKE_PHONE?.trim() || DEFAULT_FAKE_PHONE,
    foreignOrderId: process.env.SMOKE_FOREIGN_ORDER_ID?.trim() || DEFAULT_FOREIGN_ORDER_ID,
    allowedHotels: (
      process.env.SMOKE_ALLOWED_HOTEL_SLUGS || DEFAULT_ALLOWED_HOTEL_SLUGS.join(",")
    )
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    allowedRestaurantId: process.env.SMOKE_ALLOWED_RESTAURANT_ID?.trim() || undefined,
    composeFile:
      process.env.SMOKE_COMPOSE_FILE?.trim() || (args.local ? "docker-compose.prod.yml" : undefined),
    composeEnvFile: process.env.SMOKE_COMPOSE_ENV_FILE?.trim() || undefined,
  };

  console.log(`Starting smoke test against ${opts.url} (local=${opts.local})...\n`);
  const results = await runSmokeChecks(opts);
  const passed = results.filter((r) => r.status === "PASS").length;
  const failed = results.filter((r) => r.status === "FAIL").length;

  console.log(`\nSmoke summary: ${passed} PASS, ${failed} FAIL (total ${results.length})`);
  if (failed > 0 || results.length === 0) {
    process.exitCode = 1;
  }
}

const isEntrypoint =
  process.argv[1] && process.argv[1].replace(/\\/g, "/").endsWith("scripts/smoke.ts");

if (isEntrypoint) {
  main().catch((err) => {
    console.error("Smoke test aborted:", err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
