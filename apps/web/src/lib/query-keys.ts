import type { GetOrdersParams } from "./api/types";

function normalizeOrderFilters(filters?: GetOrdersParams): GetOrdersParams {
  if (!filters) return {};
  const clean: GetOrdersParams = {};
  if (filters.status !== undefined) clean.status = filters.status;
  if (filters.payment !== undefined && filters.payment !== "all") {
    clean.payment = filters.payment;
  }
  if (filters.date !== undefined) clean.date = filters.date;
  if (filters.page !== undefined) clean.page = filters.page;
  if (filters.pageSize !== undefined) clean.pageSize = filters.pageSize;
  return clean;
}

export const queryKeys = {
  orders: {
    all: ["orders"] as const,
    lists: () => [...queryKeys.orders.all, "list"] as const,
    list: (filters?: GetOrdersParams) =>
      [...queryKeys.orders.lists(), normalizeOrderFilters(filters)] as const,
    details: () => [...queryKeys.orders.all, "detail"] as const,
    detail: (id: string) => [...queryKeys.orders.details(), id] as const,
  },
  menu: {
    all: ["menu"] as const,
  },
  team: {
    all: ["team"] as const,
  },
  settings: {
    all: ["settings"] as const,
  },
  analytics: {
    all: ["analytics"] as const,
    summary: (range: "today" | "7d" | "30d" = "today") =>
      [...queryKeys.analytics.all, "summary", range] as const,
  },
};
