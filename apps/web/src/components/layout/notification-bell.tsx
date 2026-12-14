"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Bell, ClipboardList, Image as ImageIcon, RefreshCw, Smartphone } from "lucide-react";
import type { OrderStatus } from "@app/shared";

import { useAuth } from "@/stores/auth.store";
import { useUI } from "@/stores/ui.store";
import { useLiveStore, type LiveNotificationItem } from "@/stores/live.store";
import { usePushNotifications } from "@/hooks/use-push-notifications";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

function formatRelativeTime(
  isoTimestamp: string,
  nowMs: number,
  tCard: (key: string, values?: Record<string, string | number>) => string
): string {
  const diffMinutes = Math.max(
    0,
    Math.floor((nowMs - new Date(isoTimestamp).getTime()) / 60_000)
  );
  if (diffMinutes < 1) {
    return tCard("justNow");
  }
  if (diffMinutes < 60) {
    return tCard("minutesAgo", { minutes: diffMinutes });
  }
  const diffHours = Math.floor(diffMinutes / 60);
  return tCard("hoursAgo", { hours: diffHours });
}

function getOrderStatusLabel(
  status: OrderStatus,
  tCols: (key: string) => string,
  tLive: (key: string) => string
): string {
  switch (status) {
    case "PENDING":
      return tCols("new");
    case "ACCEPTED":
      return tCols("accepted");
    case "PREPARING":
      return tCols("preparing");
    case "READY":
      return tCols("ready");
    case "OUT_FOR_DELIVERY":
      return tCols("outForDelivery");
    case "DELIVERED":
    case "COMPLETED":
      return tCols("delivered");
    case "REJECTED":
      return tLive("statuses.rejected");
    case "CANCELLED":
      return tLive("statuses.cancelled");
    default:
      return status;
  }
}

function EventTypeIcon({ type }: { type: LiveNotificationItem["type"] }) {
  if (type === "order.created") {
    return (
      <span className="h-7 w-7 rounded-full bg-[#F4ECDC] text-[#7D6228] flex items-center justify-center shrink-0">
        <ClipboardList className="h-3.5 w-3.5" strokeWidth={1.75} />
      </span>
    );
  }
  if (type === "payment_proof.received") {
    return (
      <span className="h-7 w-7 rounded-full bg-[#E6F2EC] text-[#1F5C42] flex items-center justify-center shrink-0">
        <ImageIcon className="h-3.5 w-3.5" strokeWidth={1.75} />
      </span>
    );
  }
  return (
    <span className="h-7 w-7 rounded-full bg-[#E3EDF5] text-[#1F4C73] flex items-center justify-center shrink-0">
      <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.75} />
    </span>
  );
}

