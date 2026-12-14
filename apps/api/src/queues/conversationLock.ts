import crypto from "crypto";
import type Redis from "ioredis";

export interface ConversationLockOptions {
  ttlMs?: number;
  waitTimeoutMs?: number;
  pollIntervalMs?: number;
  keyPrefix?: string;
}

const RELEASE_LOCK_LUA = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
else
  return 0
end
`;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function buildConversationLockKey(
  restaurantId: string,
  customerId: string,
  keyPrefix = "wa:conv:lock"
): string {
  return `${keyPrefix}:${restaurantId}:${customerId}`;
}

/**
 * Execute `fn` while holding a per-customer conversation Redis lock so messages
 * for the same customer are processed one at a time and in order, while different
 * customers execute in parallel.
 */
export async function withConversationLock<T>(
  redisClient: Redis,
  restaurantId: string,
  customerId: string,
  fn: () => Promise<T>,
  options: ConversationLockOptions = {}
): Promise<T> {
  const ttlMs = options.ttlMs ?? 30_000;
  const waitTimeoutMs = options.waitTimeoutMs ?? 15_000;
  const pollIntervalMs = options.pollIntervalMs ?? 50;

  const lockKey = buildConversationLockKey(restaurantId, customerId, options.keyPrefix);
  const lockToken = crypto.randomUUID();
  const deadline = Date.now() + waitTimeoutMs;

  let acquired = false;
  while (Date.now() <= deadline) {
    const result = await redisClient.set(lockKey, lockToken, "PX", ttlMs, "NX");
    if (result === "OK") {
      acquired = true;
      break;
    }
    await sleep(pollIntervalMs);
  }

  if (!acquired) {
    throw new Error(
      `Timed out waiting for conversation lock (${restaurantId}:${customerId})`
    );
  }

  try {
    return await fn();
  } finally {
    try {
      await redisClient.eval(RELEASE_LOCK_LUA, 1, lockKey, lockToken);
    } catch {
      // Lock has a bounded TTL so it will self-expire even if Redis release fails
    }
  }
}
