"use client";

import { subscribePush } from "@/lib/api";

export type PushPermissionState = "default" | "granted" | "denied" | "unsupported";

export function isPushSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window
  );
}

export function getPushPermissionState(): PushPermissionState {
  if (!isPushSupported()) {
    return "unsupported";
  }
  return Notification.permission;
}

export function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export async function registerAppServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (typeof window === "undefined" || !("serviceWorker" in navigator)) {
    return null;
  }
  return navigator.serviceWorker.register("/sw.js", { scope: "/" });
}

export interface RequestAndSubscribeResult {
  permission: PushPermissionState;
  subscribed: boolean;
  reason?: "unsupported" | "missing_vapid_key" | "denied";
}

/**
 * Requests notification permission (must be invoked from a user gesture),
 * subscribes via PushManager, and sends the subscription to POST /api/v1/push/subscribe.
 */
export async function requestAndSubscribePush(): Promise<RequestAndSubscribeResult> {
  if (!isPushSupported()) {
    return { permission: "unsupported", subscribed: false, reason: "unsupported" };
  }

  const vapidPublicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY?.trim();
  if (!vapidPublicKey) {
    return {
      permission: Notification.permission,
      subscribed: false,
      reason: "missing_vapid_key",
    };
  }

  const permission = await Notification.requestPermission();
  if (permission !== "granted") {
    return { permission, subscribed: false, reason: "denied" };
  }

  await registerAppServiceWorker();
  const registration = await navigator.serviceWorker.ready;

  let subscription = await registration.pushManager.getSubscription();
  if (!subscription) {
    const applicationServerKey = urlBase64ToUint8Array(vapidPublicKey);
    subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: applicationServerKey.buffer as ArrayBuffer,
    });
  }

  const json = subscription.toJSON();
  const endpoint = subscription.endpoint;
  const p256dh = json.keys?.p256dh;
  const auth = json.keys?.auth;

  if (!endpoint || !p256dh || !auth) {
    throw new Error("Browser returned an incomplete push subscription");
  }

  await subscribePush({
    endpoint,
    keys: { p256dh, auth },
    push_enabled: true,
  });

  return { permission: "granted", subscribed: true };
}
