import type { Redis } from "ioredis";
import { BOT_LIMITS } from "./constants.js";

export type SpamCheckStatus = "allowed" | "newly_blocked" | "blocked_silent";

export interface SpamCheckResult {
  status: SpamCheckStatus;
  count?: number;
  remainingBlockSeconds?: number;
}

const INCR_WITH_EXPIRE_LUA = `
local current = redis.call("INCR", KEYS[1])
if current == 1 then
  redis.call("EXPIRE", KEYS[1], tonumber(ARGV[1]))
end
return current
`;

function buildCountKey(restaurantId: string, customerId: string): string {
  return `wa:bot:spam:count:${restaurantId}:${customerId}`;
}

function buildBlockKey(restaurantId: string, customerId: string): string {
  return `wa:bot:spam:block:${restaurantId}:${customerId}`;
}

/**
 * Enforces per-customer per-hotel spam limits in Redis.
 * Allows up to maxPerMin messages in 60 seconds; once exceeded, blocks the
 * customer for blockMinutes, returning "newly_blocked" once and "blocked_silent"
 * for subsequent messages until the temporary block expires.
 */
export async function checkCustomerSpamLimit(
  redisClient: Redis,
  restaurantId: string,
  customerId: string,
  maxPerMin: number = BOT_LIMITS.SPAM_MAX_MESSAGES_PER_MIN,
  blockMinutes: number = BOT_LIMITS.SPAM_BLOCK_MINUTES
): Promise<SpamCheckResult> {
  const blockKey = buildBlockKey(restaurantId, customerId);
  const existingBlock = await redisClient.exists(blockKey);
  if (existingBlock === 1) {
    const ttl = await redisClient.ttl(blockKey);
    return {
      status: "blocked_silent",
      remainingBlockSeconds: ttl > 0 ? ttl : 1,
    };
  }

  const countKey = buildCountKey(restaurantId, customerId);
  const rawCount = await redisClient.eval(
    INCR_WITH_EXPIRE_LUA,
    1,
    countKey,
    String(BOT_LIMITS.SPAM_WINDOW_SECONDS)
  );
  const count = Number(rawCount);

  if (count > maxPerMin) {
    const blockSeconds = Math.max(1, Math.ceil(blockMinutes * 60));
    const locked = await redisClient.set(blockKey, "1", "EX", blockSeconds, "NX");
    return {
      status: locked === "OK" ? "newly_blocked" : "blocked_silent",
      count,
      remainingBlockSeconds: blockSeconds,
    };
  }

  return {
    status: "allowed",
    count,
  };
}
