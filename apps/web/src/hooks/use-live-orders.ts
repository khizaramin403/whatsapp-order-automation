"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { fetchEventSource } from "@microsoft/fetch-event-source";
import type { Order, OrderStatus, PaymentStatus } from "@app/shared";

import { useAuth } from "@/stores/auth.store";
import { useUI } from "@/stores/ui.store";
import { useLiveStore, type LiveNotificationType } from "@/stores/live.store";
import { refreshAccessToken, type PaginatedResponse, type RawOrder } from "@/lib/api";
import { queryKeys } from "@/lib/query-keys";
import {
  getRoleLiveAlertKind,
  isLiveNotificationRelevantForRole,
  upsertOrderInQueryCache,
} from "@/lib/live-orders-cache";
import { playOrderChime, unlockAudio } from "@/lib/audio";
import { toast } from "@/components/ui/sonner";

const MAX_BACKOFF_MS = 30_000;
const BASE_BACKOFF_MS = 1_000;

interface SseEventPayload {
  type: LiveNotificationType;
  orderId: string;
  restaurantId: string;
  status: OrderStatus;
  previousStatus?: OrderStatus;
  paymentStatus: PaymentStatus;
  timestamp: string;
  order: RawOrder;
}

class AuthExpiredError extends Error {
  constructor() {
    super("SSE access token expired");
    this.name = "AuthExpiredError";
  }
}

class FatalSseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FatalSseError";
  }
}

function getEventsStreamUrl(): string {
  const apiUrl = process.env.NEXT_PUBLIC_API_URL?.replace(/\/$/, "");
  // Connect directly to NEXT_PUBLIC_API_URL so Next.js /api rewrite does not buffer or time out SSE
  return apiUrl ? `${apiUrl}/api/v1/events` : "/api/v1/events";
}

function computeBackoffDelay(attempt: number): number {
  const exponential = Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * Math.pow(2, attempt));
  const jitter = Math.floor(Math.random() * 250);
  return Math.min(MAX_BACKOFF_MS, exponential + jitter);
}

