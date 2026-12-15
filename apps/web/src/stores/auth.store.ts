import * as Sentry from "@sentry/nextjs";
import { create } from "zustand";
import type { Role, SupportedLanguage } from "@app/shared";
import { useUI } from "./ui.store";

export type UserRole = Role;

export interface UserProfile {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  language: SupportedLanguage;
  avatar_key?: string | null;
  must_change_password?: boolean;
  restaurantId: string | null;
  restaurant?: {
    id: string;
    name: string;
    sound_notifications?: boolean;
  } | null;
}

export interface AuthState {
  // In-memory only (never stored in localStorage as per PERFORMANCE.md and Section 10.3)
  accessToken: string | null;
  user: UserProfile | null;
  isInitialized: boolean;
  setAuth: (token: string, user: UserProfile) => void;
  setAccessToken: (token: string | null) => void;
  setUserLanguage: (language: SupportedLanguage) => void;
  setMustChangePassword: (mustChange: boolean) => void;
  setInitialized: (initialized: boolean) => void;
  clearAuth: () => void;
}

export const useAuth = create<AuthState>()((set) => ({
  accessToken: null,
  user: null,
  isInitialized: false,
  setAuth: (accessToken, user) => {
    useUI.getState().syncSoundForUser(user.id, user.restaurant?.sound_notifications ?? true);
    if (process.env.NEXT_PUBLIC_SENTRY_DSN) {
      Sentry.setTag("restaurantId", user.restaurantId ?? "system");
      Sentry.setTag("role", user.role);
      Sentry.setUser({ id: user.id });
    }
    set({ accessToken, user, isInitialized: true });
  },
  setAccessToken: (accessToken) => set({ accessToken }),
  setUserLanguage: (language) =>
    set((state) => ({
      user: state.user ? { ...state.user, language } : null,
    })),
  setMustChangePassword: (must_change_password) =>
    set((state) => ({
      user: state.user ? { ...state.user, must_change_password } : null,
    })),
  setInitialized: (isInitialized) => set({ isInitialized }),
  clearAuth: () => {
    if (process.env.NEXT_PUBLIC_SENTRY_DSN) {
      Sentry.setUser(null);
    }
    set({ accessToken: null, user: null, isInitialized: true });
  },
}));
