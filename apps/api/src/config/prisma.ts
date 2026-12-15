import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { env } from "./env";
import { logger } from "../utils/logger";

export const DEFAULT_DB_CONNECTION_LIMIT = 10;

/**
 * Parses `connection_limit` from DATABASE_URL (Prisma convention) or DB_CONNECTION_LIMIT env override.
 * Defaults to 10 (clamped between 1 and 100) so `pg.Pool` honors Prisma's pool size setting.
 */
export function parseConnectionLimit(
  databaseUrl: string,
  envOverride?: string
): number {
  const rawOverride = envOverride?.trim();
  if (rawOverride) {
    const parsedOverride = Number.parseInt(rawOverride, 10);
    if (Number.isInteger(parsedOverride) && parsedOverride >= 1) {
      return Math.min(parsedOverride, 100);
    }
  }

  try {
    const url = new URL(databaseUrl);
    const param = url.searchParams.get("connection_limit");
    if (param) {
      const parsed = Number.parseInt(param, 10);
      if (Number.isInteger(parsed) && parsed >= 1) {
        return Math.min(parsed, 100);
      }
    }
  } catch {
    // Ignore malformed URLs and fall back to default
  }

  return DEFAULT_DB_CONNECTION_LIMIT;
}

const connectionLimit = parseConnectionLimit(
  env.DATABASE_URL,
  process.env.DB_CONNECTION_LIMIT
);

const pool = new pg.Pool({
  connectionString: env.DATABASE_URL,
  max: connectionLimit,
});
const adapter = new PrismaPg(pool);

export const prisma = new PrismaClient({ adapter });

export async function closePrisma(): Promise<void> {
  try {
    await prisma.$disconnect();
    await pool.end();
    logger.info("Prisma Client and PostgreSQL connection pool closed cleanly.");
  } catch (err) {
    logger.error({ err }, "Error closing Prisma/PostgreSQL connections");
  }
}
