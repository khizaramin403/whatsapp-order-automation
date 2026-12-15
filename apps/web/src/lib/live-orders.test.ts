import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { QueryClient } from "@tanstack/react-query";
import type { Order } from "@app/shared";
import { queryKeys } from "./query-keys";
import {
  getRoleLiveAlertKind,
  isLiveNotificationRelevantForRole,
  upsertOrderInQueryCache,
} from "./live-orders-cache";
import { useLiveStore } from "../stores/live.store";
import { useUI } from "../stores/ui.store";
import { scrubWebSentryEvent } from "./sentry-scrub";
import type { PaginatedResponse, RawOrder } from "./api/index";

function makeRawOrder(overrides: Partial<RawOrder> = {}): RawOrder {
  return {
    id: "ord-1",
    restaurant_id: "rest-1",
    customer_id: "cust-1",
    number: "1050",
    type: "delivery",
    status: "PENDING",
    payment_method: "cod",
    payment_status: "pending",
    subtotal: 50000,
    delivery_fee: 15000,
    total: 65000,
    address: "12 Main St",
    scheduled_for: null,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    customer: {
      id: "cust-1",
      restaurant_id: "rest-1",
      phone: "+923001234567",
      name: "Ali Raza",
      language: "en",
      last_address: "12 Main St",
    },
    items: [
      {
        id: "item-1",
        order_id: "ord-1",
        menu_item_id: "menu-1",
        name_snapshot: "Chicken Biryani",
        price_snapshot: 50000,
        qty: 1,
      },
    ],
    events: [],
    payment_proofs: [],
    ...overrides,
  };
}

describe("live-orders-cache (upsertOrderInQueryCache)", () => {
  it("prepends a new order to matching page-1 lists and updates detail cache", () => {
    const qc = new QueryClient();
    const allKey = queryKeys.orders.list({ pageSize: 100 });
    const onlineKey = queryKeys.orders.list({ payment: "online", pageSize: 100 });

    const existingOrder = makeRawOrder({ id: "ord-0", number: "1049" }) as Order;
    qc.setQueryData<PaginatedResponse<Order>>(allKey, {
      data: [existingOrder],
      meta: { page: 1, pageSize: 100, total: 1, totalPages: 1 },
    });
    qc.setQueryData<PaginatedResponse<Order>>(onlineKey, {
      data: [],
      meta: { page: 1, pageSize: 100, total: 0, totalPages: 1 },
    });

    const created = makeRawOrder({ id: "ord-2", number: "1051", payment_method: "cod" });
    upsertOrderInQueryCache(qc, created);

    const allData = qc.getQueryData<PaginatedResponse<Order>>(allKey);
    assert.equal(allData?.data.length, 2);
    assert.equal(allData?.data[0].id, "ord-2");
    assert.equal(allData?.meta.total, 2);

    // Online-filtered list should ignore COD order
    const onlineData = qc.getQueryData<PaginatedResponse<Order>>(onlineKey);
    assert.equal(onlineData?.data.length, 0);

    // Detail cache should contain the new order
    const detail = qc.getQueryData<Order>(queryKeys.orders.detail("ord-2"));
    assert.equal(detail?.number, "1051");
  });

  it("updates an existing order in place when status changes", () => {
    const qc = new QueryClient();
    const listKey = queryKeys.orders.list({ pageSize: 100 });
    const initial = makeRawOrder({ id: "ord-1", status: "PENDING" }) as Order;

    qc.setQueryData<PaginatedResponse<Order>>(listKey, {
      data: [initial],
      meta: { page: 1, pageSize: 100, total: 1, totalPages: 1 },
    });

    upsertOrderInQueryCache(qc, makeRawOrder({ id: "ord-1", status: "ACCEPTED" }));

    const updatedList = qc.getQueryData<PaginatedResponse<Order>>(listKey);
    assert.equal(updatedList?.data.length, 1);
    assert.equal(updatedList?.data[0].status, "ACCEPTED");
    assert.equal(updatedList?.meta.total, 1);
  });
});

describe("useLiveStore", () => {
  it("caps notifications at 20, tracks unreadCount, and marks all read", () => {
    useLiveStore.getState().resetLiveState();

    for (let i = 1; i <= 25; i++) {
      useLiveStore.getState().pushNotification({
        id: `evt-${i}`,
        type: "order.created",
        orderId: `ord-${i}`,
        orderNumber: String(1000 + i),
        status: "PENDING",
        paymentStatus: "pending",
        timestamp: new Date().toISOString(),
      });
    }

    const state = useLiveStore.getState();
    assert.equal(state.notifications.length, 20);
    assert.equal(state.notifications[0].id, "evt-25");
    assert.equal(state.unreadCount, 20);

    state.markAllRead();
    assert.equal(useLiveStore.getState().unreadCount, 0);
    assert.equal(
      useLiveStore.getState().notifications.every((n) => n.read),
      true
    );

    useLiveStore.getState().resetLiveState();
  });
});

