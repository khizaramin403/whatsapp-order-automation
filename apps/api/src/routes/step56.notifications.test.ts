import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Response } from "express";
import { OrderStatus, OrderType, PaymentMethod, PaymentStatus, Role } from "@prisma/client";
import { OrderService } from "../services/order.service";
import { EventHub, type SubscriberClient } from "../events/eventHub";
import { getRestaurantEventsChannel, type OrderLiveEvent } from "../events/types";
import { updateSettingsSchema } from "./settings.routes";
import { AuthService } from "../services/auth.service";
import type { OrderRepository, OrderWithRelations } from "../repositories/order.repository";
import type { UserRepository, UserWithRestaurantSummary } from "../repositories/user.repository";
import type { TokenRepository } from "../repositories/token.repository";

function makeOrder(overrides: Partial<OrderWithRelations> = {}): OrderWithRelations {
  const now = new Date("2026-12-14T12:30:00.000Z");
  return {
    id: "ord-live-1",
    restaurant_id: "rest-1",
    customer_id: "cust-1",
    number: "1099",
    type: OrderType.delivery,
    status: OrderStatus.ACCEPTED,
    payment_method: PaymentMethod.cod,
    payment_status: PaymentStatus.pending,
    subtotal: 120000,
    delivery_fee: 15000,
    total: 135000,
    address: "House 22, Gulberg III, Lahore",
    scheduled_for: null,
    created_at: now,
    updated_at: now,
    customer: {
      id: "cust-1",
      name: "Fatima Noor",
      phone: "+923009998877",
      language: "en",
      last_address: "House 22, Gulberg III, Lahore",
    },
    items: [
      {
        id: "item-1",
        menu_item_id: "menu-1",
        name_snapshot: "Chicken Karahi",
        price_snapshot: 120000,
        qty: 1,
      },
    ],
    events: [
      {
        id: "evt-1",
        status: OrderStatus.PENDING,
        by_user_id: null,
        note: "Dine-in table: Table 7",
        customer_notified: null,
        created_at: now,
        by_user: null,
      },
    ],
    payment_proofs: [
      {
        id: "proof-secret-1",
        storage_key: "rest-1/secret-proof.jpg",
        status: "active",
        expired_at: null,
        created_at: now,
      },
    ],
    ...overrides,
  };
}

function createFakeSseResponse(): { res: Response; chunks: string[] } {
  const chunks: string[] = [];
  const res = {
    writableEnded: false,
    destroyed: false,
    status: vi.fn().mockReturnThis(),
    setHeader: vi.fn(),
    flushHeaders: vi.fn(),
    write: vi.fn((chunk: string) => {
      chunks.push(chunk);
      return true;
    }),
    end: vi.fn(() => {
      (res as { writableEnded: boolean }).writableEnded = true;
    }),
  } as unknown as Response;

  return { res, chunks };
}

function createFakeSubscriber(): SubscriberClient {
  return {
    status: "ready",
    connect: vi.fn(async () => undefined),
    psubscribe: vi.fn(async () => undefined),
    punsubscribe: vi.fn(async () => undefined),
    quit: vi.fn(async () => undefined),
    on: vi.fn(),
  };
}

