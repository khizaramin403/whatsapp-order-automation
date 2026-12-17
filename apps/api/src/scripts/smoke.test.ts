import crypto from "node:crypto";
import http from "node:http";
import https from "node:https";
import { describe, it, expect, vi } from "vitest";
import { MetaWhatsappClient } from "../whatsapp/metaClient";
import {
  hasStackTraceLeak,
  isAllowedSmokeHotel,
  isFakeSmokePhone,
  parseSmokeArgs,
  runSmokeChecks,
} from "./smoke";

function derLen(len: number): Buffer {
  if (len < 0x80) return Buffer.from([len]);
  const bytes: number[] = [];
  let n = len;
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function derTlv(tag: number, content: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), derLen(content.length), content]);
}

function derSeq(...items: Buffer[]): Buffer {
  return derTlv(0x30, Buffer.concat(items));
}

function derSet(...items: Buffer[]): Buffer {
  return derTlv(0x31, Buffer.concat(items));
}

function derInt(value: number | Buffer): Buffer {
  const buf = typeof value === "number" ? Buffer.from([value]) : value;
  const padded = (buf[0] & 0x80) !== 0 ? Buffer.concat([Buffer.from([0]), buf]) : buf;
  return derTlv(0x02, padded);
}

function derBitString(buf: Buffer): Buffer {
  return derTlv(0x03, Buffer.concat([Buffer.from([0x00]), buf]));
}

function derOid(bytes: number[]): Buffer {
  return derTlv(0x06, Buffer.from(bytes));
}

function derUtcTime(date: Date): Buffer {
  const pad = (n: number) => String(n).padStart(2, "0");
  const s =
    String(date.getUTCFullYear()).slice(-2) +
    pad(date.getUTCMonth() + 1) +
    pad(date.getUTCDate()) +
    pad(date.getUTCHours()) +
    pad(date.getUTCMinutes()) +
    pad(date.getUTCSeconds()) +
    "Z";
  return derTlv(0x17, Buffer.from(s, "ascii"));
}

/**
 * Generates an ephemeral self-signed X.509 certificate in pure Node.js (no external openssl binary needed).
 */
function createSelfSignedLocalhostCert(): { key: string; cert: string } {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "der" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });

  // sha256WithRSAEncryption OID: 1.2.840.113549.1.1.11
  const sigAlg = derSeq(derOid([0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x0b]), Buffer.from([0x05, 0x00]));
  // CN=localhost (OID 2.5.4.3)
  const cnName = derSeq(
    derSet(derSeq(derOid([0x55, 0x04, 0x03]), derTlv(0x0c, Buffer.from("localhost", "utf8"))))
  );

  const now = new Date();
  const tomorrow = new Date(now.getTime() + 24 * 60 * 60 * 1000);
  const validity = derSeq(derUtcTime(now), derUtcTime(tomorrow));
  const serial = derInt(crypto.randomBytes(8));
  const version = derTlv(0xa0, derInt(2)); // v3

  const tbs = derSeq(version, serial, sigAlg, cnName, validity, cnName, publicKey);
  const sig = crypto.sign("sha256", tbs, privateKey);
  const certDer = derSeq(tbs, sigAlg, derBitString(sig));
  const certPem =
    "-----BEGIN CERTIFICATE-----\n" +
    certDer.toString("base64").replace(/(.{64})/g, "$1\n") +
    "\n-----END CERTIFICATE-----\n";

  return { key: privateKey, cert: certPem };
}