export function NotificationBell() {
  const router = useRouter();
  const tTopbar = useTranslations("topbar");
  const tLive = useTranslations("live");
  const tCard = useTranslations("orders.card");
  const tCols = useTranslations("orders.columns");
  const tPush = useTranslations("push");
  const { permission, isSubscribing, enablePush } = usePushNotifications();

  // Narrow Zustand selectors (PERFORMANCE.md)
  const notifications = useLiveStore((s) => s.notifications);
  const unreadCount = useLiveStore((s) => s.unreadCount);
  const markAllRead = useLiveStore((s) => s.markAllRead);
  const setSelectedOrderId = useUI((s) => s.setSelectedOrderId);
  const userRole = useAuth((s) => s.user?.role);

  const [open, setOpen] = React.useState(false);
  const [nowMs, setNowMs] = React.useState(() => Date.now());

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (nextOpen) {
      setNowMs(Date.now());
      if (unreadCount > 0) {
        markAllRead();
      }
    }
  };

  const handleItemClick = (item: LiveNotificationItem) => {
    setOpen(false);

    if (userRole === "chef") {
      if (typeof window !== "undefined" && !window.location.pathname.startsWith("/kitchen")) {
        router.push("/kitchen");
      }
      return;
    }

    if (userRole === "rider") {
      if (typeof window !== "undefined" && !window.location.pathname.startsWith("/delivery")) {
        router.push("/delivery");
      }
      return;
    }

    setSelectedOrderId(item.orderId);
    if (typeof window !== "undefined" && !window.location.pathname.startsWith("/orders")) {
      router.push(`/orders?order=${encodeURIComponent(item.orderId)}`);
    }
  };

  const renderMessage = (item: LiveNotificationItem): string => {
    const orderNum = String(item.orderNumber);
    if (item.type === "order.created") {
      return tLive("bell.orderCreated", { number: orderNum });
    }
    if (item.type === "payment_proof.received") {
      return tLive("bell.paymentProofReceived", { number: orderNum });
    }
    return tLive("bell.statusChanged", {
      number: orderNum,
      status: getOrderStatusLabel(item.status, tCols, tLive),
    });
  };

  return (
    <DropdownMenu open={open} onOpenChange={handleOpenChange}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className={cn(
            "h-9 w-9 rounded-[8px] flex items-center justify-center text-[#5F6C79] hover:text-[#10202D] hover:bg-[#F2F4F6] transition-colors cursor-pointer relative",
            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#10202D] focus-visible:ring-offset-2"
          )}
          title={tTopbar("notifications")}
          aria-label={
            unreadCount > 0
              ? tLive("bell.unreadAria", { count: unreadCount })
              : tTopbar("notifications")
          }
        >
          <Bell className="h-5 w-5" strokeWidth={1.75} />
          {unreadCount > 0 && (
            <span
              className="absolute top-1.5 end-1.5 h-2 w-2 rounded-full bg-[#C7A667]"
              aria-hidden="true"
            />
          )}
        </button>
      </DropdownMenuTrigger>

      <DropdownMenuContent
        align="end"
        side="bottom"
        sideOffset={8}
        className="w-80 max-w-[calc(100vw-2rem)] p-0 overflow-hidden bg-white border border-[#E2E5E9] rounded-[12px] shadow-[0_8px_24px_rgba(16,32,45,0.12)]"
      >
        <DropdownMenuLabel className="px-4 py-3 flex items-center justify-between border-b border-[#E2E5E9]">
          <span className="text-sm font-semibold text-[#10202D]">
            {tTopbar("notifications")}
          </span>
          <span className="text-xs font-normal text-[#5F6C79]">
            {tLive("bell.sessionCount", { count: notifications.length })}
          </span>
        </DropdownMenuLabel>

        {notifications.length === 0 ? (
          <div className="px-4 py-8 text-center">
            <Bell className="h-6 w-6 text-[#A9B4BE] mx-auto mb-2" strokeWidth={1.5} />
            <p className="text-sm font-medium text-[#10202D]">{tLive("bell.emptyTitle")}</p>
            <p className="text-xs text-[#5F6C79] mt-0.5">{tLive("bell.emptyDesc")}</p>
          </div>
        ) : (
          <div className="max-h-80 overflow-y-auto divide-y divide-[#E2E5E9]">
            {notifications.map((item) => (
              <DropdownMenuItem
                key={item.id}
                onSelect={() => handleItemClick(item)}
                className="px-3.5 py-2.5 flex items-start gap-3 rounded-none cursor-pointer focus:bg-[#F2F4F6] text-start"
              >
                <EventTypeIcon type={item.type} />
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-medium text-[#10202D] leading-snug">
                    {renderMessage(item)}
                  </p>
                  <p className="text-[11px] text-[#5F6C79] mt-0.5">
                    {formatRelativeTime(item.timestamp, nowMs, tCard)}
                  </p>
                </div>
              </DropdownMenuItem>
            ))}
          </div>
        )}

        {notifications.length > 0 && <DropdownMenuSeparator className="m-0" />}

        {(userRole === "owner" || userRole === "manager") && (
          <div className="px-3.5 py-2.5 bg-[#F7F7F7] border-t border-[#E2E5E9] space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-[11px] text-[#4A5865]">
                <span>{tPush("statusLabel")}:</span>
                <Badge
                  variant={
                    permission === "granted"
                      ? "success"
                      : permission === "denied"
                      ? "danger"
                      : "neutral"
                  }
                >
                  {tPush(`states.${permission}`)}
                </Badge>
              </div>

              {permission !== "unsupported" && permission !== "denied" && (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={isSubscribing}
                  onClick={() => void enablePush()}
                  className="h-7 px-2.5 text-[11px]"
                >
                  {isSubscribing ? (
                    <>
                      <Spinner className="h-3 w-3 me-1" />
                      <span>{tPush("enabling")}</span>
                    </>
                  ) : (
                    <span>
                      {permission === "granted" ? tPush("syncButton") : tPush("enableButton")}
                    </span>
                  )}
                </Button>
              )}
            </div>

            {permission === "denied" && (
              <p className="text-[11px] text-[#8E2A22] leading-snug">{tPush("blockedHelp")}</p>
            )}

            <p className="text-[11px] text-[#5F6C79] flex items-start gap-1.5 leading-snug">
              <Smartphone className="h-3 w-3 shrink-0 mt-0.5" strokeWidth={1.75} />
              <span>{tPush("iphoneNote")}</span>
            </p>
          </div>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
