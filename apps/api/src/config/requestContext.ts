import { AsyncLocalStorage } from "node:async_hooks";

export interface RequestLogContext {
  requestId?: string;
  restaurantId?: string;
  userId?: string;
  role?: string;
}

const requestContextAls = new AsyncLocalStorage<RequestLogContext>();

export function runWithLogContext<T>(ctx: RequestLogContext, fn: () => T): T {
  const existing = requestContextAls.getStore();
  const merged: RequestLogContext = {
    ...(existing ?? {}),
    ...Object.fromEntries(Object.entries(ctx).filter(([, v]) => v !== undefined)),
  };
  return requestContextAls.run(merged, fn);
}

export function setLogContextFields(patch: Partial<RequestLogContext>): void {
  const store = requestContextAls.getStore();
  if (!store) return;
  if (patch.requestId !== undefined) store.requestId = patch.requestId;
  if (patch.restaurantId !== undefined) store.restaurantId = patch.restaurantId;
  if (patch.userId !== undefined) store.userId = patch.userId;
  if (patch.role !== undefined) store.role = patch.role;
}

export function getLogContext(): RequestLogContext {
  return requestContextAls.getStore() ?? {};
}
