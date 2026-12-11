import type { ConnectionOptions } from "bullmq";
import { env } from "../config/env";

/**
 * Build BullMQ Redis connection options from REDIS_URL.
 * BullMQ requires maxRetriesPerRequest: null on worker blocking connections.
 */
export function getBullMqConnectionOptions(): ConnectionOptions {
  const parsed = new URL(env.REDIS_URL);
  const dbPath = parsed.pathname.replace("/", "");

  return {
    host: parsed.hostname || "localhost",
    port: parsed.port ? Number(parsed.port) : 6379,
    username: parsed.username ? decodeURIComponent(parsed.username) : undefined,
    password: parsed.password ? decodeURIComponent(parsed.password) : undefined,
    db: dbPath ? Number(dbPath) : undefined,
    tls: parsed.protocol === "rediss:" ? {} : undefined,
    maxRetriesPerRequest: null,
  };
}
