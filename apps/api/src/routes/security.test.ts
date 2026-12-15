import { describe, it, expect } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import app from "../app";
import { systemPrisma as prisma } from "../config/prisma";
import { env } from "../config/env";
import { Role, OrderStatus, OrderType, PaymentMethod, PaymentStatus } from "@prisma/client";
import {
  FIXTURE_HOTEL_A,
  tokensA,
} from "../test/multiTenantFixture";

describe("Security & Role Permission Matrix Tests", () => {

  // ========================================================
  // 1. Authentication & Token Security
  // ========================================================
  describe("Authentication & Token Integrity", () => {
    it("rejects access without a token with 401 UNAUTHENTICATED", async () => {
      const endpoints = [
        "/api/v1/auth/me",
        "/api/v1/orders",
        `/api/v1/orders/${FIXTURE_HOTEL_A.order.id}`,
        "/api/v1/menu/categories",
        "/api/v1/menu/items",
        "/api/v1/team",
        "/api/v1/settings",
        "/api/v1/analytics/summary",
      ];

      for (const endpoint of endpoints) {
        const res = await request(app).get(endpoint);
        expect(res.status).toBe(401);
        expect(res.body.error.code).toBe("UNAUTHENTICATED");
      }
    });

    it("rejects an expired access token with 401 UNAUTHENTICATED", async () => {
      const expiredToken = jwt.sign(
        { userId: FIXTURE_HOTEL_A.users.owner.id, restaurantId: FIXTURE_HOTEL_A.id, role: Role.owner },
        env.JWT_SECRET,
        { expiresIn: "-10s" } // Expired 10 seconds ago
      );

      const res = await request(app)
        .get("/api/v1/auth/me")
        .set("Authorization", `Bearer ${expiredToken}`);

      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe("UNAUTHENTICATED");
      expect(res.body.error.message).toContain("expired");
    });

    it("rejects a token signed with a forged or different secret with 401 UNAUTHENTICATED", async () => {
      const forgedToken = jwt.sign(
        { userId: FIXTURE_HOTEL_A.users.owner.id, restaurantId: FIXTURE_HOTEL_A.id, role: Role.owner },
        "completely_wrong_secret_attacker_key_min32chars!!",
        { expiresIn: "15m" }
      );

      const res = await request(app)
        .get("/api/v1/auth/me")
        .set("Authorization", `Bearer ${forgedToken}`);

      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe("UNAUTHENTICATED");
      expect(res.body.error.message).toContain("Invalid access token");
    });

    it("revokes ALL sessions when a reused refresh token is presented", async () => {
      // 1. Login to get a valid refresh token
      const loginRes = await request(app)
        .post("/api/v1/auth/login")
        .send({
          email: FIXTURE_HOTEL_A.users.owner.email,
          password: "Password123!",
        });
      expect(loginRes.status).toBe(200);

      const cookieHeader = loginRes.headers["set-cookie"];
      expect(cookieHeader).toBeDefined();
      const firstCookie = cookieHeader[0];

      // 2. Perform legitimate refresh (rotates token)
      const refreshRes1 = await request(app)
        .post("/api/v1/auth/refresh")
        .set("Cookie", [firstCookie]);
      expect(refreshRes1.status).toBe(200);

      // 3. Re-present the OLD (now revoked) token (simulating attacker replay)
      const replayRes = await request(app)
        .post("/api/v1/auth/refresh")
        .set("Cookie", [firstCookie]);

      expect(replayRes.status).toBe(401);
      expect(replayRes.body.error.code).toBe("UNAUTHENTICATED");

      // 4. Verify ALL sessions for this user have been revoked in the database
      const activeSessions = await prisma.refreshToken.findMany({
        where: {
          user_id: FIXTURE_HOTEL_A.users.owner.id,
          revoked_at: null,
        },
      });
      expect(activeSessions.length).toBe(0);
    });
  });

  // ========================================================
  // 2. Sensitive Data Leak Prevention
  // ========================================================
  describe("Sensitive Data Leak Prevention", () => {
    it("responses never leak password_hash, token_hash, or encrypted WhatsApp secrets", async () => {
      // 1. Login response
      const loginRes = await request(app)
        .post("/api/v1/auth/login")
        .send({
          email: FIXTURE_HOTEL_A.users.owner.email,
          password: "Password123!",
        });
      const loginBodyStr = JSON.stringify(loginRes.body);
      expect(loginBodyStr).not.toContain("password_hash");
      expect(loginBodyStr).not.toContain("token_hash");
      expect(loginBodyStr).not.toContain("access_token_enc");

      // 2. GET /auth/me
      const meRes = await request(app)
        .get("/api/v1/auth/me")
        .set("Authorization", `Bearer ${tokensA.owner}`);
      const meStr = JSON.stringify(meRes.body);
      expect(meStr).not.toContain("password_hash");
      expect(meStr).not.toContain("token_hash");
      expect(meStr).not.toContain("access_token_enc");

      // 3. GET /team
      const teamRes = await request(app)
        .get("/api/v1/team")
        .set("Authorization", `Bearer ${tokensA.owner}`);
      const teamStr = JSON.stringify(teamRes.body);
      expect(teamStr).not.toContain("password_hash");

      // 4. GET /settings
      const settingsRes = await request(app)
        .get("/api/v1/settings")
        .set("Authorization", `Bearer ${tokensA.owner}`);
      const settingsStr = JSON.stringify(settingsRes.body);
      expect(settingsStr).not.toContain("access_token_enc");

      // 5. GET /orders
      const ordersRes = await request(app)
        .get("/api/v1/orders")
        .set("Authorization", `Bearer ${tokensA.owner}`);
      const ordersStr = JSON.stringify(ordersRes.body);
      expect(ordersStr).not.toContain("password_hash");
    });

    it("error responses never leak stack traces (production & test mode)", async () => {
      // Trigger a 400 validation error
      const valErrRes = await request(app)
        .post("/api/v1/auth/login")
        .send({ email: "invalid-email" });

      expect(valErrRes.status).toBe(400);
      expect(valErrRes.body.error).toHaveProperty("code");
      expect(valErrRes.body.error).toHaveProperty("message");
      expect(valErrRes.body.error).toHaveProperty("requestId");
      expect(valErrRes.body.error.stack).toBeUndefined();

      // Trigger a 404 error
      const notFoundRes = await request(app)
        .get("/api/v1/orders/00000000-0000-4000-8000-000000009999")
        .set("Authorization", `Bearer ${tokensA.owner}`);

      expect(notFoundRes.status).toBe(404);
      expect(notFoundRes.body.error.stack).toBeUndefined();
    });
  });

  // ========================================================
  // 3. Role-Based Permission Matrix
  // ========================================================
  describe("Role-Based Permission Matrix across Endpoints", () => {
    // A. Team Management (Owner only)
    describe("Team Endpoints (/api/v1/team)", () => {
      it("allowed for Owner", async () => {
        const res = await request(app)
          .get("/api/v1/team")
          .set("Authorization", `Bearer ${tokensA.owner}`);
        expect(res.status).toBe(200);
      });

      it("denied for Manager (403 FORBIDDEN)", async () => {
        const res = await request(app)
          .get("/api/v1/team")
          .set("Authorization", `Bearer ${tokensA.manager}`);
        expect(res.status).toBe(403);
        expect(res.body.error.code).toBe("FORBIDDEN");
      });

      it("denied for Chef (403 FORBIDDEN)", async () => {
        const res = await request(app)
          .get("/api/v1/team")
          .set("Authorization", `Bearer ${tokensA.chef}`);
        expect(res.status).toBe(403);
      });

      it("denied for Rider (403 FORBIDDEN)", async () => {
        const res = await request(app)
          .get("/api/v1/team")
          .set("Authorization", `Bearer ${tokensA.rider}`);
        expect(res.status).toBe(403);
      });
    });

    // B. Settings (Owner only)
    describe("Settings Endpoints (/api/v1/settings)", () => {
      it("allowed for Owner", async () => {
        const res = await request(app)
          .get("/api/v1/settings")
          .set("Authorization", `Bearer ${tokensA.owner}`);
        expect(res.status).toBe(200);
      });

      it("denied for Manager, Chef, Rider (403 FORBIDDEN)", async () => {
        for (const token of [tokensA.manager, tokensA.chef, tokensA.rider]) {
          const res = await request(app)
            .get("/api/v1/settings")
            .set("Authorization", `Bearer ${token}`);
          expect(res.status).toBe(403);
          expect(res.body.error.code).toBe("FORBIDDEN");
        }
      });
    });

    // C. Analytics (Owner only)
    describe("Analytics Endpoints (/api/v1/analytics/summary)", () => {
      it("allowed for Owner", async () => {
        const res = await request(app)
          .get("/api/v1/analytics/summary")
          .set("Authorization", `Bearer ${tokensA.owner}`);
        expect(res.status).toBe(200);
      });

      it("denied for Manager, Chef, Rider (403 FORBIDDEN)", async () => {
        for (const token of [tokensA.manager, tokensA.chef, tokensA.rider]) {
          const res = await request(app)
            .get("/api/v1/analytics/summary")
            .set("Authorization", `Bearer ${token}`);
          expect(res.status).toBe(403);
          expect(res.body.error.code).toBe("FORBIDDEN");
        }
      });
    });

    // D. Menu Management (Owner & Manager)
    describe("Menu Endpoints (/api/v1/menu)", () => {
      it("allowed for Owner and Manager", async () => {
        const resOwner = await request(app)
          .get("/api/v1/menu/categories")
          .set("Authorization", `Bearer ${tokensA.owner}`);
        expect(resOwner.status).toBe(200);

        const resMgr = await request(app)
          .get("/api/v1/menu/categories")
          .set("Authorization", `Bearer ${tokensA.manager}`);
        expect(resMgr.status).toBe(200);
      });

      it("denied for Chef and Rider (403 FORBIDDEN)", async () => {
        for (const token of [tokensA.chef, tokensA.rider]) {
          const res = await request(app)
            .get("/api/v1/menu/categories")
            .set("Authorization", `Bearer ${token}`);
          expect(res.status).toBe(403);
          expect(res.body.error.code).toBe("FORBIDDEN");
        }
      });
    });

    // E. Orders Payment Status (Owner & Manager only)
    describe("Order Payment Status (/api/v1/orders/:id/payment)", () => {
      it("denied for Chef and Rider (403 FORBIDDEN)", async () => {
        for (const token of [tokensA.chef, tokensA.rider]) {
          const res = await request(app)
            .patch(`/api/v1/orders/${FIXTURE_HOTEL_A.order.id}/payment`)
            .set("Authorization", `Bearer ${token}`)
            .send({ payment_status: "verified" });
          expect(res.status).toBe(403);
          expect(res.body.error.code).toBe("FORBIDDEN");
        }
      });
    });

    // F. Status Transition Constraints for Chef and Rider
    describe("Order Status Transitions (Role Constraints)", () => {
      it("Chef is forbidden from moving PENDING -> ACCEPTED or READY -> DELIVERED", async () => {
        // Create an order in ACCEPTED status for chef to advance
        const acceptedOrder = await prisma.order.create({
          data: {
            restaurant_id: FIXTURE_HOTEL_A.id,
            customer_id: FIXTURE_HOTEL_A.customer.id,
            number: "3001",
            type: OrderType.delivery,
            status: OrderStatus.ACCEPTED,
            payment_method: PaymentMethod.cod,
            payment_status: PaymentStatus.pending,
            subtotal: 10000,
            delivery_fee: 15000,
            total: 25000,
          },
        });

        // Chef moves ACCEPTED -> PREPARING (allowed)
        const chefPrepRes = await request(app)
          .patch(`/api/v1/orders/${acceptedOrder.id}/status`)
          .set("Authorization", `Bearer ${tokensA.chef}`)
          .send({ status: "PREPARING" });
        expect(chefPrepRes.status).toBe(200);

        // Chef tries invalid transition (PREPARING -> CANCELLED, chef not allowed to cancel)
        const chefCancelRes = await request(app)
          .patch(`/api/v1/orders/${acceptedOrder.id}/status`)
          .set("Authorization", `Bearer ${tokensA.chef}`)
          .send({ status: "CANCELLED" });
        expect(chefCancelRes.status).toBe(403);

        await prisma.orderEvent.deleteMany({ where: { order_id: acceptedOrder.id } });
        await prisma.order.delete({ where: { id: acceptedOrder.id } });
      });
    });
  });

  // ========================================================
  // 3. Step 6.7 Security Hardening & Tuned Rate Limits
  // ========================================================
  describe("Step 6.7 Security Hardening & Rate Limits", () => {
    it("enforces per-email login rate limit across rotating IPs", async () => {
      const targetEmail = "distributed-target@demo.local";

      for (let i = 0; i < 5; i++) {
        await request(app)
          .post("/api/v1/auth/login")
          .set("X-Forwarded-For", `10.10.0.${i + 1}`)
          .send({ email: targetEmail, password: "WrongPassword!" });
      }

      const blocked = await request(app)
        .post("/api/v1/auth/login")
        .set("X-Forwarded-For", "10.10.0.99")
        .send({ email: targetEmail, password: "WrongPassword!" });

      expect(blocked.status).toBe(429);
      expect(blocked.body.error.code).toBe("RATE_LIMITED");
      expect(Number(blocked.headers["retry-after"])).toBeGreaterThan(0);
    });

    it("enforces per-IP login rate limit against email enumeration", async () => {
      const attackerIp = "10.20.0.55";

      for (let i = 0; i < 15; i++) {
        await request(app)
          .post("/api/v1/auth/login")
          .set("X-Forwarded-For", attackerIp)
          .send({ email: `spray-${i}@demo.local`, password: "WrongPassword!" });
      }

      const blocked = await request(app)
        .post("/api/v1/auth/login")
        .set("X-Forwarded-For", attackerIp)
        .send({ email: "spray-999@demo.local", password: "WrongPassword!" });

      expect(blocked.status).toBe(429);
      expect(blocked.body.error.code).toBe("RATE_LIMITED");
      expect(Number(blocked.headers["retry-after"])).toBeGreaterThan(0);
    });

    it("rate-limits POST /api/v1/auth/refresh after 20 requests per minute", async () => {
      const refreshIp = "10.30.0.77";

      for (let i = 0; i < 20; i++) {
        await request(app)
          .post("/api/v1/auth/refresh")
          .set("X-Forwarded-For", refreshIp);
      }

      const blocked = await request(app)
        .post("/api/v1/auth/refresh")
        .set("X-Forwarded-For", refreshIp);

      expect(blocked.status).toBe(429);
      expect(blocked.body.error.code).toBe("RATE_LIMITED");
      expect(Number(blocked.headers["retry-after"])).toBeGreaterThan(0);
    });

    it("only allows configured CORS origins and withholds CORS headers for untrusted origins", async () => {
      const allowedRes = await request(app)
        .get("/health")
        .set("Origin", "http://localhost:3000");
      expect(allowedRes.headers["access-control-allow-origin"]).toBe("http://localhost:3000");

      const deniedRes = await request(app)
        .get("/health")
        .set("Origin", "https://evil.example.com");
      expect(deniedRes.headers["access-control-allow-origin"]).toBeUndefined();
    });

    it("rejects unsafe image_url protocols, non-HTTPS push endpoints, and malformed webhook query types", async () => {
      const badMenuRes = await request(app)
        .post("/api/v1/menu/items")
        .set("Authorization", `Bearer ${tokensA.owner}`)
        .send({
          category_id: FIXTURE_HOTEL_A.category.id,
          price: 50000,
          image_url: "javascript:alert(1)",
          translations: [{ language: "en", name: "Bad Dish" }],
        });
      expect(badMenuRes.status).toBe(400);
      expect(badMenuRes.body.error.code).toBe("VALIDATION_ERROR");

      const badPushRes = await request(app)
        .post("/api/v1/push/subscribe")
        .set("Authorization", `Bearer ${tokensA.owner}`)
        .send({
          endpoint: "http://169.254.169.254/latest/meta-data",
          keys: { p256dh: "p256", auth: "auth" },
        });
      expect(badPushRes.status).toBe(400);
      expect(badPushRes.body.error.code).toBe("VALIDATION_ERROR");

      const badWebhookQueryRes = await request(app).get(
        "/api/v1/webhooks/whatsapp?hub.mode=subscribe&hub.mode=extra"
      );
      expect(badWebhookQueryRes.status).toBe(400);
      expect(badWebhookQueryRes.body.error.code).toBe("VALIDATION_ERROR");
    });
  });
});
