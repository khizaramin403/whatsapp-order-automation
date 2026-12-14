import type { Response } from "express";
import type Redis from "ioredis";
import { Role } from "@prisma/client";
import { redis } from "../config/redis";
import { orderService } from "../services/order.service";
import type { OrderWithRelations } from "../repositories/order.repository";
import { AppError } from "../utils/errors";
import { logger } from "../utils/logger";
import { sanitizeErrorForLog } from "../utils/mask";
import { isEventRelevantForRole } from "./roleFilter";
import {
  OrderLiveEvent,
  RESTAURANT_EVENTS_CHANNEL_PATTERN,
  RESTAURANT_EVENTS_CHANNEL_PREFIX,
  SseOrderEventPayload,
} from "./types";

export const DEFAULT_HEARTBEAT_INTERVAL_MS = 25_000;
export const MAX_CONCURRENT_STREAMS_PER_USER = 5;
const MAX_TIMEOUT_DELAY_MS = 2_147_483_647;

export interface SseClient {
  id: string;
  userId: string;
  restaurantId: string;
  role: Role;
  close: () => void;
}

interface InternalSseClient extends SseClient {
  res: Response;
  heartbeatTimer: ReturnType<typeof setInterval> | null;
  expiryTimer: ReturnType<typeof setTimeout> | null;
  closed: boolean;
}

export interface SubscriberClient {
  status: string;
  connect: () => Promise<unknown>;
  psubscribe: (pattern: string) => Promise<unknown>;
  punsubscribe: (pattern: string) => Promise<unknown>;
  quit: () => Promise<unknown>;
  on: {
    (event: "pmessage", listener: (pattern: string, channel: string, message: string) => void): unknown;
    (event: "error", listener: (err: Error) => void): unknown;
  };
}

export interface EventHubOptions {
  heartbeatIntervalMs?: number;
  maxStreamsPerUser?: number;
  createSubscriber?: () => SubscriberClient;
  shapeOrder?: (order: OrderWithRelations, role: Role) => unknown;
}

export class EventHub {
  private readonly clientsByRestaurant = new Map<string, Set<InternalSseClient>>();
  private readonly clientsByUser = new Map<string, Set<InternalSseClient>>();
  private subscriber: SubscriberClient | null = null;
  private subscribePromise: Promise<void> | null = null;
  private heartbeatIntervalMs: number;
  private readonly maxStreamsPerUser: number;
  private readonly createSubscriber: () => SubscriberClient;
  private readonly shapeOrder: (order: OrderWithRelations, role: Role) => unknown;
  private clientCounter = 0;

  constructor(options: EventHubOptions = {}) {
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS;
    this.maxStreamsPerUser = options.maxStreamsPerUser ?? MAX_CONCURRENT_STREAMS_PER_USER;
    this.createSubscriber =
      options.createSubscriber ??
      (() => redis.duplicate({ lazyConnect: true }) as unknown as Redis);
    this.shapeOrder =
      options.shapeOrder ?? ((order, role) => orderService.shapeOrderForRole(order, role));
  }

  setHeartbeatIntervalMs(ms: number): void {
    this.heartbeatIntervalMs = ms;
  }

  getActiveClientCount(restaurantId?: string): number {
    if (restaurantId) {
      return this.clientsByRestaurant.get(restaurantId)?.size ?? 0;
    }
    let total = 0;
    for (const set of this.clientsByRestaurant.values()) {
      total += set.size;
    }
    return total;
  }

  getUserStreamCount(userId: string): number {
    return this.clientsByUser.get(userId)?.size ?? 0;
  }

  hasActiveSubscriber(): boolean {
    return this.subscriber !== null;
  }

  /**
   * Ensures a single Redis subscriber per API process is subscribed to all restaurant event channels.
   */
  async ensureSubscribed(): Promise<void> {
    if (this.subscriber && this.subscriber.status !== "end" && this.subscriber.status !== "close") {
      if (this.subscribePromise) {
        await this.subscribePromise;
      }
      return;
    }

    if (this.subscribePromise) {
      await this.subscribePromise;
      return;
    }

    this.subscribePromise = (async () => {
      const sub = this.createSubscriber();
      this.subscriber = sub;

      sub.on("error", (err: Error) => {
        logger.error(
          { error: sanitizeErrorForLog(err) },
          "Redis SSE subscriber error"
        );
      });

      sub.on("pmessage", (_pattern: string, channel: string, rawMessage: string) => {
        this.handleRedisMessage(channel, rawMessage);
      });

      if (sub.status === "wait") {
        await sub.connect();
      }

      await sub.psubscribe(RESTAURANT_EVENTS_CHANNEL_PATTERN);
      logger.info("SSE Redis subscriber listening on restaurant event channels");
    })().catch((err) => {
      this.subscriber = null;
      throw err;
    }).finally(() => {
      this.subscribePromise = null;
    });

    await this.subscribePromise;
  }