describe("Step 5.6 role live streams, shaping & notification settings validation", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("shapes chef orders without customer/phone/address/payment and rider orders without payment proofs", () => {
    const svc = new OrderService({} as OrderRepository);

    const codDelivery = makeOrder({
      payment_method: PaymentMethod.cod,
      total: 135000,
      status: OrderStatus.READY,
    });
    const onlineDelivery = makeOrder({
      payment_method: PaymentMethod.online,
      payment_status: PaymentStatus.verified,
      total: 135000,
      status: OrderStatus.READY,
    });

    const chefView = svc.shapeOrderForRole(codDelivery, Role.chef) as Record<string, unknown>;
    expect(chefView).toHaveProperty("items");
    expect(chefView).toHaveProperty("events");
    expect(chefView).not.toHaveProperty("customer");
    expect(chefView).not.toHaveProperty("address");
    expect(chefView).not.toHaveProperty("payment_method");
    expect(chefView).not.toHaveProperty("payment_status");
    expect(chefView).not.toHaveProperty("payment_proofs");
    expect(chefView).not.toHaveProperty("total");
    expect(JSON.stringify(chefView)).not.toContain("+923009998877");
    expect(JSON.stringify(chefView)).not.toContain("Gulberg");
    expect(JSON.stringify(chefView)).not.toContain("secret-proof");

    const riderCod = svc.shapeOrderForRole(codDelivery, Role.rider) as Record<string, unknown>;
    expect(riderCod.cash_to_collect).toBe(135000);
    expect(riderCod.address).toBe("House 22, Gulberg III, Lahore");
    expect(riderCod).toHaveProperty("customer");
    expect(riderCod).not.toHaveProperty("payment_proofs");
    expect(riderCod).not.toHaveProperty("payment_status");
    expect(JSON.stringify(riderCod)).not.toContain("secret-proof");

    const riderOnline = svc.shapeOrderForRole(onlineDelivery, Role.rider) as Record<string, unknown>;
    expect(riderOnline.cash_to_collect).toBe(0);
    expect(riderOnline).not.toHaveProperty("payment_proofs");
    expect(riderOnline).not.toHaveProperty("payment_status");
  });

  it("delivers role-filtered SSE events with previousStatus and strips forbidden data", async () => {
    const svc = new OrderService({} as OrderRepository);
    const hub = new EventHub({
      heartbeatIntervalMs: 60_000,
      createSubscriber: createFakeSubscriber,
      shapeOrder: (order, role) => svc.shapeOrderForRole(order, role),
    });

    const chefSse = createFakeSseResponse();
    const riderSse = createFakeSseResponse();
    const ownerSse = createFakeSseResponse();

    await hub.addClient({
      userId: "u-chef",
      restaurantId: "rest-1",
      role: Role.chef,
      res: chefSse.res,
    });
    await hub.addClient({
      userId: "u-rider",
      restaurantId: "rest-1",
      role: Role.rider,
      res: riderSse.res,
    });
    await hub.addClient({
      userId: "u-owner",
      restaurantId: "rest-1",
      role: Role.owner,
      res: ownerSse.res,
    });

    const channel = getRestaurantEventsChannel("rest-1");

    // 1. New order created (PENDING): only owner receives it
    const createdEvent: OrderLiveEvent = {
      type: "order.created",
      orderId: "ord-live-1",
      restaurantId: "rest-1",
      status: OrderStatus.PENDING,
      paymentStatus: PaymentStatus.pending,
      statusChanged: true,
      timestamp: new Date().toISOString(),
      order: makeOrder({ status: OrderStatus.PENDING }),
    };
    hub.handleRedisMessage(channel, JSON.stringify(createdEvent));

    expect(ownerSse.chunks.some((c) => c.includes("event: order.created"))).toBe(true);
    expect(chefSse.chunks.some((c) => c.includes("event: order.created"))).toBe(false);
    expect(riderSse.chunks.some((c) => c.includes("event: order.created"))).toBe(false);

    // 2. Order accepted (PENDING -> ACCEPTED): chef + owner receive, rider does NOT
    const acceptedEvent: OrderLiveEvent = {
      type: "order.updated",
      orderId: "ord-live-1",
      restaurantId: "rest-1",
      status: OrderStatus.ACCEPTED,
      previousStatus: OrderStatus.PENDING,
      paymentStatus: PaymentStatus.pending,
      statusChanged: true,
      timestamp: new Date().toISOString(),
      order: makeOrder({ status: OrderStatus.ACCEPTED }),
    };
    hub.handleRedisMessage(channel, JSON.stringify(acceptedEvent));

    const chefAcceptedFrame = chefSse.chunks.find((c) => c.includes('"status":"ACCEPTED"'));
    expect(chefAcceptedFrame).toBeDefined();
    expect(chefAcceptedFrame).toContain('"previousStatus":"PENDING"');
    expect(chefAcceptedFrame).not.toContain("+923009998877");
    expect(chefAcceptedFrame).not.toContain("Gulberg");
    expect(chefAcceptedFrame).not.toContain("payment_proofs");
    expect(riderSse.chunks.some((c) => c.includes('"status":"ACCEPTED"'))).toBe(false);

    // 3. Delivery order marked READY (PREPARING -> READY): rider + chef + owner receive
    const readyEvent: OrderLiveEvent = {
      type: "order.updated",
      orderId: "ord-live-1",
      restaurantId: "rest-1",
      status: OrderStatus.READY,
      previousStatus: OrderStatus.PREPARING,
      paymentStatus: PaymentStatus.pending,
      statusChanged: true,
      timestamp: new Date().toISOString(),
      order: makeOrder({ status: OrderStatus.READY, payment_method: PaymentMethod.cod, total: 135000 }),
    };
    hub.handleRedisMessage(channel, JSON.stringify(readyEvent));

    const riderReadyFrame = riderSse.chunks.find((c) => c.includes('"status":"READY"'));
    expect(riderReadyFrame).toBeDefined();
    expect(riderReadyFrame).toContain('"previousStatus":"PREPARING"');
    expect(riderReadyFrame).toContain('"cash_to_collect":135000');
    expect(riderReadyFrame).not.toContain("payment_proofs");
    expect(riderReadyFrame).not.toContain("secret-proof");

    await hub.close();
  });

  it("validates Settings > Notifications inputs and returns sound_notifications in auth user profile", async () => {
    const valid = updateSettingsSchema.safeParse({
      email_notifications: false,
      daily_summary_email: true,
      push_notifications: false,
      sound_notifications: false,
      notification_email: "  alerts@hotel.com  ",
    });
    expect(valid.success).toBe(true);
    if (valid.success) {
      expect(valid.data.notification_email).toBe("alerts@hotel.com");
      expect(valid.data.sound_notifications).toBe(false);
    }

    const emptyEmail = updateSettingsSchema.safeParse({
      notification_email: "   ",
    });
    expect(emptyEmail.success).toBe(true);
    if (emptyEmail.success) {
      expect(emptyEmail.data.notification_email).toBeNull();
    }

    const invalidEmail = updateSettingsSchema.safeParse({
      notification_email: "not-an-email",
    });
    expect(invalidEmail.success).toBe(false);

    const fakeUser: UserWithRestaurantSummary = {
      id: "user-1",
      restaurant_id: "rest-1",
      name: "Tariq",
      email: "owner@demo.local",
      password_hash: "hash",
      role: Role.owner,
      language: "en",
      avatar_key: null,
      is_active: true,
      must_change_password: false,
      created_at: new Date(),
      updated_at: new Date(),
      restaurant: {
        id: "rest-1",
        name: "Grand Continental",
        sound_notifications: false,
        is_active: true,
      },
    };

    const fakeUserRepo = {
      findById: vi.fn(async () => fakeUser),
    } as unknown as UserRepository;

    const authSvc = new AuthService(fakeUserRepo, {} as TokenRepository);
    const me = await authSvc.getCurrentUser("user-1");
    expect(me.restaurant?.sound_notifications).toBe(false);
  });
});