describe("translation catalog parity for live and errors", () => {
  it("keeps identical keys in en, ar, and ur-Latn for live and errors namespaces", () => {
    const messagesDir = path.resolve(import.meta.dirname, "../../messages");
    const en = JSON.parse(fs.readFileSync(path.join(messagesDir, "en.json"), "utf8"));
    const ar = JSON.parse(fs.readFileSync(path.join(messagesDir, "ar.json"), "utf8"));
    const ur = JSON.parse(fs.readFileSync(path.join(messagesDir, "ur-Latn.json"), "utf8"));

    const collectKeys = (obj: Record<string, unknown>, prefix = ""): string[] =>
      Object.entries(obj).flatMap(([k, v]) => {
        const full = prefix ? `${prefix}.${k}` : k;
        return v && typeof v === "object" && !Array.isArray(v)
          ? collectKeys(v as Record<string, unknown>, full)
          : [full];
      });

    assert.deepEqual(collectKeys(ar.live).sort(), collectKeys(en.live).sort());
    assert.deepEqual(collectKeys(ur.live).sort(), collectKeys(en.live).sort());
    assert.deepEqual(collectKeys(ar.push).sort(), collectKeys(en.push).sort());
    assert.deepEqual(collectKeys(ur.push).sort(), collectKeys(en.push).sort());
    assert.deepEqual(collectKeys(ar.errors).sort(), collectKeys(en.errors).sort());
    assert.deepEqual(collectKeys(ur.errors).sort(), collectKeys(en.errors).sort());
    assert.deepEqual(collectKeys(ar.orders.detail).sort(), collectKeys(en.orders.detail).sort());
    assert.deepEqual(collectKeys(ur.orders.detail).sort(), collectKeys(en.orders.detail).sort());
    assert.deepEqual(collectKeys(ar.kitchen).sort(), collectKeys(en.kitchen).sort());
    assert.deepEqual(collectKeys(ur.kitchen).sort(), collectKeys(en.kitchen).sort());
    assert.deepEqual(collectKeys(ar.delivery).sort(), collectKeys(en.delivery).sort());
    assert.deepEqual(collectKeys(ur.delivery).sort(), collectKeys(en.delivery).sort());
    assert.deepEqual(collectKeys(ar.settings.notifications).sort(), collectKeys(en.settings.notifications).sort());
    assert.deepEqual(collectKeys(ur.settings.notifications).sort(), collectKeys(en.settings.notifications).sort());
  });
});

