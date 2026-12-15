import http from "http";
import { AddressInfo } from "net";
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import { OrderStatus, OrderType, PaymentMethod, PaymentStatus, Role } from "@prisma/client";
import app from "../app";
import { systemPrisma as prisma } from "../config/prisma";
import { env } from "../config/env";
import { DEFAULT_HEARTBEAT_INTERVAL_MS, eventHub } from "../events/eventHub";
import { RedisEventPublisher } from "../events/eventPublisher";
import { OrderService } from "../services/order.service";
import { FIXTURE_HOTEL_A, FIXTURE_HOTEL_B, tokensA, tokensB } from "../test/multiTenantFixture";

interface CapturedSseFrame {
  raw: string;
  event?: string;
  data?: unknown;
  comment?: string;
}

interface SseTestClient {
  statusCode: number;
  headers: http.IncomingHttpHeaders;
  frames: CapturedSseFrame[];
  closed: boolean;
  waitForFrame: (
    predicate: (frame: CapturedSseFrame) => boolean,
    timeoutMs?: number
  ) => Promise<CapturedSseFrame>;
  waitForClose: (timeoutMs?: number) => Promise<void>;
  close: () => void;
}

function parseFrame(rawFrame: string): CapturedSseFrame | null {
  const lines = rawFrame.split(/\r?\n/);
  let eventName: string | undefined;
  const dataLines: string[] = [];
  const comments: string[] = [];

  for (const line of lines) {
    if (!line) continue;
    if (line.startsWith(":")) {
      comments.push(line.slice(1).trim());
    } else if (line.startsWith("event:")) {
      eventName = line.slice("event:".length).trim();
    } else if (line.startsWith("data:")) {
      dataLines.push(line.slice("data:".length).trimStart());
    }
  }

  if (dataLines.length === 0 && comments.length === 0) {
    return null;
  }

  let parsedData: unknown = undefined;
  if (dataLines.length > 0) {
    const joined = dataLines.join("\n");
    try {
      parsedData = JSON.parse(joined);
    } catch {
      parsedData = joined;
    }
  }

  return {
    raw: rawFrame,
    event: eventName,
    data: parsedData,
    comment: comments.length > 0 ? comments.join("\n") : undefined,
  };
}

async function openSseStream(baseUrl: string, token: string): Promise<SseTestClient> {
  return new Promise((resolve, reject) => {
    const frames: CapturedSseFrame[] = [];
    let buffer = "";
    let closed = false;
    const listeners: Array<() => void> = [];
    const closeWaiters: Array<() => void> = [];

    const notify = () => {
      for (const fn of [...listeners]) fn();
    };

    const req = http.get(
      `${baseUrl}/api/v1/events`,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "text/event-stream",
        },
      },
      (res) => {
        res.setEncoding("utf8");

        res.on("data", (chunk: string) => {
          buffer += chunk;
          const parts = buffer.split(/\r?\n\r?\n/);
          buffer = parts.pop() ?? "";
          for (const part of parts) {
            const parsed = parseFrame(part);
            if (parsed) {
              frames.push(parsed);
            }
          }
          notify();
        });

        res.on("end", () => {
          closed = true;
          for (const fn of [...closeWaiters]) fn();
          notify();
        });

        res.on("close", () => {
          closed = true;
          for (const fn of [...closeWaiters]) fn();
          notify();
        });

        resolve({
          statusCode: res.statusCode ?? 0,
          headers: res.headers,
          frames,
          get closed() {
            return closed;
          },
          waitForFrame: (predicate, timeoutMs = 4000) => {
            const existing = frames.find(predicate);
            if (existing) return Promise.resolve(existing);

            return new Promise<CapturedSseFrame>((resFrame, rejFrame) => {
              const timer = setTimeout(() => {
                const idx = listeners.indexOf(check);
                if (idx !== -1) listeners.splice(idx, 1);
                rejFrame(new Error(`Timed out after ${timeoutMs}ms waiting for SSE frame`));
              }, timeoutMs);

              const check = () => {
                const match = frames.find(predicate);
                if (match) {
                  clearTimeout(timer);
                  const idx = listeners.indexOf(check);
                  if (idx !== -1) listeners.splice(idx, 1);
                  resFrame(match);
                }
              };

              listeners.push(check);
            });
          },
          waitForClose: (timeoutMs = 4000) => {
            if (closed) return Promise.resolve();
            return new Promise<void>((resClose, rejClose) => {
              const timer = setTimeout(() => {
                const idx = closeWaiters.indexOf(done);
                if (idx !== -1) closeWaiters.splice(idx, 1);
                rejClose(new Error(`Timed out after ${timeoutMs}ms waiting for SSE stream close`));
              }, timeoutMs);

              const done = () => {
                clearTimeout(timer);
                const idx = closeWaiters.indexOf(done);
                if (idx !== -1) closeWaiters.splice(idx, 1);
                resClose();
              };

              closeWaiters.push(done);
            });
          },
          close: () => {
            closed = true;
            res.destroy();
            req.destroy();
          },
        });
      }
    );

    req.on("error", (err) => {
      if (!closed) {
        reject(err);
      }
    });
  });
}

