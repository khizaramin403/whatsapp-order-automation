import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";

export type OrderFilter = "all" | "cod" | "online";

export interface UIState {
  sidebarOpen: boolean;
  soundOn: boolean;
  soundByUser: Record<string, boolean>;
  filter: OrderFilter;
  selectedOrderId: string | null;
  mobileOpen: boolean;
  toggleSidebar: () => void;
  setSidebarOpen: (open: boolean) => void;
  toggleSound: (userId?: string) => boolean;
  setSoundOn: (soundOn: boolean, userId?: string) => void;
  syncSoundForUser: (userId: string, fallbackSound?: boolean) => void;
  setFilter: (filter: OrderFilter) => void;
  setSelectedOrderId: (id: string | null) => void;
  setMobileOpen: (open: boolean) => void;
  toggleMobile: () => void;
}

export const useUI = create<UIState>()(
  persist(
    (set, get) => ({
      sidebarOpen: true,
      soundOn: true,
      soundByUser: {},
      filter: "all",
      selectedOrderId: null,
      mobileOpen: false,
      toggleSidebar: () => set((state) => ({ sidebarOpen: !state.sidebarOpen })),
      setSidebarOpen: (sidebarOpen) => set({ sidebarOpen }),
      toggleSound: (userId) => {
        const nextSound = !get().soundOn;
        set((state) => ({
          soundOn: nextSound,
          soundByUser: userId
            ? { ...state.soundByUser, [userId]: nextSound }
            : state.soundByUser,
        }));
        return nextSound;
      },
      setSoundOn: (soundOn, userId) =>
        set((state) => ({
          soundOn,
          soundByUser: userId
            ? { ...state.soundByUser, [userId]: soundOn }
            : state.soundByUser,
        })),
      syncSoundForUser: (userId, fallbackSound = true) =>
        set((state) => {
          const remembered = state.soundByUser[userId];
          const resolved = remembered !== undefined ? remembered : fallbackSound;
          return {
            soundOn: resolved,
            soundByUser:
              remembered !== undefined
                ? state.soundByUser
                : { ...state.soundByUser, [userId]: resolved },
          };
        }),
      setFilter: (filter) => set({ filter }),
      setSelectedOrderId: (selectedOrderId) => set({ selectedOrderId }),
      setMobileOpen: (mobileOpen) => set({ mobileOpen }),
      toggleMobile: () => set((state) => ({ mobileOpen: !state.mobileOpen })),
    }),
    {
      name: "ui-storage-v2",
      storage: createJSONStorage(() => (typeof window !== "undefined" ? localStorage : {
        getItem: () => null,
        setItem: () => null,
        removeItem: () => null,
      })),
      partialize: (state) => ({
        sidebarOpen: state.sidebarOpen,
        soundOn: state.soundOn,
        soundByUser: state.soundByUser,
      }),
      onRehydrateStorage: () => (state) => {
        // Ensure sidebar is expanded by default on desktop/laptop screens (>= 768px)
        if (state && typeof window !== "undefined" && window.innerWidth >= 768) {
          state.sidebarOpen = true;
        }
      },
    }
  )
);
