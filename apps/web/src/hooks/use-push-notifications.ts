"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import {
  getPushPermissionState,
  isPushSupported,
  registerAppServiceWorker,
  requestAndSubscribePush,
  type PushPermissionState,
} from "@/lib/push";
import { toast } from "@/components/ui/sonner";

const emptySubscribe = () => () => {};

export function usePushNotifications() {
  const tPush = useTranslations("push");
  const browserPermission = React.useSyncExternalStore<PushPermissionState>(
    emptySubscribe,
    getPushPermissionState,
    () => "default"
  );
  const [overridePermission, setOverridePermission] =
    React.useState<PushPermissionState | null>(null);
  const [isSubscribing, setIsSubscribing] = React.useState(false);

  const permission = overridePermission ?? browserPermission;

  // Register PWA service worker passively (never asks for notification permission)
  React.useEffect(() => {
    if (typeof window !== "undefined" && "serviceWorker" in navigator) {
      void registerAppServiceWorker().catch(() => {
        // Ignore service worker registration errors in unsupported contexts
      });
    }
  }, []);

  const enablePush = React.useCallback(async () => {
    if (!isPushSupported()) {
      setOverridePermission("unsupported");
      return;
    }

    setIsSubscribing(true);
    try {
      const result = await requestAndSubscribePush();
      setOverridePermission(result.permission);

      if (result.subscribed) {
        toast.success(tPush("enabledToast"));
      } else if (result.reason === "missing_vapid_key") {
        toast.error(tPush("missingKeyToast"));
      } else if (result.reason === "denied") {
        toast.info(tPush("deniedToast"));
      }
    } catch {
      setOverridePermission(getPushPermissionState());
      toast.error(tPush("errorToast"));
    } finally {
      setIsSubscribing(false);
    }
  }, [tPush]);

  return {
    permission,
    isSubscribing,
    enablePush,
  };
}
