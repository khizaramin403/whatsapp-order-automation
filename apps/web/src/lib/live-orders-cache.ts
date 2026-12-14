import type { QueryClient } from "@tanstack/react-query";
import type { Order, OrderStatus, Role } from "@app/shared";
import {
  normalizeOrder,
  type GetOrdersParams,
  type PaginatedResponse,
  type RawOrder,
} from "./api";
import type { LiveNotificationType } from "../stores/live.store";
import { queryKeys } from "./query-keys";

export type RoleLiveAlertKind = "owner_new_order" | "kitchen_accepted" | "delivery_ready" | null;

export function getRoleLiveAlertKind(params: {
  role: Role | undefined;
  eventType: LiveNotificationType;
  order: Order;
  previousStatus?: OrderStatus | null;
}): RoleLiveAlertKind {
  const { role, eventType, order, previousStatus } = params;

  if ((role === "owner" || role === "manager") && eventType === "order.created") {
    return "owner_new_order";
  }

  if (
    role === "chef" &&
    eventType === "order.updated" &&
    order.status === "ACCEPTED" &&
    previousStatus !== "ACCEPTED"
  ) {
    return "kitchen_accepted";
  }

  if (
    role === "rider" &&
    eventType === "order.updated" &&
    order.type === "delivery" &&
    order.status === "READY" &&
    previousStatus !== "READY"
  ) {
    return "delivery_ready";
  }

  return null;
}

export function isLiveNotificationRelevantForRole(params: {
  role: Role | undefined;
  eventType: LiveNotificationType;
  order: Order;
}): boolean {
  const { role, eventType, order } = params;

  if (role === "owner" || role === "manager") {
    return true;
  }

  if (role === "chef") {
    if (eventType !== "order.updated") return false;
    return (
      order.status === "ACCEPTED" ||
      order.status === "PREPARING" ||
      order.status === "READY" ||
      order.status === "CANCELLED"
    );
  }

  if (role === "rider") {
    if (eventType !== "order.updated") return false;
    return (
      order.type === "delivery" &&
      (order.status === "READY" ||
        order.status === "OUT_FOR_DELIVERY" ||
        order.status === "DELIVERED" ||
        order.status === "CANCELLED")
    );
  }

  return false;
}

function isSameLocalDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

export function orderMatchesFilters(order: Order, filters: GetOrdersParams): boolean {
  if (filters.status && order.status !== filters.status) {
    return false;
  }

  if (filters.payment && filters.payment !== "all" && order.payment_method !== filters.payment) {
    return false;
  }

  if (filters.date === "today") {
    const createdDate = new Date(order.created_at);
    if (Number.isNaN(createdDate.getTime()) || !isSameLocalDay(createdDate, new Date())) {
      return false;
    }
  }

  return true;
}

/**
 * Updates TanStack Query caches in place with setQueryData when a live SSE order event arrives,
 * upserting the order into matching lists and detail cache without refetching.
 */
export function upsertOrderInQueryCache(
  queryClient: QueryClient,
  rawOrder: RawOrder
): Order {
  const order = normalizeOrder(rawOrder);

  // 1. Update single-order detail cache
  queryClient.setQueryData<Order>(queryKeys.orders.detail(order.id), order);

  // 2. Update every matching orders list cache entry in place
  const listQueries = queryClient.getQueryCache().findAll({
    queryKey: queryKeys.orders.lists(),
  });

  for (const query of listQueries) {
    const filters = ((query.queryKey[2] as GetOrdersParams | undefined) ?? {});

    queryClient.setQueryData<PaginatedResponse<Order>>(query.queryKey, (oldData) => {
      if (!oldData) return oldData;

      const matches = orderMatchesFilters(order, filters);
      const existingIdx = oldData.data.findIndex((item) => item.id === order.id);

      if (existingIdx !== -1) {
        if (matches) {
          const nextData = [...oldData.data];
          nextData[existingIdx] = order;
          return {
            ...oldData,
            data: nextData,
          };
        }

        // Order no longer matches this list's filter (e.g. status filter)
        const nextData = oldData.data.filter((item) => item.id !== order.id);
        const nextTotal = Math.max(0, oldData.meta.total - 1);
        return {
          ...oldData,
          data: nextData,
          meta: {
            ...oldData.meta,
            total: nextTotal,
            totalPages: Math.max(1, Math.ceil(nextTotal / Math.max(1, oldData.meta.pageSize))),
          },
        };
      }

      // Not currently in this cached page: prepend on page 1 if it matches filters
      const page = filters.page ?? oldData.meta.page ?? 1;
      if (!matches || page !== 1) {
        return oldData;
      }

      const maxItems = filters.pageSize ?? oldData.meta.pageSize ?? 100;
      const nextData = [order, ...oldData.data].slice(0, maxItems);
      const nextTotal = oldData.meta.total + 1;

      return {
        ...oldData,
        data: nextData,
        meta: {
          ...oldData.meta,
          total: nextTotal,
          totalPages: Math.max(1, Math.ceil(nextTotal / Math.max(1, oldData.meta.pageSize))),
        },
      };
    });
  }

  return order;
}
