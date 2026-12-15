import { AsyncLocalStorage } from "node:async_hooks";
import type { Prisma } from "@prisma/client";
import { AppError } from "../utils/errors";

export interface TenantDbContext {
  restaurantId: string;
  tx?: Prisma.TransactionClient;
}

const tenantAls = new AsyncLocalStorage<TenantDbContext>();

/**
 * Runs an operation with `app.restaurant_id` bound in AsyncLocalStorage for PostgreSQL RLS.
 * Rejects any attempt to switch to a different tenant inside an active tenant context.
 */
export function runWithTenant<T>(restaurantId: string, fn: () => T): T {
  const normalized = restaurantId?.trim();
  if (!normalized) {
    throw AppError.forbidden("Tenant restaurant ID is required for database access");
  }

  const existing = tenantAls.getStore();
  if (existing) {
    if (existing.restaurantId !== normalized) {
      throw AppError.forbidden("Cross-tenant context switch is forbidden");
    }
    return fn();
  }

  return tenantAls.run({ restaurantId: normalized }, fn);
}

/**
 * Sets tenant context if none is active yet; if one is already active, validates it matches
 * or throws without overriding. Intended for worker/service entrypoints invoked both inside HTTP
 * requests and standalone tests.
 */
export function runWithTenantIfAbsent<T>(restaurantId: string, fn: () => T): T {
  return runWithTenant(restaurantId, fn);
}

/**
 * Binds an active interactive Prisma TransactionClient (which already executed `set_config`)
 * into AsyncLocalStorage so nested `prisma.*` calls reuse the same transaction & connection.
 */
export function runWithTenantTx<T>(
  restaurantId: string,
  tx: Prisma.TransactionClient,
  fn: () => T
): T {
  return tenantAls.run({ restaurantId, tx }, fn);
}

export function getTenantContext(): TenantDbContext | undefined {
  return tenantAls.getStore();
}
