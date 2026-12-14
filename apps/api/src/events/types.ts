import { OrderStatus, PaymentStatus } from "@prisma/client";
import type { OrderWithRelations } from "../repositories/order.repository";

export const RESTAURANT_EVENTS_CHANNEL_PREFIX = "events:restaurant:";
export const RESTAURANT_EVENTS_CHANNEL_PATTERN = `${RESTAURANT_EVENTS_CHANNEL_PREFIX}*`;

export function getRestaurantEventsChannel(restaurantId: string): string {
  return `${RESTAURANT_EVENTS_CHANNEL_PREFIX}${restaurantId}`;
}

export type LiveEventType = "order.created" | "order.updated" | "payment_proof.received";

export interface OrderLiveEvent {
  type: LiveEventType;
  orderId: string;
  restaurantId: string;
  status: OrderStatus;
  previousStatus?: OrderStatus;
  paymentStatus: PaymentStatus;
  statusChanged?: boolean;
  timestamp: string;
  order: OrderWithRelations;
}

export interface SseOrderEventPayload {
  type: LiveEventType;
  orderId: string;
  restaurantId: string;
  status: OrderStatus;
  previousStatus?: OrderStatus;
  paymentStatus: PaymentStatus;
  timestamp: string;
  order: unknown;
}
