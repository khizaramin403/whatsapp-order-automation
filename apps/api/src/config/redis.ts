import Redis from "ioredis";
import { env } from "./env";
import { logger } from "../utils/logger";

export const redis = new Redis(env.REDIS_URL, {
  lazyConnect: true,
  maxRetriesPerRequest: 3,
  enableReadyCheck: true,
  retryStrategy(times) {
    if (env.NODE_ENV === "test") {
      return null;
    }
    if (times > 10) {
      logger.warn(`Redis retry limit reached (${times} attempts).`);
      return null;
    }
    return Math.min(times * 150, 2000);
  },
});

redis.on("error", (err) => {
  if (env.NODE_ENV !== "test") {
    logger.error({ err }, "Redis connection error");
  }
});

redis.on("connect", () => {
  logger.info("Connected to Redis");
});

export async function pingRedis(timeoutMs = 1500): Promise<boolean> {
  if (redis.status === "ready") {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const pong = await Promise.race([
        redis.ping(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("Redis health check timeout")), timeoutMs);
        }),
      ]);
      return pong === "PONG";
    } catch {
      return false;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  const probe = new Redis(env.REDIS_URL, {
    lazyConnect: true,
    connectTimeout: timeoutMs,
    commandTimeout: timeoutMs,
    maxRetriesPerRequest: 0,
    enableReadyCheck: true,
    retryStrategy: () => null,
  });
  probe.on("error", () => {
    // Suppress unhandled error events during readiness failure probe
  });

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const pong = await Promise.race([
      (async () => {
        await probe.connect();
        return probe.ping();
      })(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Redis health check timeout")), timeoutMs);
      }),
    ]);
    return pong === "PONG";
  } catch {
    return false;
  } finally {
    if (timer) clearTimeout(timer);
    probe.disconnect();
  }
}

export async function closeRedis(): Promise<void> {
  try {
    if (redis.status !== "end" && redis.status !== "close") {
      await redis.quit();
      logger.info("Redis connection closed cleanly.");
    }
  } catch (err) {
    logger.error({ err }, "Error closing Redis connection");
  }
}
