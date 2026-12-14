import { OrderStatus, OrderType, Role } from "@prisma/client";
import type { OrderLiveEvent } from "./types";

const KITCHEN_STATUSES = new Set<OrderStatus>([
  OrderStatus.ACCEPTED,
  OrderStatus.PREPARING,
  OrderStatus.READY,
]);

const RIDER_CURRENT_STATUSES = new Set<OrderStatus>([
  OrderStatus.READY,
  OrderStatus.OUT_FOR_DELIVERY,
  OrderStatus.DELIVERED,
]);

const RIDER_PREVIOUS_STATUSES = new Set<OrderStatus>([
  OrderStatus.READY,
  OrderStatus.OUT_FOR_DELIVERY,
]);

/**
 * Determines whether a live order event should be delivered to a connected SSE client of the given role.
 * - Owner & Manager: all events for their hotel.
 * - Chef: only status updates relevant to the kitchen (ACCEPTED, PREPARING, READY, or leaving kitchen).
 * - Rider: only delivery-order status updates relevant to delivery (READY, OUT_FOR_DELIVERY, DELIVERED, or leaving rider queue).
 */
export function isEventRelevantForRole(event: OrderLiveEvent, role: Role): boolean {
  if (role === Role.owner || role === Role.manager) {
    return true;
  }

  if (role === Role.chef) {
    if (event.type !== "order.updated") {
      return false;
    }
    if (event.statusChanged === false) {
      return false;
    }
    if (KITCHEN_STATUSES.has(event.status)) {
      return true;
    }
    return event.previousStatus !== undefined && KITCHEN_STATUSES.has(event.previousStatus);
  }

  if (role === Role.rider) {
    if (event.order.type !== OrderType.delivery) {
      return false;
    }
    if (event.type !== "order.updated") {
      return false;
    }
    if (event.statusChanged === false) {
      return false;
    }
    if (RIDER_CURRENT_STATUSES.has(event.status)) {
      return true;
    }
    return event.previousStatus !== undefined && RIDER_PREVIOUS_STATUSES.has(event.previousStatus);
  }

  return false;
}
