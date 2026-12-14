"use client";

import { useLiveOrders } from "@/hooks/use-live-orders";

export function LiveOrdersProvider() {
  useLiveOrders();
  return null;
}
