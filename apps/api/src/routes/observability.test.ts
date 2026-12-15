import { PassThrough } from "stream";
import pino from "pino";
import request from "supertest";
import jwt from "jsonwebtoken";
import { describe, it, expect, vi } from "vitest";
import { Role } from "@prisma/client";
import app, { createApp } from "../app";
import { env } from "../config/env";
import { runWithLogContext } from "../config/requestContext";
import { captureExhaustedJobException, scrubSentryEvent } from "../config/sentry";
import {
  PINO_REDACT_PATHS,
  pinoFormatters,
  pinoHooks,
  pinoMixin,
} from "../utils/logger";
import { maskPhone } from "../utils/mask";
import { FIXTURE_HOTEL_A, tokensA } from "../test/multiTenantFixture";

function capturePinoJsonLogs(): {
  testLogger: pino.Logger;
  getLines: () => Array<Record<string, unknown>>;
} {
  const stream = new PassThrough();
  const chunks: Buffer[] = [];
  stream.on("data", (chunk: Buffer) => chunks.push(chunk));

  const testLogger = pino(
    {
      level: "debug",
      redact: {
        paths: PINO_REDACT_PATHS,
        censor: "[REDACTED]",
      },
      mixin: pinoMixin,
      formatters: pinoFormatters,
      hooks: pinoHooks,
    },
    stream
  );

  return {
    testLogger,
    getLines: () =>
      Buffer.concat(chunks)
        .toString("utf8")
        .trim()
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Record<string, unknown>),
  };
}