function waitAbortable(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      resolve();
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Opens and maintains the authenticated SSE stream for live order updates.
 * Starts after login, stops on logout, refreshes on auth_expired / 401,
 * updates TanStack Query cache via setQueryData, and notifies owners/managers.
 */
export function useLiveOrders(): void {
  const router = useRouter();
  const queryClient = useQueryClient();
  const tLive = useTranslations("live");
  const tKitchen = useTranslations("kitchen");

  const accessToken = useAuth((s) => s.accessToken);
  const userId = useAuth((s) => s.user?.id);
  const userRole = useAuth((s) => s.user?.role);

  const setConnectionStatus = useLiveStore((s) => s.setConnectionStatus);
  const pushNotification = useLiveStore((s) => s.pushNotification);
  const setAudioBlocked = useLiveStore((s) => s.setAudioBlocked);
  const resetLiveState = useLiveStore((s) => s.resetLiveState);

  const audioHintShownRef = React.useRef(false);
  const hasConnectedOnceRef = React.useRef(false);
  const eventCounterRef = React.useRef(0);

  // Unlock browser Web Audio API on first user click or key press
  React.useEffect(() => {
    if (!accessToken || typeof window === "undefined") return;

    const handleFirstInteraction = async () => {
      const unlocked = await unlockAudio();
      if (unlocked) {
        setAudioBlocked(false);
        audioHintShownRef.current = false;
      }
    };

    window.addEventListener("pointerdown", handleFirstInteraction, { capture: true, passive: true });
    window.addEventListener("keydown", handleFirstInteraction, { capture: true, passive: true });

    return () => {
      window.removeEventListener("pointerdown", handleFirstInteraction, { capture: true });
      window.removeEventListener("keydown", handleFirstInteraction, { capture: true });
    };
  }, [accessToken, setAudioBlocked]);

  React.useEffect(() => {
    if (!accessToken || !userId || !userRole || userRole === "super_admin") {
      hasConnectedOnceRef.current = false;
      resetLiveState();
      return;
    }

    const lifecycleController = new AbortController();
    let disposed = false;
    let attempt = 0;
    let currentToken: string = accessToken;

    const connectLoop = async () => {
      while (!disposed && !lifecycleController.signal.aborted) {
        const attemptController = new AbortController();
        const onLifecycleAbort = () => attemptController.abort();
        lifecycleController.signal.addEventListener("abort", onLifecycleAbort, { once: true });

        let authExpiredInStream = false;

        try {
          await fetchEventSource(getEventsStreamUrl(), {
            method: "GET",
            headers: {
              Authorization: `Bearer ${currentToken}`,
              Accept: "text/event-stream",
            },
            signal: attemptController.signal,
            openWhenHidden: true,
            async onopen(response) {
              if (response.ok) {
                const contentType = response.headers.get("content-type") ?? "";
                if (!contentType.includes("text/event-stream")) {
                  throw new FatalSseError("Unexpected response content type for SSE stream");
                }

                attempt = 0;
                setConnectionStatus("connected");

                // On reconnect after a drop, invalidate orders once to catch missed updates
                if (hasConnectedOnceRef.current) {
                  void queryClient.invalidateQueries({ queryKey: queryKeys.orders.all });
                }
                hasConnectedOnceRef.current = true;
                return;
              }

              if (response.status === 401) {
                throw new AuthExpiredError();
              }

              if (response.status >= 400 && response.status < 500 && response.status !== 429) {
                throw new FatalSseError(`SSE connection rejected (${response.status})`);
              }

              throw new Error(`SSE server error (${response.status})`);
            },
            onmessage(ev) {
              if (ev.event === "auth_expired") {
                authExpiredInStream = true;
                attemptController.abort();
                return;
              }

              if (
                ev.event !== "order.created" &&
                ev.event !== "order.updated" &&
                ev.event !== "payment_proof.received"
              ) {
                return;
              }

              let payload: SseEventPayload;
              try {
                payload = JSON.parse(ev.data) as SseEventPayload;
              } catch {
                return;
              }

              if (!payload?.order) return;

              const detailCached = queryClient.getQueryData<Order>(
                queryKeys.orders.detail(payload.orderId)
              );
              const cachedListOrder = queryClient
                .getQueriesData<PaginatedResponse<Order>>({ queryKey: queryKeys.orders.lists() })
                .flatMap(([, list]) => list?.data ?? [])
                .find((item) => item.id === payload.orderId);
              const previousStatus =
                payload.previousStatus ?? detailCached?.status ?? cachedListOrder?.status ?? null;

              const normalizedOrder = upsertOrderInQueryCache(queryClient, payload.order);
              if (
                !isLiveNotificationRelevantForRole({
                  role: userRole,
                  eventType: payload.type,
                  order: normalizedOrder,
                })
              ) {
                return;
              }

              const eventId = `${payload.type}-${payload.orderId}-${payload.timestamp}-${++eventCounterRef.current}`;

              pushNotification({
                id: eventId,
                type: payload.type,
                orderId: normalizedOrder.id,
                orderNumber: normalizedOrder.number,
                status: normalizedOrder.status,
                paymentStatus: normalizedOrder.payment_status,
                timestamp: payload.timestamp || new Date().toISOString(),
              });

              const alertKind = getRoleLiveAlertKind({
                role: userRole,
                eventType: payload.type,
                order: normalizedOrder,
                previousStatus,
              });

              if (!alertKind) {
                return;
              }

              if (alertKind === "owner_new_order") {
                toast(tLive("newOrderToast", { number: String(normalizedOrder.number) }), {
                  description: normalizedOrder.customer?.name
                    ? tLive("newOrderFrom", { customer: normalizedOrder.customer.name })
                    : undefined,
                  action: {
                    label: tLive("viewOrder"),
                    onClick: () => {
                      useUI.getState().setSelectedOrderId(normalizedOrder.id);
                      if (
                        typeof window !== "undefined" &&
                        !window.location.pathname.startsWith("/orders")
                      ) {
                        router.push(`/orders?order=${encodeURIComponent(normalizedOrder.id)}`);
                      }
                    },
                  },
                });
              } else if (alertKind === "kitchen_accepted") {
                const orderTypeLabel =
                  normalizedOrder.type === "dine_in" ? tKitchen("dineIn") : tKitchen("delivery");
                toast(tLive("kitchenOrderToast", { number: String(normalizedOrder.number) }), {
                  description: tLive("kitchenOrderDesc", {
                    count: normalizedOrder.items?.length ?? 0,
                    type: orderTypeLabel,
                  }),
                  action: {
                    label: tLive("viewOrder"),
                    onClick: () => {
                      if (
                        typeof window !== "undefined" &&
                        !window.location.pathname.startsWith("/kitchen")
                      ) {
                        router.push("/kitchen");
                      }
                    },
                  },
                });
              } else if (alertKind === "delivery_ready") {
                toast(tLive("deliveryReadyToast", { number: String(normalizedOrder.number) }), {
                  description: normalizedOrder.address
                    ? tLive("deliveryReadyDesc", { address: normalizedOrder.address })
                    : undefined,
                  action: {
                    label: tLive("viewOrder"),
                    onClick: () => {
                      if (
                        typeof window !== "undefined" &&
                        !window.location.pathname.startsWith("/delivery")
                      ) {
                        router.push("/delivery");
                      }
                    },
                  },
                });
              }

              if (useUI.getState().soundOn) {
                void playOrderChime().then((result) => {
                  if (result.blocked) {
                    setAudioBlocked(true);
                    if (!audioHintShownRef.current) {
                      audioHintShownRef.current = true;
                      toast.info(tLive("soundBlockedHint"));
                    }
                  } else if (result.played) {
                    setAudioBlocked(false);
                  }
                });
              }
            },
            onclose() {
              if (authExpiredInStream) {
                throw new AuthExpiredError();
              }
              throw new Error("SSE stream closed unexpectedly");
            },
            onerror(err) {
              // Rethrow so fetchEventSource stops its internal retry and our loop handles refresh/backoff
              throw err;
            },
          });
        } catch (err) {
          if (disposed || lifecycleController.signal.aborted) {
            break;
          }

          setConnectionStatus("reconnecting");

          if (err instanceof AuthExpiredError || authExpiredInStream) {
            const refreshed = await refreshAccessToken({ redirectOnFail: true });
            if (!refreshed || disposed || lifecycleController.signal.aborted) {
              break;
            }
            currentToken = refreshed;
            attempt = 0;
            continue;
          }

          if (err instanceof FatalSseError) {
            break;
          }

          const delayMs = computeBackoffDelay(attempt);
          attempt += 1;
          await waitAbortable(delayMs, lifecycleController.signal);
        } finally {
          lifecycleController.signal.removeEventListener("abort", onLifecycleAbort);
        }
      }
    };

    void connectLoop();

    return () => {
      disposed = true;
      lifecycleController.abort();
    };
  }, [
    accessToken,
    userId,
    userRole,
    queryClient,
    router,
    tLive,
    tKitchen,
    setConnectionStatus,
    pushNotification,
    setAudioBlocked,
    resetLiveState,
  ]);
}