  async addClient(params: {
    userId: string;
    restaurantId: string;
    role: Role;
    tokenExp?: number;
    res: Response;
  }): Promise<SseClient> {
    const { userId, restaurantId, role, tokenExp, res } = params;

    if (this.getUserStreamCount(userId) >= this.maxStreamsPerUser) {
      throw AppError.rateLimited(
        `Maximum of ${this.maxStreamsPerUser} concurrent live event streams reached`
      );
    }

    if (tokenExp !== undefined && tokenExp * 1000 <= Date.now()) {
      throw AppError.unauthenticated("Access token expired");
    }

    await this.ensureSubscribed();

    // Re-check stream cap in case concurrent requests raced during ensureSubscribed()
    if (this.getUserStreamCount(userId) >= this.maxStreamsPerUser) {
      throw AppError.rateLimited(
        `Maximum of ${this.maxStreamsPerUser} concurrent live event streams reached`
      );
    }

    res.status(200);
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders();
    res.write(": connected\n\n");

    const clientId = `sse-${++this.clientCounter}`;
    const client: InternalSseClient = {
      id: clientId,
      userId,
      restaurantId,
      role,
      res,
      heartbeatTimer: null,
      expiryTimer: null,
      closed: false,
      close: () => this.removeClient(client),
    };

    let restaurantClients = this.clientsByRestaurant.get(restaurantId);
    if (!restaurantClients) {
      restaurantClients = new Set();
      this.clientsByRestaurant.set(restaurantId, restaurantClients);
    }
    restaurantClients.add(client);

    let userClients = this.clientsByUser.get(userId);
    if (!userClients) {
      userClients = new Set();
      this.clientsByUser.set(userId, userClients);
    }
    userClients.add(client);

    // Send SSE heartbeat comment every 25s (configurable in tests)
    client.heartbeatTimer = setInterval(() => {
      this.writeRaw(client, ": heartbeat\n\n");
    }, this.heartbeatIntervalMs);
    client.heartbeatTimer.unref?.();

    // Schedule auth_expired event and stream closure when JWT expires
    if (tokenExp !== undefined) {
      const remainingMs = Math.max(0, tokenExp * 1000 - Date.now());
      const delayMs = Math.min(remainingMs, MAX_TIMEOUT_DELAY_MS);
      client.expiryTimer = setTimeout(() => {
        this.sendAuthExpiredAndClose(client);
      }, delayMs);
      client.expiryTimer.unref?.();
    }

    return client;
  }

  private sendAuthExpiredAndClose(client: InternalSseClient): void {
    if (client.closed) return;

    const payload = {
      type: "auth_expired",
      reason: "token_expired",
      timestamp: new Date().toISOString(),
    };

    this.writeRaw(client, `event: auth_expired\ndata: ${JSON.stringify(payload)}\n\n`);
    this.removeClient(client);
  }

  private removeClient(client: InternalSseClient): void {
    if (client.closed) return;
    client.closed = true;

    if (client.heartbeatTimer) {
      clearInterval(client.heartbeatTimer);
      client.heartbeatTimer = null;
    }

    if (client.expiryTimer) {
      clearTimeout(client.expiryTimer);
      client.expiryTimer = null;
    }

    const restaurantClients = this.clientsByRestaurant.get(client.restaurantId);
    if (restaurantClients) {
      restaurantClients.delete(client);
      if (restaurantClients.size === 0) {
        this.clientsByRestaurant.delete(client.restaurantId);
      }
    }

    const userClients = this.clientsByUser.get(client.userId);
    if (userClients) {
      userClients.delete(client);
      if (userClients.size === 0) {
        this.clientsByUser.delete(client.userId);
      }
    }

    if (!client.res.writableEnded && !client.res.destroyed) {
      try {
        client.res.end();
      } catch {
        // Ignore errors when ending an already-closed socket
      }
    }
  }

  private writeRaw(client: InternalSseClient, chunk: string): void {
    if (client.closed || client.res.writableEnded || client.res.destroyed) {
      this.removeClient(client);
      return;
    }

    try {
      client.res.write(chunk);
    } catch {
      this.removeClient(client);
    }
  }

  handleRedisMessage(channel: string, rawMessage: string): void {
    if (!channel.startsWith(RESTAURANT_EVENTS_CHANNEL_PREFIX)) {
      return;
    }

    const restaurantId = channel.slice(RESTAURANT_EVENTS_CHANNEL_PREFIX.length);
    const clients = this.clientsByRestaurant.get(restaurantId);
    if (!clients || clients.size === 0) {
      return;
    }

    let event: OrderLiveEvent;
    try {
      event = JSON.parse(rawMessage) as OrderLiveEvent;
    } catch (err) {
      logger.warn(
        { error: sanitizeErrorForLog(err), restaurantId },
        "Failed to parse Redis live event payload"
      );
      return;
    }

    if (event.restaurantId !== restaurantId) {
      return;
    }

    for (const client of Array.from(clients)) {
      if (!isEventRelevantForRole(event, client.role)) {
        continue;
      }

      const payload: SseOrderEventPayload = {
        type: event.type,
        orderId: event.orderId,
        restaurantId: event.restaurantId,
        status: event.status,
        ...(event.previousStatus !== undefined ? { previousStatus: event.previousStatus } : {}),
        paymentStatus: event.paymentStatus,
        timestamp: event.timestamp,
        order: this.shapeOrder(event.order, client.role),
      };

      this.writeRaw(client, `event: ${event.type}\ndata: ${JSON.stringify(payload)}\n\n`);
    }
  }

  async close(): Promise<void> {
    for (const set of Array.from(this.clientsByRestaurant.values())) {
      for (const client of Array.from(set)) {
        this.removeClient(client);
      }
    }
    this.clientsByRestaurant.clear();
    this.clientsByUser.clear();

    if (this.subscriber) {
      const sub = this.subscriber;
      this.subscriber = null;
      try {
        if (sub.status !== "end" && sub.status !== "close") {
          await sub.punsubscribe(RESTAURANT_EVENTS_CHANNEL_PATTERN);
          await sub.quit();
        }
      } catch (err) {
        logger.error({ error: sanitizeErrorForLog(err) }, "Error closing SSE Redis subscriber");
      }
    }
  }
}

export const eventHub = new EventHub();