describe("Step 6.6: Structured Pino Logs, Sentry Scrubbing, Request IDs & Health Endpoints", () => {
  it("masks phone numbers and redacts secrets in Pino logs while keeping request/tenant/user context", () => {
    const { testLogger, getLines } = capturePinoJsonLogs();

    runWithLogContext(
      {
        requestId: "req-log-123",
        restaurantId: FIXTURE_HOTEL_A.id,
        userId: FIXTURE_HOTEL_A.users.owner.id,
      },
      () => {
        testLogger.info(
          {
            phone: "+923001234567",
            toPhone: "923219876543",
            authorization: "Bearer eyJhbGciOiJIUzI1NiJ9.secretpayload.sig",
            password: "SuperSecretPassword1!",
            token: "EAAGm0PX4ZCpsBA1234567890",
            SENTRY_DSN: "https://public@o1.ingest.sentry.io/123",
            req: {
              headers: {
                authorization: "Bearer top_secret_jwt",
                cookie: "refreshToken=raw_cookie_secret",
              },
            },
          },
          "Inbound update for customer +923001234567"
        );
      }
    );

    const [entry] = getLines();
    expect(entry.requestId).toBe("req-log-123");
    expect(entry.restaurantId).toBe(FIXTURE_HOTEL_A.id);
    expect(entry.userId).toBe(FIXTURE_HOTEL_A.users.owner.id);
    expect(entry.phone).toBe("[REDACTED]");
    expect(entry.toPhone).toBe("92321****543");
    expect(entry.authorization).toBe("[REDACTED]");
    expect(entry.password).toBe("[REDACTED]");
    expect(entry.token).toBe("[REDACTED]");
    expect(entry.SENTRY_DSN).toBe("[REDACTED]");
    expect((entry.req as { headers: Record<string, unknown> }).headers.authorization).toBe(
      "[REDACTED]"
    );
    expect((entry.req as { headers: Record<string, unknown> }).headers.cookie).toBe("[REDACTED]");
    expect(String(entry.msg)).toContain("+92300****567");
    expect(String(entry.msg)).not.toContain("+923001234567");
    expect(JSON.stringify(entry)).not.toContain("SuperSecretPassword1!");
    expect(JSON.stringify(entry)).not.toContain("top_secret_jwt");
    expect(JSON.stringify(entry)).not.toContain("raw_cookie_secret");
    expect(maskPhone("+923001234567")).toBe("+92300****567");
  });

  it("propagates X-Request-Id header on success and error responses", async () => {
    const customRequestId = "req-trace-step66-001";

    const okRes = await request(app)
      .get("/api/v1/orders")
      .set("Authorization", `Bearer ${tokensA.owner}`)
      .set("X-Request-Id", customRequestId);

    expect(okRes.status).toBe(200);
    expect(okRes.headers["x-request-id"]).toBe(customRequestId);

    const errRes = await request(app)
      .get("/api/v1/does-not-exist")
      .set("X-Request-Id", customRequestId);

    expect(errRes.status).toBe(404);
    expect(errRes.headers["x-request-id"]).toBe(customRequestId);
    expect(errRes.body.error.requestId).toBe(customRequestId);

    // Generates a UUID when client omits X-Request-Id
    const generatedRes = await request(app).get("/api/v1/");
    expect(generatedRes.status).toBe(200);
    expect(generatedRes.headers["x-request-id"]).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
    );
  });

  it("exposes /health (200, no auth/rate-limit) and /ready (200 healthy, 503 when PostgreSQL or Redis is down)", async () => {
    const healthRes = await request(app).get("/health");
    expect(healthRes.status).toBe(200);
    expect(healthRes.body.status).toBe("ok");
    expect(healthRes.headers["ratelimit-limit"]).toBeUndefined();

    const readyRes = await request(app).get("/ready");
    expect(readyRes.status).toBe(200);
    expect(readyRes.body.status).toBe("ready");
    expect(readyRes.body.checks).toEqual({ postgres: "ok", redis: "ok" });

    // Simulated Redis outage -> 503
    const redisDownApp = createApp({
      pingDb: async () => true,
      pingRedis: async () => false,
    });
    const redisDownRes = await request(redisDownApp).get("/ready");
    expect(redisDownRes.status).toBe(503);
    expect(redisDownRes.body.status).toBe("not_ready");
    expect(redisDownRes.body.checks).toEqual({ postgres: "ok", redis: "down" });

    // Simulated PostgreSQL outage -> 503
    const pgDownApp = createApp({
      pingDb: async () => false,
      pingRedis: async () => true,
    });
    const pgDownRes = await request(pgDownApp).get("/ready");
    expect(pgDownRes.status).toBe(503);
    expect(pgDownRes.body.status).toBe("not_ready");
    expect(pgDownRes.body.checks).toEqual({ postgres: "down", redis: "ok" });
  });

  it("scrubs phones, addresses, message text, tokens, and emails in Sentry beforeSend without dropping tags", () => {
    const scrubbed = scrubSentryEvent({
      message: "Webhook failed for +923001234567 with Bearer secret_jwt_xyz",
      tags: {
        restaurantId: FIXTURE_HOTEL_A.id,
        role: "owner",
        requestId: "req-sentry-1",
      },
      user: {
        id: "user-1",
        email: "owner@alpha.local",
        ip_address: "1.2.3.4",
      },
      request: {
        cookies: { refreshToken: "secret_cookie" },
        headers: {
          authorization: "Bearer raw_token",
          cookie: "refreshToken=secret_cookie",
          "x-hub-signature-256": "sha256=deadbeef",
        },
        data: {
          phone: "+923001234567",
          address: "House 12, Street 5, Islamabad",
          body: "Customer secret order message",
          text: "Hello biryani",
        },
      },
      exception: {
        values: [
          {
            type: "Error",
            value: "Failed sending to +923219998888 with EAAGm0PX4ZCpsBA_secret123",
          },
        ],
      },
      extra: {
        phone: "+923001234567",
        last_address: "Hidden Villa",
        rawBody: "Sensitive payload",
        safeCount: 3,
      },
    });

    const serialized = JSON.stringify(scrubbed);
    expect(serialized).not.toContain("+923001234567");
    expect(serialized).not.toContain("+923219998888");
    expect(serialized).not.toContain("secret_jwt_xyz");
    expect(serialized).not.toContain("secret_cookie");
    expect(serialized).not.toContain("raw_token");
    expect(serialized).not.toContain("owner@alpha.local");
    expect(serialized).not.toContain("House 12, Street 5");
    expect(serialized).not.toContain("Customer secret order message");
    expect(serialized).not.toContain("Hello biryani");
    expect(serialized).not.toContain("Hidden Villa");
    expect(serialized).not.toContain("Sensitive payload");
    expect(serialized).not.toContain("EAAGm0PX4ZCpsBA_secret123");

    expect(scrubbed.tags).toEqual({
      restaurantId: FIXTURE_HOTEL_A.id,
      role: "owner",
      requestId: "req-sentry-1",
    });
    expect(scrubbed.user).toEqual({ id: "user-1" });
    expect((scrubbed.extra as Record<string, unknown>).safeCount).toBe(3);

    // Transient failed jobs before final retry are NOT sent to Sentry
    expect(
      captureExhaustedJobException(
        "whatsapp-inbound",
        { id: "job-1", attemptsMade: 1, opts: { attempts: 5 }, data: { restaurantId: FIXTURE_HOTEL_A.id } },
        new Error("Transient error")
      )
    ).toBeNull();
  });

  it("protects POST /api/v1/admin/sentry-test so only super_admin can trigger it", async () => {
    const ownerAttempt = await request(app)
      .post("/api/v1/admin/sentry-test")
      .set("Authorization", `Bearer ${tokensA.owner}`);
    expect(ownerAttempt.status).toBe(403);

    const superAdminToken = jwt.sign(
      { userId: "00000000-0000-4000-8000-000000000090", restaurantId: null, role: Role.super_admin },
      env.JWT_SECRET,
      { expiresIn: "15m" }
    );
    const adminAttempt = await request(app)
      .post("/api/v1/admin/sentry-test")
      .set("Authorization", `Bearer ${superAdminToken}`);
    expect(adminAttempt.status).toBe(200);
    expect(adminAttempt.body.data).toHaveProperty("sentryEnabled");

    vi.restoreAllMocks();
  });
});
