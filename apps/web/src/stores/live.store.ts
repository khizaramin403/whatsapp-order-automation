import { create } from "zustand";
import type { OrderStatus, PaymentStatus } from "@app/shared";

export type LiveConnectionStatus = "connected" | "reconnecting";

export type LiveNotificationType =
  | "order.created"
  | "order.updated"
  | "payment_proof.received";

export interface LiveNotificationItem {
  id: string;
  type: LiveNotificationType;
  orderId: string;
  orderNumber: string | number;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  timestamp: string;
  read: boolean;
}

const MAX_NOTIFICATIONS = 20;

export interface LiveState {
  connectionStatus: LiveConnectionStatus;
  notifications: LiveNotificationItem[];
  unreadCount: number;
  audioBlocked: boolean;
  setConnectionStatus: (status: LiveConnectionStatus) => void;
  pushNotification: (item: Omit<LiveNotificationItem, "read">) => void;
  markAllRead: () => void;
  setAudioBlocked: (blocked: boolean) => void;
  resetLiveState: () => void;
}

export const useLiveStore = create<LiveState>()((set) => ({
  connectionStatus: "reconnecting",
  notifications: [],
  unreadCount: 0,
  audioBlocked: false,
  setConnectionStatus: (connectionStatus) => set({ connectionStatus }),
  pushNotification: (item) =>
    set((state) => {
      const nextList: LiveNotificationItem[] = [
        { ...item, read: false },
        ...state.notifications,
      ].slice(0, MAX_NOTIFICATIONS);
      return {
        notifications: nextList,
        unreadCount: nextList.reduce((acc, n) => (n.read ? acc : acc + 1), 0),
      };
    }),
  markAllRead: () =>
    set((state) => ({
      notifications: state.notifications.map((n) => (n.read ? n : { ...n, read: true })),
      unreadCount: 0,
    })),
  setAudioBlocked: (audioBlocked) => set({ audioBlocked }),
  resetLiveState: () =>
    set({
      connectionStatus: "reconnecting",
      notifications: [],
      unreadCount: 0,
      audioBlocked: false,
    }),
}));