describe("GET /api/v1/events (SSE Live Stream & Redis Pub/Sub)", () => {
  let server: http.Server;
  let baseUrl: string;
  const openClients: SseTestClient[] = [];
  const createdOrderIds: string[] = [];

  beforeAll(async () => {
    server = http.createServer(app);
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterEach(async () => {
    while (openClients.length > 0) {
      openClients.pop()?.close();
    }
    eventHub.setHeartbeatIntervalMs(DEFAULT_HEARTBEAT_INTERVAL_MS);
    await new Promise((r) => setTimeout(r, 30));
  });

  afterAll(async () => {
    if (createdOrderIds.length > 0) {
      await prisma.orderEvent.deleteMany({ where: { order_id: { in: createdOrderIds } } });
      await prisma.orderItem.deleteMany({ where: { order_id: { in: createdOrderIds } } });
      await prisma.paymentProof.deleteMany({ where: { order_id: { in: createdOrderIds } } });
      await prisma.order.deleteMany({ where: { id: { in: createdOrderIds } } });
    }
    await eventHub.close();
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  it("rejects unauthenticated, invalid, expired, and super_admin requests", async () => {
    const noAuth = await request(app).get("/api/v1/events");
    expect(noAuth.status).toBe(401);
    expect(noAuth.body.error.code).toBe("UNAUTHENTICATED");

    const badToken = await request(app)
      .get("/api/v1/events")
      .set("Authorization", "Bearer invalid.jwt.token");
    expect(badToken.status).toBe(401);

    const expiredToken = jwt.sign(
      {
        userId: FIXTURE_HOTEL_A.users.owner.id,
        restaurantId: FIXTURE_HOTEL_A.id,
        role: Role.owner,
      },
      env.JWT_SECRET,
      { expiresIn: -10 }
    );
    const expiredRes = await request(app)
      .get("/api/v1/events")
      .set("Authorization", `Bearer ${expiredToken}`);
    expect(expiredRes.status).toBe(401);

    const superAdminToken = jwt.sign(
      {
        userId: "00000000-0000-4000-8000-000000000010",
        restaurantId: null,
        role: Role.super_admin,
      },
      env.JWT_SECRET,
      { expiresIn: "15m" }
    );
    const superAdminRes = await request(app)
      .get("/api/v1/events")
      .set("Authorization", `Bearer ${superAdminToken}`);
    expect(superAdminRes.status).toBe(403);
  });

  it("returns proper SSE headers with no buffering/compression and sends heartbeats", async () => {
    eventHub.setHeartbeatIntervalMs(60);

    const client = await openSseStream(baseUrl, tokensA.owner);
    openClients.push(client);

    expect(client.statusCode).toBe(200);
    expect(client.headers["content-type"]).toContain("text/event-stream");
    expect(client.headers["cache-control"]).toContain("no-cache");
    expect(client.headers["cache-control"]).toContain("no-transform");
    expect(client.headers["x-accel-buffering"]).toBe("no");
    expect(client.headers["content-encoding"]).toBeUndefined();

    const connectedFrame = await client.waitForFrame((f) => f.comment === "connected");
    expect(connectedFrame.comment).toBe("connected");

    const heartbeatFrame = await client.waitForFrame((f) => f.comment === "heartbeat");
    expect(heartbeatFrame.comment).toBe("heartbeat");
  });

  it("isolates live events by hotel (Hotel A vs Hotel B) with one Redis subscriber", async () => {
    const ownerA = await openSseStream(baseUrl, tokensA.owner);
    const ownerB = await openSseStream(baseUrl, tokensB.owner);
    openClients.push(ownerA, ownerB);

    await ownerA.waitForFrame((f) => f.comment === "connected");
    await ownerB.waitForFrame((f) => f.comment === "connected");
    expect(eventHub.hasActiveSubscriber()).toBe(true);

    const svc = new OrderService();
    const createdA = await svc.createOrder(FIXTURE_HOTEL_A.id, {
      customer_id: FIXTURE_HOTEL_A.customer.id,
      type: OrderType.delivery,
      payment_method: PaymentMethod.cod,
      items: [{ menu_item_id: FIXTURE_HOTEL_A.item.id, qty: 1 }],
      address: "Alpha Street 42",
    });
    createdOrderIds.push(createdA.id);

    const frameA = await ownerA.waitForFrame((f) => f.event === "order.created");
    const dataA = frameA.data as {
      type: string;
      orderId: string;
      restaurantId: string;
      status: OrderStatus;
      timestamp: string;
      order: { id: string; customer: { phone: string } };
    };
    expect(dataA.type).toBe("order.created");
    expect(dataA.orderId).toBe(createdA.id);
    expect(dataA.restaurantId).toBe(FIXTURE_HOTEL_A.id);
    expect(dataA.status).toBe(OrderStatus.PENDING);
    expect(typeof dataA.timestamp).toBe("string");
    expect(dataA.order.id).toBe(createdA.id);
    expect(dataA.order.customer.phone).toBe(FIXTURE_HOTEL_A.customer.phone);

    // Hotel B must NOT receive Hotel A's order event
    await new Promise((r) => setTimeout(r, 150));
    expect(ownerB.frames.some((f) => f.event === "order.created")).toBe(false);

    // Create and update an order in Hotel B -> only Owner B receives it
    const createdB = await svc.createOrder(FIXTURE_HOTEL_B.id, {
      customer_id: FIXTURE_HOTEL_B.customer.id,
      type: OrderType.delivery,
      payment_method: PaymentMethod.cod,
      items: [{ menu_item_id: FIXTURE_HOTEL_B.item.id, qty: 2 }],
      address: "Beta Avenue 99",
    });
    createdOrderIds.push(createdB.id);

    const frameB = await ownerB.waitForFrame((f) => f.event === "order.created");
    const dataB = frameB.data as { orderId: string; restaurantId: string };
    expect(dataB.orderId).toBe(createdB.id);
    expect(dataB.restaurantId).toBe(FIXTURE_HOTEL_B.id);

    await new Promise((r) => setTimeout(r, 150));
    expect(
      ownerA.frames.some(
        (f) =>
          f.event === "order.created" &&
          (f.data as { orderId?: string })?.orderId === createdB.id
      )
    ).toBe(false);
  });

  it("filters events by role relevance and shapes payloads for chef and rider", async () => {
    const owner = await openSseStream(baseUrl, tokensA.owner);
    const chef = await openSseStream(baseUrl, tokensA.chef);
    const rider = await openSseStream(baseUrl, tokensA.rider);
    openClients.push(owner, chef, rider);

    await Promise.all([
      owner.waitForFrame((f) => f.comment === "connected"),
      chef.waitForFrame((f) => f.comment === "connected"),
      rider.waitForFrame((f) => f.comment === "connected"),
    ]);

    const svc = new OrderService();
    const onlineOrder = await svc.createOrder(FIXTURE_HOTEL_A.id, {
      customer_id: FIXTURE_HOTEL_A.customer.id,
      type: OrderType.delivery,
      payment_method: PaymentMethod.online,
      items: [{ menu_item_id: FIXTURE_HOTEL_A.item.id, qty: 1 }],
      address: "Secret Villa 7, DHA",
      payment_proof_storage_key: "test-proof-key.jpg",
    });
    createdOrderIds.push(onlineOrder.id);

    // Owner gets order.created; chef and rider do NOT get PENDING order.created
    await owner.waitForFrame((f) => f.event === "order.created");
    await new Promise((r) => setTimeout(r, 120));
    expect(chef.frames.some((f) => f.event === "order.created")).toBe(false);
    expect(rider.frames.some((f) => f.event === "order.created")).toBe(false);

    // Owner verifies payment -> only owner receives payment-only update
    const payRes = await request(app)
      .patch(`/api/v1/orders/${onlineOrder.id}/payment`)
      .set("Authorization", `Bearer ${tokensA.owner}`)
      .send({ payment_status: PaymentStatus.verified });
    expect(payRes.status).toBe(200);

    await owner.waitForFrame(
      (f) =>
        f.event === "order.updated" &&
        (f.data as { paymentStatus?: string })?.paymentStatus === PaymentStatus.verified
    );
    await new Promise((r) => setTimeout(r, 120));
    expect(chef.frames.some((f) => f.event === "order.updated")).toBe(false);
    expect(rider.frames.some((f) => f.event === "order.updated")).toBe(false);

    // Owner accepts order -> chef receives shaped ACCEPTED event; rider still does not
    const acceptRes = await request(app)
      .patch(`/api/v1/orders/${onlineOrder.id}/status`)
      .set("Authorization", `Bearer ${tokensA.owner}`)
      .send({ status: OrderStatus.ACCEPTED });
    expect(acceptRes.status).toBe(200);

    const chefAccepted = await chef.waitForFrame(
      (f) =>
        f.event === "order.updated" &&
        (f.data as { status?: string })?.status === OrderStatus.ACCEPTED
    );
    const chefOrder = (chefAccepted.data as { order: Record<string, unknown> }).order;
    expect(chefOrder.id).toBe(onlineOrder.id);
    expect(chefOrder.status).toBe(OrderStatus.ACCEPTED);
    expect(Array.isArray(chefOrder.items)).toBe(true);
    // Strict chef data-protection assertions
    expect(chefOrder.customer).toBeUndefined();
    expect(chefOrder.address).toBeUndefined();
    expect(chefOrder.total).toBeUndefined();
    expect(chefOrder.subtotal).toBeUndefined();
    expect(chefOrder.delivery_fee).toBeUndefined();
    expect(chefOrder.payment_method).toBeUndefined();
    expect(chefOrder.payment_status).toBeUndefined();
    expect(chefOrder.payment_proofs).toBeUndefined();

    await new Promise((r) => setTimeout(r, 120));
    expect(rider.frames.some((f) => f.event === "order.updated")).toBe(false);

    // Chef moves ACCEPTED -> PREPARING -> READY
    await request(app)
      .patch(`/api/v1/orders/${onlineOrder.id}/status`)
      .set("Authorization", `Bearer ${tokensA.chef}`)
      .send({ status: OrderStatus.PREPARING })
      .expect(200);

    await request(app)
      .patch(`/api/v1/orders/${onlineOrder.id}/status`)
      .set("Authorization", `Bearer ${tokensA.chef}`)
      .send({ status: OrderStatus.READY })
      .expect(200);

    // Rider receives READY for delivery order with delivery-relevant fields and NO payment proof
    const riderReady = await rider.waitForFrame(
      (f) =>
        f.event === "order.updated" &&
        (f.data as { status?: string })?.status === OrderStatus.READY
    );
    const riderOrder = (riderReady.data as { order: Record<string, unknown> }).order;
    expect(riderOrder.id).toBe(onlineOrder.id);
    expect(riderOrder.address).toBe("Secret Villa 7, DHA");
    expect(riderOrder.cash_to_collect).toBe(0); // online order -> 0 cash to collect
    expect((riderOrder.customer as Record<string, unknown>)?.phone).toBe(
      FIXTURE_HOTEL_A.customer.phone
    );
    expect(riderOrder.payment_proofs).toBeUndefined();
    expect(riderOrder.payment_status).toBeUndefined();

    // Dine-in order becoming READY must NOT be sent to rider
    const dineInOrder = await svc.createOrder(FIXTURE_HOTEL_A.id, {
      customer_id: FIXTURE_HOTEL_A.customer.id,
      type: OrderType.dine_in,
      payment_method: PaymentMethod.cod,
      items: [{ menu_item_id: FIXTURE_HOTEL_A.item.id, qty: 1 }],
    });
    createdOrderIds.push(dineInOrder.id);

    await request(app)
      .patch(`/api/v1/orders/${dineInOrder.id}/status`)
      .set("Authorization", `Bearer ${tokensA.owner}`)
      .send({ status: OrderStatus.ACCEPTED })
      .expect(200);
    await request(app)
      .patch(`/api/v1/orders/${dineInOrder.id}/status`)
      .set("Authorization", `Bearer ${tokensA.chef}`)
      .send({ status: OrderStatus.PREPARING })
      .expect(200);
    await request(app)
      .patch(`/api/v1/orders/${dineInOrder.id}/status`)
      .set("Authorization", `Bearer ${tokensA.chef}`)
      .send({ status: OrderStatus.READY })
      .expect(200);

    await new Promise((r) => setTimeout(r, 150));
    expect(
      rider.frames.some(
        (f) => (f.data as { orderId?: string })?.orderId === dineInOrder.id
      )
    ).toBe(false);

    // payment_proof.received reaches owner, never chef or rider
    const ownerProofFramesBefore = owner.frames.filter(
      (f) => f.event === "payment_proof.received"
    ).length;
    const publisher = new RedisEventPublisher();
    await publisher.publishOrderEvent({
      type: "payment_proof.received",
      order: onlineOrder,
      statusChanged: false,
    });

    const ownerProofFrame = await owner.waitForFrame(
      (f) =>
        f.event === "payment_proof.received" &&
        (f.data as { orderId?: string })?.orderId === onlineOrder.id
    );
    expect((ownerProofFrame.data as { type: string }).type).toBe("payment_proof.received");
    expect(ownerProofFramesBefore).toBe(0);

    await new Promise((r) => setTimeout(r, 120));
    expect(chef.frames.some((f) => f.event === "payment_proof.received")).toBe(false);
    expect(rider.frames.some((f) => f.event === "payment_proof.received")).toBe(false);
  });

  it("sends auth_expired and closes the stream when the access token expires", async () => {
    const shortLivedToken = jwt.sign(
      {
        userId: FIXTURE_HOTEL_A.users.manager.id,
        restaurantId: FIXTURE_HOTEL_A.id,
        role: Role.manager,
      },
      env.JWT_SECRET,
      { expiresIn: 1 }
    );

    const client = await openSseStream(baseUrl, shortLivedToken);
    openClients.push(client);

    const authExpiredFrame = await client.waitForFrame(
      (f) => f.event === "auth_expired",
      3000
    );
    expect(authExpiredFrame.data).toMatchObject({
      type: "auth_expired",
      reason: "token_expired",
    });

    await client.waitForClose(2000);
    expect(client.closed).toBe(true);
    expect(eventHub.getUserStreamCount(FIXTURE_HOTEL_A.users.manager.id)).toBe(0);
  });

  it("limits concurrent SSE streams per user to 5 and allows new streams after disconnect", async () => {
    const streams: SseTestClient[] = [];
    for (let i = 0; i < 5; i++) {
      const s = await openSseStream(baseUrl, tokensA.owner);
      openClients.push(s);
      streams.push(s);
      await s.waitForFrame((f) => f.comment === "connected");
    }

    expect(eventHub.getUserStreamCount(FIXTURE_HOTEL_A.users.owner.id)).toBe(5);

    const sixthRes = await request(app)
      .get("/api/v1/events")
      .set("Authorization", `Bearer ${tokensA.owner}`);
    expect(sixthRes.status).toBe(429);
    expect(sixthRes.body.error.code).toBe("RATE_LIMITED");

    // Disconnect one stream and verify a new one can connect
    streams[0].close();
    await new Promise((r) => setTimeout(r, 80));
    expect(eventHub.getUserStreamCount(FIXTURE_HOTEL_A.users.owner.id)).toBe(4);

    const replacement = await openSseStream(baseUrl, tokensA.owner);
    openClients.push(replacement);
    await replacement.waitForFrame((f) => f.comment === "connected");
    expect(replacement.statusCode).toBe(200);
  });

  it("does not break order creation when Redis publishing fails", async () => {
    const failingRedis = {
      status: "ready" as const,
      connect: vi.fn(),
      publish: vi.fn().mockRejectedValue(new Error("Redis pub/sub connection lost")),
    };
    const failingPublisher = new RedisEventPublisher(failingRedis);
    const svc = new OrderService(undefined, undefined, failingPublisher);

    const order = await svc.createOrder(FIXTURE_HOTEL_A.id, {
      customer_id: FIXTURE_HOTEL_A.customer.id,
      type: OrderType.delivery,
      payment_method: PaymentMethod.cod,
      items: [{ menu_item_id: FIXTURE_HOTEL_A.item.id, qty: 1 }],
      address: "Resilient Lane 1",
    });
    createdOrderIds.push(order.id);

    expect(order.id).toBeDefined();
    expect(order.status).toBe(OrderStatus.PENDING);
    expect(failingRedis.publish).toHaveBeenCalledTimes(1);

    const persisted = await prisma.order.findUnique({ where: { id: order.id } });
    expect(persisted).not.toBeNull();
  });
});