describe("role-based live notification filtering & per-user sound persistence", () => {
  it("routes alerts and notifications strictly by role", () => {
    const kitchenOrder = makeRawOrder({ id: "ord-k1", type: "dine_in", status: "ACCEPTED" }) as Order;
    const deliveryReady = makeRawOrder({ id: "ord-d1", type: "delivery", status: "READY" }) as Order;
    const pendingOrder = makeRawOrder({ id: "ord-p1", type: "delivery", status: "PENDING" }) as Order;

    // Chef ignores order.created / payment_proof.received and only alerts on PENDING -> ACCEPTED
    assert.equal(
      isLiveNotificationRelevantForRole({ role: "chef", eventType: "order.created", order: pendingOrder }),
      false
    );
    assert.equal(
      isLiveNotificationRelevantForRole({ role: "chef", eventType: "payment_proof.received", order: pendingOrder }),
      false
    );
    assert.equal(
      getRoleLiveAlertKind({
        role: "chef",
        eventType: "order.updated",
        order: kitchenOrder,
        previousStatus: "PENDING",
      }),
      "kitchen_accepted"
    );
    assert.equal(
      getRoleLiveAlertKind({
        role: "chef",
        eventType: "order.updated",
        order: kitchenOrder,
        previousStatus: "ACCEPTED",
      }),
      null
    );

    // Rider ignores dine-in READY, ignores order.created, and alerts only on delivery -> READY
    assert.equal(
      isLiveNotificationRelevantForRole({
        role: "rider",
        eventType: "order.updated",
        order: makeRawOrder({ type: "dine_in", status: "READY" }) as Order,
      }),
      false
    );
    assert.equal(
      getRoleLiveAlertKind({
        role: "rider",
        eventType: "order.updated",
        order: deliveryReady,
        previousStatus: "PREPARING",
      }),
      "delivery_ready"
    );

    // Owner/manager receives all event types and toasts on order.created
    assert.equal(
      isLiveNotificationRelevantForRole({ role: "owner", eventType: "payment_proof.received", order: pendingOrder }),
      true
    );
    assert.equal(
      getRoleLiveAlertKind({
        role: "manager",
        eventType: "order.created",
        order: pendingOrder,
      }),
      "owner_new_order"
    );
  });

  it("remembers sound setting per user and syncs topbar soundOn slice", () => {
    useUI.setState({ soundOn: true, soundByUser: {} });

    useUI.getState().syncSoundForUser("user-owner", false);
    assert.equal(useUI.getState().soundOn, false);

    useUI.getState().syncSoundForUser("user-chef", true);
    assert.equal(useUI.getState().soundOn, true);

    useUI.getState().toggleSound("user-chef");
    assert.equal(useUI.getState().soundOn, false);
    assert.equal(useUI.getState().soundByUser["user-chef"], false);

    // Owner toggling sound in settings updates both soundOn and user-owner memory
    useUI.getState().setSoundOn(true, "user-owner");
    assert.equal(useUI.getState().soundOn, true);

    // Switching back to user-chef restores chef's remembered muted setting
    useUI.getState().syncSoundForUser("user-chef", true);
    assert.equal(useUI.getState().soundOn, false);
  });

  it("moves orders into and out of kitchen and delivery filters via setQueryData", () => {
    const qc = new QueryClient();
    const key = queryKeys.orders.list({ pageSize: 100 });
    qc.setQueryData<PaginatedResponse<Order>>(key, {
      data: [makeRawOrder({ id: "ord-flow", type: "delivery", status: "PENDING" }) as Order],
      meta: { page: 1, pageSize: 100, total: 1, totalPages: 1 },
    });

    const getKitchen = () =>
      (qc.getQueryData<PaginatedResponse<Order>>(key)?.data ?? []).filter(
        (o) => o.status === "ACCEPTED" || o.status === "PREPARING"
      );
    const getDelivery = () =>
      (qc.getQueryData<PaginatedResponse<Order>>(key)?.data ?? []).filter(
        (o) => o.type === "delivery" && (o.status === "READY" || o.status === "OUT_FOR_DELIVERY")
      );

    assert.equal(getKitchen().length, 0);
    upsertOrderInQueryCache(qc, makeRawOrder({ id: "ord-flow", type: "delivery", status: "ACCEPTED" }));
    assert.equal(getKitchen().length, 1);

    upsertOrderInQueryCache(qc, makeRawOrder({ id: "ord-flow", type: "delivery", status: "READY" }));
    assert.equal(getKitchen().length, 0);
    assert.equal(getDelivery().length, 1);

    upsertOrderInQueryCache(qc, makeRawOrder({ id: "ord-flow", type: "delivery", status: "DELIVERED" }));
    assert.equal(getDelivery().length, 0);
  });

  it("shows translated expired payment proof state instead of broken image in OrderDetailSheet", () => {
    const messagesDir = path.resolve(import.meta.dirname, "../../messages");
    for (const file of ["en.json", "ar.json", "ur-Latn.json"]) {
      const data = JSON.parse(fs.readFileSync(path.join(messagesDir, file), "utf8"));
      assert.equal(typeof data.orders?.detail?.proofExpired, "string");
      assert.ok(data.orders.detail.proofExpired.length > 0);
      assert.equal(typeof data.errors?.PAYMENT_PROOF_EXPIRED, "string");
    }
    const sheetSrc = fs.readFileSync(
      path.resolve(import.meta.dirname, "../components/orders/order-detail-sheet.tsx"),
      "utf8"
    );
    assert.ok(sheetSrc.includes('paymentProof?.status === "expired"'));
    assert.ok(sheetSrc.includes('tDetail("proofExpired")'));
  });

  it("scrubs phones, addresses, message text, tokens, and emails in web Sentry beforeSend", () => {
    const scrubbed = scrubWebSentryEvent({
      message: "Error loading customer +923001234567 with Bearer secret_token_abc",
      tags: { restaurantId: "rest-1", role: "owner" },
      user: { id: "user-1", email: "owner@demo.local", ip_address: "10.0.0.1" },
      request: {
        cookies: { refreshToken: "secret_cookie" },
        headers: { authorization: "Bearer raw_jwt" },
        data: { phone: "+923001234567", address: "Secret St 10", body: "Customer msg" },
      },
      extra: { phone: "+923219876543", address: "House 5", safeFlag: true },
    });

    const json = JSON.stringify(scrubbed);
    assert.ok(!json.includes("+923001234567"));
    assert.ok(!json.includes("+923219876543"));
    assert.ok(!json.includes("secret_token_abc"));
    assert.ok(!json.includes("raw_jwt"));
    assert.ok(!json.includes("secret_cookie"));
    assert.ok(!json.includes("owner@demo.local"));
    assert.ok(!json.includes("Secret St 10"));
    assert.ok(!json.includes("Customer msg"));
    assert.deepEqual(scrubbed.tags, { restaurantId: "rest-1", role: "owner" });
    assert.deepEqual(scrubbed.user, { id: "user-1" });
    assert.equal((scrubbed.extra as Record<string, unknown>).safeFlag, true);
  });
});
