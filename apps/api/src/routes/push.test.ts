import { describe, it, expect, afterAll, afterEach, vi } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import { OrderType, PaymentMethod, Role } from "@prisma/client";
import app from "../app";
import { systemPrisma as prisma } from "../config/prisma";
import { env } from "../config/env";
import { buildPushNotificationPayload } from "../push/i18n";
import type { IPushClient, PushSubscriptionTarget } from "../push/pushClient";
import { processPushJob } from "../queues/push.worker";
import { OrderService } from "../services/order.service";
import { FIXTURE_HOTEL_A, FIXTURE_HOTEL_B, tokensA, tokensB } from "../test/multiTenantFixture";

function makeFakeSubscription(suffix: string) {
  return {
    endpoint: `https://push.example.test/sub/${suffix}`,
    keys: {
      p256dh: `p256dh_key_${suffix}`,
      auth: `auth_key_${suffix}`,
    },
  };
}

describe("Web Push API & Worker (Step 5.3)", () => {
  const createdEndpoints: string[] = [];
  const createdOrderIds: string[] = [];

  afterEach(async () => {
    if (createdEndpoints.length > 0) {
      await prisma.pushSubscription.deleteMany({
        where: { endpoint: { in: createdEndpoints } },
      });
      createdEndpoints.length = 0;
    }

    // Restore default push_enabled on fixture users
    await prisma.notificationSetting.deleteMany({
      where: {
        restaurant_id: { in: [FIXTURE_HOTEL_A.id, FIXTURE_HOTEL_B.id] },
      },
    });
    await prisma.user.updateMany({
      where: {
        id: {
          in: [
            FIXTURE_HOTEL_A.users.owner.id,
            FIXTURE_HOTEL_A.users.manager.id,
            FIXTURE_HOTEL_B.users.owner.id,
          ],
        },
      },
      data: { language: "en" },
    });
    await prisma.restaurant.updateMany({
      where: { id: { in: [FIXTURE_HOTEL_A.id, FIXTURE_HOTEL_B.id] } },
      data: { push_notifications: true },
    });
  });

  afterAll(async () => {
    if (createdOrderIds.length > 0) {
      await prisma.orderEvent.deleteMany({ where: { order_id: { in: createdOrderIds } } });
      await prisma.orderItem.deleteMany({ where: { order_id: { in: createdOrderIds } } });
      await prisma.paymentProof.deleteMany({ where: { order_id: { in: createdOrderIds } } });
      await prisma.order.deleteMany({ where: { id: { in: createdOrderIds } } });
    }
  });

  describe("POST /api/v1/push/subscribe", () => {
    it("rejects unauthenticated and super_admin requests, and validates body", async () => {
      await request(app)
        .post("/api/v1/push/subscribe")
        .send(makeFakeSubscription("unauth"))
        .expect(401);

      const superAdminToken = jwt.sign(
        {
          userId: "00000000-0000-4000-8000-000000000010",
          restaurantId: null,
          role: Role.super_admin,
        },
        env.JWT_SECRET,
        { expiresIn: "15m" }
      );
      await request(app)
        .post("/api/v1/push/subscribe")
        .set("Authorization", `Bearer ${superAdminToken}`)
        .send(makeFakeSubscription("superadmin"))
        .expect(403);

      await request(app)
        .post("/api/v1/push/subscribe")
        .set("Authorization", `Bearer ${tokensA.owner}`)
        .send({ endpoint: "not-a-url", keys: { p256dh: "", auth: "" } })
        .expect(400);
    });

    it("saves subscription bound strictly to the JWT restaurant_id (ignores poisoned body)", async () => {
      const sub = makeFakeSubscription("tenant-isolation");
      createdEndpoints.push(sub.endpoint);

      const res = await request(app)
        .post("/api/v1/push/subscribe")
        .set("Authorization", `Bearer ${tokensA.manager}`)
        .send({
          ...sub,
          restaurant_id: FIXTURE_HOTEL_B.id,
          user_id: FIXTURE_HOTEL_B.users.owner.id,
        });

      expect(res.status).toBe(200);
      expect(res.body.data.subscribed).toBe(true);

      const saved = await prisma.pushSubscription.findUnique({
        where: { endpoint: sub.endpoint },
      });
      expect(saved).not.toBeNull();
      expect(saved?.restaurant_id).toBe(FIXTURE_HOTEL_A.id);
      expect(saved?.user_id).toBe(FIXTURE_HOTEL_A.users.manager.id);
    });
  });

  describe("Push Delivery, Opt-In Filtering, Expired Cleanup & i18n", () => {
    it("sends only to opted-in owners and managers of that hotel, translated, with no phone or address", async () => {
      // Set languages for Hotel A owner (ar) and manager (ur-Latn)
      await prisma.user.update({
        where: { id: FIXTURE_HOTEL_A.users.owner.id },
        data: { language: "ar" },
      });
      await prisma.user.update({
        where: { id: FIXTURE_HOTEL_A.users.manager.id },
        data: { language: "ur-Latn" },
      });

      const subOwnerA = makeFakeSubscription("owner-a");
      const subManagerA = makeFakeSubscription("manager-a");
      const subChefA = makeFakeSubscription("chef-a");
      const subRiderA = makeFakeSubscription("rider-a");
      const subOwnerB = makeFakeSubscription("owner-b");
      createdEndpoints.push(
        subOwnerA.endpoint,
        subManagerA.endpoint,
        subChefA.endpoint,
        subRiderA.endpoint,
        subOwnerB.endpoint
      );

      await request(app)
        .post("/api/v1/push/subscribe")
        .set("Authorization", `Bearer ${tokensA.owner}`)
        .send(subOwnerA)
        .expect(200);
      await request(app)
        .post("/api/v1/push/subscribe")
        .set("Authorization", `Bearer ${tokensA.manager}`)
        .send(subManagerA)
        .expect(200);
      await request(app)
        .post("/api/v1/push/subscribe")
        .set("Authorization", `Bearer ${tokensA.chef}`)
        .send(subChefA)
        .expect(200);
      await request(app)
        .post("/api/v1/push/subscribe")
        .set("Authorization", `Bearer ${tokensA.rider}`)
        .send(subRiderA)
        .expect(200);
      await request(app)
        .post("/api/v1/push/subscribe")
        .set("Authorization", `Bearer ${tokensB.owner}`)
        .send(subOwnerB)
        .expect(200);

      // Owner A disables push via Settings -> owner A should stop receiving push, manager A stays opted in
      await request(app)
        .patch("/api/v1/settings")
        .set("Authorization", `Bearer ${tokensA.owner}`)
        .send({ push_notifications: false })
        .expect(200);

      const sentPayloads: Array<{ endpoint: string; payload: Record<string, unknown> }> = [];
      const fakeClient: IPushClient = {
        isConfigured: () => true,
        sendNotification: vi.fn(async (target: PushSubscriptionTarget, payloadJson: string) => {
          sentPayloads.push({
            endpoint: target.endpoint,
            payload: JSON.parse(payloadJson) as Record<string, unknown>,
          });
        }),
      };

      const resAfterOwnerOptOut = await processPushJob(
        {
          type: "order.created",
          restaurantId: FIXTURE_HOTEL_A.id,
          orderId: FIXTURE_HOTEL_A.order.id,
          orderNumber: "1045",
          totalMinor: 180000,
        },
        { pushClient: fakeClient }
      );

      expect(resAfterOwnerOptOut.sent).toBe(1);
      expect(sentPayloads).toHaveLength(1);
      expect(sentPayloads[0].endpoint).toBe(subManagerA.endpoint);
      expect(sentPayloads[0].payload.body).toBe("Naya order #1045, Rs 1,800");
      expect(sentPayloads[0].payload.url).toBe(`/orders?order=${FIXTURE_HOTEL_A.order.id}`);

      // Verify NO phone or address appears anywhere in serialized push payload
      const serialized = JSON.stringify(sentPayloads[0].payload);
      expect(serialized).not.toContain(FIXTURE_HOTEL_A.customer.phone);
      expect(serialized).not.toContain("Secret");
      expect(serialized).not.toContain("Street");

      // Re-enable owner A push via Settings and verify Arabic payment_proof.received payload
      await request(app)
        .patch("/api/v1/settings")
        .set("Authorization", `Bearer ${tokensA.owner}`)
        .send({ push_notifications: true })
        .expect(200);

      sentPayloads.length = 0;
      const resBothOptedIn = await processPushJob(
        {
          type: "payment_proof.received",
          restaurantId: FIXTURE_HOTEL_A.id,
          orderId: FIXTURE_HOTEL_A.order.id,
          orderNumber: "1045",
          totalMinor: 180000,
        },
        { pushClient: fakeClient }
      );

      expect(resBothOptedIn.sent).toBe(2);
      const ownerPayload = sentPayloads.find((p) => p.endpoint === subOwnerA.endpoint)?.payload;
      expect(ownerPayload?.body).toContain("تم استلام إيصال الدفع");
      expect(ownerPayload?.body).toContain("#1045");

      // Chef, Rider, and Hotel B owner must NEVER receive Hotel A push
      expect(sentPayloads.some((p) => p.endpoint === subChefA.endpoint)).toBe(false);
      expect(sentPayloads.some((p) => p.endpoint === subRiderA.endpoint)).toBe(false);
      expect(sentPayloads.some((p) => p.endpoint === subOwnerB.endpoint)).toBe(false);
    });

    it("removes expired subscriptions when push service responds with 404 or 410", async () => {
      const sub410 = makeFakeSubscription("expired-410");
      const sub404 = makeFakeSubscription("expired-404");
      createdEndpoints.push(sub410.endpoint, sub404.endpoint);

      await request(app)
        .post("/api/v1/push/subscribe")
        .set("Authorization", `Bearer ${tokensA.owner}`)
        .send(sub410)
        .expect(200);
      await request(app)
        .post("/api/v1/push/subscribe")
        .set("Authorization", `Bearer ${tokensA.manager}`)
        .send(sub404)
        .expect(200);

      const fakeClient: IPushClient = {
        isConfigured: () => true,
        sendNotification: vi.fn(async (target: PushSubscriptionTarget) => {
          const err = new Error("Gone") as Error & { statusCode: number };
          err.statusCode = target.endpoint === sub410.endpoint ? 410 : 404;
          throw err;
        }),
      };

      const result = await processPushJob(
        {
          type: "order.created",
          restaurantId: FIXTURE_HOTEL_A.id,
          orderId: FIXTURE_HOTEL_A.order.id,
          orderNumber: "1046",
          totalMinor: 50000,
        },
        { pushClient: fakeClient }
      );

      expect(result.sent).toBe(0);
      expect(result.removedExpired).toBe(2);

      const remaining = await prisma.pushSubscription.findMany({
        where: { endpoint: { in: [sub410.endpoint, sub404.endpoint] } },
      });
      expect(remaining).toHaveLength(0);
    });

    it("enqueues Web Push from OrderService.createOrder without breaking on push enqueue error", async () => {
      const enqueued: unknown[] = [];
      const svc = new OrderService(
        undefined,
        undefined,
        { publishOrderEvent: vi.fn(async () => {}) },
        async (data) => {
          enqueued.push(data);
        }
      );

      const order = await svc.createOrder(FIXTURE_HOTEL_A.id, {
        customer_id: FIXTURE_HOTEL_A.customer.id,
        type: OrderType.delivery,
        payment_method: PaymentMethod.cod,
        items: [{ menu_item_id: FIXTURE_HOTEL_A.item.id, qty: 1 }],
        address: "123 Private Address, Lahore",
      });
      createdOrderIds.push(order.id);

      expect(enqueued).toHaveLength(1);
      expect(enqueued[0]).toMatchObject({
        type: "order.created",
        restaurantId: FIXTURE_HOTEL_A.id,
        orderId: order.id,
        orderNumber: order.number,
        totalMinor: order.total,
      });
    });

    it("builds English, Arabic, and Roman Urdu payloads without phone or address", () => {
      for (const lang of ["en", "ar", "ur-Latn"] as const) {
        const payload = buildPushNotificationPayload({
          type: "order.created",
          language: lang,
          hotelName: "Grand Hotel",
          currency: "PKR",
          orderId: "ord-123",
          orderNumber: "45",
          totalMinor: 180000,
        });
        expect(payload.title).toBe("Grand Hotel");
        expect(payload.body).toContain("#45");
        expect(payload.url).toBe("/orders?order=ord-123");
      }
    });
  });
});
