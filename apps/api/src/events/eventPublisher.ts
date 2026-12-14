import type Redis from "ioredis";
import type { OrderStatus } from "@prisma/client";
import { redis } from "../config/redis";
import type { OrderWithRelations } from "../repositories/order.repository";
import { logger } from "../utils/logger";
import { sanitizeErrorForLog } from "../utils/mask";
import { getRestaurantEventsChannel, LiveEventType, OrderLiveEvent } from "./types";

export interface PublishOrderEventInput {
  type: LiveEventType;
  order: OrderWithRelations;
  previousStatus?: OrderStatus;
  statusChanged?: boolean;
}

export interface IEventPublisher {
  publishOrderEvent(input: PublishOrderEventInput): Promise<void>;
}

export class RedisEventPublisher implements IEventPublisher {
  constructor(private redisClient: Pick<Redis, "status" | "connect" | "publish"> = redis) {}

  /**
   * Publishes a live order event to the hotel's Redis pub/sub channel.
   * Never throws: publishing failures are logged so the originating action is never broken.
   */
  async publishOrderEvent(input: PublishOrderEventInput): Promise<void> {
    const { type, order, previousStatus, statusChanged } = input;
    const channel = getRestaurantEventsChannel(order.restaurant_id);

    const payload: OrderLiveEvent = {
      type,
      orderId: order.id,
      restaurantId: order.restaurant_id,
      status: order.status,
      previousStatus,
      paymentStatus: order.payment_status,
      statusChanged,
      timestamp: new Date().toISOString(),
      order,
    };

    try {
      if (this.redisClient.status === "wait") {
        await this.redisClient.connect();
      }
      await this.redisClient.publish(channel, JSON.stringify(payload));
    } catch (err) {
      logger.error(
        {
          error: sanitizeErrorForLog(err),
          type,
          orderId: order.id,
          restaurantId: order.restaurant_id,
        },
        "Failed to publish live order event to Redis"
      );
    }
  }
}

export const eventPublisher = new RedisEventPublisher();