describe("Step 7.5: Post-deploy smoke script & SMOKE_TEST guard", () => {
  it("parses --url, --local, and --http-port arguments cleanly", () => {
    expect(parseSmokeArgs(["--url", "https://app.example.com"])).toEqual({
      url: "https://app.example.com",
      httpPort: undefined,
      local: false,
      help: false,
    });
    expect(parseSmokeArgs(["--local", "--http-port=8080"])).toEqual({
      url: undefined,
      httpPort: 8080,
      local: true,
      help: false,
    });
  });

  it("enforces demo/test hotel allow-list and refuses real hotels", () => {
    expect(
      isAllowedSmokeHotel({
        email: "owner@demo-restaurant.local",
        restaurantId: "rest-demo",
        restaurantName: "Demo Restaurant",
      })
    ).toBe(true);

    expect(
      isAllowedSmokeHotel({
        email: "owner@smoke-test.local",
        restaurantId: "rest-smoke",
        restaurantName: "Smoke Hotel",
      })
    ).toBe(true);

    expect(
      isAllowedSmokeHotel({
        email: "owner@royal-palace-lahore.com",
        restaurantId: "rest-real-123",
        restaurantName: "Royal Palace Hotel",
      })
    ).toBe(false);
  });

  it("validates reserved +000555xxxx fake phones and detects stack traces", () => {
    expect(isFakeSmokePhone("+0005550199")).toBe(true);
    expect(isFakeSmokePhone("+923001234567")).toBe(false);

    expect(hasStackTraceLeak('{"error":{"code":"NOT_FOUND","message":"Not found"}}')).toBe(false);
    expect(hasStackTraceLeak('{"error":{"stack":"Error: boom\\n    at /app/src/index.ts:10:2"}}')).toBe(
      true
    );
    expect(hasStackTraceLeak("TypeError at foo (node_modules/pkg/index.js:12:4)")).toBe(true);
  });

  it("skips outgoing Meta API HTTP requests when SMOKE_TEST=true or using +000555 fake phone", async () => {
    const fetchSpy = vi.fn();
    const smokeClient = new MetaWhatsappClient({
      fetchFn: fetchSpy as unknown as typeof fetch,
      smokeTest: true,
    });

    const sendRes = await smokeClient.sendText({
      phoneNumberId: "109876543210987",
      accessToken: "token-123",
      to: "+923001234567",
      lastInboundAt: new Date(),
      restaurantId: "rest-1",
      customerId: "cust-1",
      body: "Hello from smoke",
    });
    expect(sendRes.status).toBe("sent");
    if (sendRes.status === "sent") {
      expect(sendRes.waMessageId).toMatch(/^wamid\.smoke\./);
    }
    expect(fetchSpy).not.toHaveBeenCalled();

    const readRes = await smokeClient.markAsRead({
      phoneNumberId: "109876543210987",
      accessToken: "token-123",
      waMessageId: "wamid.in.1",
    });
    expect(readRes).toEqual({ success: true });
    expect(fetchSpy).not.toHaveBeenCalled();

    // Even when smokeTest is false, reserved +000555xxxx fake phone never hits Meta API
    const prodClient = new MetaWhatsappClient({
      fetchFn: fetchSpy as unknown as typeof fetch,
      smokeTest: false,
    });
    const fakePhoneRes = await prodClient.sendText({
      phoneNumberId: "109876543210987",
      accessToken: "token-123",
      to: "+0005550199",
      lastInboundAt: new Date(),
      restaurantId: "rest-1",
      customerId: "cust-1",
      body: "Bot reply to fake smoke sender",
    });
    expect(fakePhoneRes.status).toBe("sent");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("runs all 15 ordered smoke checks against a local HTTPS+HTTP test server and exits clean", async () => {
    const { key, cert } = createSelfSignedLocalhostCert();
    const appSecret = "smoke_app_secret_123";
    const verifyToken = "smoke_verify_token_123";
    const phoneNumberId = "109876543210987";
    const demoRestId = "00000000-0000-4000-8000-000000000001";
    const wrongLoginCounts = new Map<string, number>();

    const httpsServer = https.createServer({ key, cert }, (req, res) => {
      const parsed = new URL(req.url || "/", "https://localhost");
      res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("X-Frame-Options", "SAMEORIGIN");
      res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");

      if (parsed.pathname === "/health") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ status: "ok" }));
        return;
      }
      if (parsed.pathname === "/ready") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            status: "ready",
            checks: { postgres: "ok", redis: "ok" },
          })
        );
        return;
      }
      if (parsed.pathname === "/login") {
        res.writeHead(200, { "Content-Type": "text/html" });
        res.end('<html><body>Sign in <a href="/privacy">Privacy</a></body></html>');
        return;
      }
      if (parsed.pathname === "/privacy" || parsed.pathname === "/terms") {
        res.writeHead(200, { "Content-Type": "text/html" });
        res.end("<html><body>Legal page</body></html>");
        return;
      }

      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const rawBody = Buffer.concat(chunks).toString("utf8");

        if (parsed.pathname === "/api/v1/auth/login" && req.method === "POST") {
          const body = JSON.parse(rawBody) as { email?: string; password?: string };
          if (body.email === "owner@demo-restaurant.local" && body.password === "DemoPass!123") {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                data: {
                  accessToken: "smoke-jwt-token",
                  user: {
                    id: "user-1",
                    email: "owner@demo-restaurant.local",
                    role: "owner",
                    restaurant_id: demoRestId,
                    restaurant: { id: demoRestId, name: "Demo Restaurant" },
                  },
                },
              })
            );
            return;
          }
          const count = (wrongLoginCounts.get(body.email || "") ?? 0) + 1;
          wrongLoginCounts.set(body.email || "", count);
          if (count > 5) {
            res.writeHead(429, {
              "Content-Type": "application/json",
              "Retry-After": "60",
            });
            res.end(JSON.stringify({ error: { code: "RATE_LIMITED", message: "Too many attempts" } }));
            return;
          }
          res.writeHead(401, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: { code: "UNAUTHENTICATED", message: "Invalid credentials" } }));
          return;
        }

        if (parsed.pathname === "/api/v1/orders" && req.method === "GET") {
          if (req.headers.authorization !== "Bearer smoke-jwt-token") {
            res.writeHead(401, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: { code: "UNAUTHENTICATED", message: "Auth required" } }));
            return;
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              data: [{ id: "ord-1", restaurant_id: demoRestId, number: "2001" }],
            })
          );
          return;
        }

        if (parsed.pathname.startsWith("/api/v1/orders/") && req.method === "GET") {
          res.writeHead(404, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: { code: "NOT_FOUND", message: "Order not found" } }));
          return;
        }

        if (parsed.pathname === "/api/v1/events" && req.method === "GET") {
          res.writeHead(200, {
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-cache",
          });
          res.write(": connected\n\n");
          setTimeout(() => {
            if (!res.destroyed) {
              res.write(": heartbeat\n\n");
            }
          }, 40);
          return;
        }

        if (parsed.pathname === "/api/v1/webhooks/whatsapp" && req.method === "GET") {
          const token = parsed.searchParams.get("hub.verify_token");
          const challenge = parsed.searchParams.get("hub.challenge") ?? "";
          if (token === verifyToken) {
            res.writeHead(200, { "Content-Type": "text/plain" });
            res.end(challenge);
          } else {
            res.writeHead(403, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: { code: "FORBIDDEN", message: "Invalid verify token" } }));
          }
          return;
        }

        if (parsed.pathname === "/api/v1/webhooks/whatsapp" && req.method === "POST") {
          const expected =
            "sha256=" +
            crypto.createHmac("sha256", appSecret).update(rawBody, "utf8").digest("hex");
          if (req.headers["x-hub-signature-256"] !== expected) {
            res.writeHead(401, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: { code: "UNAUTHENTICATED", message: "Bad signature" } }));
            return;
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ status: "ok" }));
          return;
        }

        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { code: "NOT_FOUND", message: "Route not found" } }));
      });
    });

    const httpServer = http.createServer((req, res) => {
      const httpsAddr = httpsServer.address();
      const httpsPort = typeof httpsAddr === "object" && httpsAddr ? httpsAddr.port : 443;
      res.writeHead(308, { Location: `https://localhost:${httpsPort}${req.url || "/"}` });
      res.end();
    });

    await new Promise<void>((resolve) => httpsServer.listen(0, "127.0.0.1", resolve));
    await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", resolve));

    try {
      const httpsAddr = httpsServer.address();
      const httpAddr = httpServer.address();
      const httpsPort = typeof httpsAddr === "object" && httpsAddr ? httpsAddr.port : 0;
      const httpPort = typeof httpAddr === "object" && httpAddr ? httpAddr.port : 0;

      const results = await runSmokeChecks({
        url: `https://localhost:${httpsPort}`,
        httpPort,
        local: true,
        ownerEmail: "owner@demo-restaurant.local",
        ownerPassword: "DemoPass!123",
        waAppSecret: appSecret,
        waVerifyToken: verifyToken,
        waPhoneNumberId: phoneNumberId,
        fakePhone: "+0005550199",
        foreignOrderId: "00000000-0000-4000-8000-ffffffffffff",
        allowedHotels: ["demo-restaurant"],
        sseTimeoutMs: 2000,
      });

      expect(results).toHaveLength(15);
      expect(results.every((r) => r.status === "PASS")).toBe(true);
    } finally {
      await new Promise<void>((resolve) => httpsServer.close(() => resolve()));
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    }
  });
});
