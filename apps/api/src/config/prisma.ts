import { Prisma, PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { env } from "./env";
import { getTenantContext, runWithTenantTx } from "./tenantContext";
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

const appPool = new pg.Pool({
  connectionString: env.DATABASE_URL,
  max: connectionLimit,
});
const appAdapter = new PrismaPg(appPool);
const baseAppPrisma = new PrismaClient({
  adapter: appAdapter,
  transactionOptions: {
    maxWait: 10_000,
    timeout: 15_000,
  },
});

const migrateUrl = env.DATABASE_MIGRATE_URL ?? env.DATABASE_URL;
const systemPool =
  migrateUrl === env.DATABASE_URL
    ? appPool
    : new pg.Pool({
        connectionString: migrateUrl,
        max: Math.max(2, Math.min(connectionLimit, 5)),
      });
const systemAdapter = migrateUrl === env.DATABASE_URL ? appAdapter : new PrismaPg(systemPool);

/**
 * Dedicated privileged Prisma client for migrations, seeding, super_admin, pre-tenant auth,
 * webhook phone_number_id lookup, and cross-tenant scheduled jobs.
 * Never use in tenant-scoped request paths.
 */
export const systemPrisma = new PrismaClient({ adapter: systemAdapter });

/**
 * Explicit wrapper marking intentional cross-tenant or pre-tenant database work.
 */
export async function withCrossTenantSystemDb<T>(
  fn: (db: PrismaClient) => Promise<T>
): Promise<T> {
  return fn(systemPrisma);
}

type DynamicDelegate = Record<string, (args: unknown) => Promise<unknown>>;

function invokeOnTx(
  tx: Prisma.TransactionClient,
  model: string,
  operation: string,
  args: unknown
): Promise<unknown> {
  const delegateKey = model.charAt(0).toLowerCase() + model.slice(1);
  // Dynamic model dispatch required inside Prisma $allOperations extension
  const delegate = (tx as unknown as Record<string, DynamicDelegate>)[delegateKey];
  if (!delegate || typeof delegate[operation] !== "function") {
    throw new Error(`Unsupported Prisma operation '${model}.${operation}' inside tenant tx`);
  }
  return delegate[operation](args);
}

function runRawOnTx(
  tx: Prisma.TransactionClient,
  operation: "$queryRaw" | "$executeRaw" | "$queryRawUnsafe" | "$executeRawUnsafe",
  args: unknown
): Promise<unknown> {
  if (operation === "$queryRaw") {
    return tx.$queryRaw(args as Prisma.Sql);
  }
  if (operation === "$executeRaw") {
    return tx.$executeRaw(args as Prisma.Sql);
  }
  const unsafeArgs = args as [string, ...unknown[]];
  if (operation === "$queryRawUnsafe") {
    return tx.$queryRawUnsafe(...unsafeArgs);
  }
  return tx.$executeRawUnsafe(...unsafeArgs);
}

async function runWithTenantContext<T>(
  fallback: () => Promise<T>,
  onTx: (tx: Prisma.TransactionClient) => Promise<T>
): Promise<T> {
  const ctx = getTenantContext();
  if (!ctx) {
    // Fail closed: run without setting app.restaurant_id so Postgres RLS returns no rows / blocks writes
    return fallback();
  }
  if (ctx.tx) {
    return onTx(ctx.tx);
  }
  return baseAppPrisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.restaurant_id', ${ctx.restaurantId}, true)`;
    return runWithTenantTx(ctx.restaurantId, tx, () => onTx(tx));
  });
}

const extendedAppPrisma = baseAppPrisma.$extends({
  query: {
    $allModels: {
      async $allOperations({ model, operation, args, query }) {
        return runWithTenantContext(
          () => query(args),
          (tx) => invokeOnTx(tx, model, operation, args)
        );
      },
    },
    async $queryRaw({ args, query }) {
      return runWithTenantContext(
        () => query(args),
        (tx) => runRawOnTx(tx, "$queryRaw", args)
      );
    },
    async $executeRaw({ args, query }) {
      return runWithTenantContext(
        () => query(args),
        (tx) => runRawOnTx(tx, "$executeRaw", args)
      );
    },
    async $queryRawUnsafe({ args, query }) {
      return runWithTenantContext(
        () => query(args),
        (tx) => runRawOnTx(tx, "$queryRawUnsafe", args)
      );
    },
    async $executeRawUnsafe({ args, query }) {
      return runWithTenantContext(
        () => query(args),
        (tx) => runRawOnTx(tx, "$executeRawUnsafe", args)
      );
    },
  },
});

const prismaProxy = new Proxy(extendedAppPrisma, {
  get(target, prop, receiver) {
    if (prop === "$transaction") {
      return (arg: unknown, options?: unknown) => {
        const ctx = getTenantContext();
        if (typeof arg === "function") {
          const fn = arg as (tx: Prisma.TransactionClient) => Promise<unknown>;
          if (ctx?.tx) {
            return fn(ctx.tx);
          }
          if (ctx?.restaurantId) {
            return baseAppPrisma.$transaction(
              async (tx) => {
                await tx.$executeRaw`SELECT set_config('app.restaurant_id', ${ctx.restaurantId}, true)`;
                return runWithTenantTx(ctx.restaurantId, tx, () => fn(tx));
              },
              options as Parameters<PrismaClient["$transaction"]>[1]
            );
          }
          return baseAppPrisma.$transaction(
            fn,
            options as Parameters<PrismaClient["$transaction"]>[1]
          );
        }

        return baseAppPrisma.$transaction(
          arg as Prisma.PrismaPromise<unknown>[],
          options as Parameters<PrismaClient["$transaction"]>[1]
        );
      };
    }

    return Reflect.get(target, prop, receiver);
  },
});

/**
 * Primary tenant-enforced Prisma client (connects as non-owner app role).
 * Applies `set_config('app.restaurant_id', ..., true)` per transaction when tenant context is active,
 * and fails closed under PostgreSQL RLS when no tenant context is set.
 */
export const prisma: PrismaClient = prismaProxy as unknown as PrismaClient;

export async function pingDatabase(timeoutMs = 1500): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      appPool.query("SELECT 1"),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("PostgreSQL health check timeout")), timeoutMs);
      }),
    ]);
    return true;
  } catch {
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function closePrisma(): Promise<void> {
  try {
    await baseAppPrisma.$disconnect();
    await systemPrisma.$disconnect();
    if (systemPool !== appPool) {
      await Promise.all([appPool.end(), systemPool.end()]);
    } else {
      await appPool.end();
    }
    logger.info("Prisma Client and PostgreSQL connection pool closed cleanly.");
  } catch (err) {
    logger.error({ err }, "Error closing Prisma/PostgreSQL connections");
  }
}
