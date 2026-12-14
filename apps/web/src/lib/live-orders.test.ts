import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { QueryClient } from "@tanstack/react-query";
import type { Order } from "@app/shared";
import { queryKeys } from "./query-keys";
import { upsertOrderInQueryCache } from "./live-orders-cache";
import { useLiveStore } from "../stores/live.store";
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
  });
});
