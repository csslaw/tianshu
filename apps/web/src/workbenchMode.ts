import { create } from "zustand";
import { persist } from "zustand/middleware";
import { createContext, useContext } from "react";

export type WorkbenchLayout = "classic" | "alma" | "go";

export function selectWorkbenchLayout(state: { alma: boolean; almaGo: boolean }): WorkbenchLayout {
  return state.almaGo ? "go" : state.alma ? "alma" : "classic";
}

export const AlmaLayoutContext = createContext<WorkbenchLayout>("classic");
export const useWorkbenchLayout = () => useContext(AlmaLayoutContext);
export const useAlmaLayout = () => useWorkbenchLayout() !== "classic";
export const useAlmaGo = () => useWorkbenchLayout() === "go";

export type WorkbenchMode = "custom" | "full" | "focus";
export function restoreWorkbenchPreferences(stored: unknown, defaultGo: boolean) {
  const state = stored as {
    mode?: unknown;
    resumeMode?: unknown;
    almaGo?: unknown;
    alma?: unknown;
    preferAlmaReader?: unknown;
  } | null;
  return {
    almaGo: typeof state?.almaGo === "boolean" ? state.almaGo : defaultGo,
    alma: state?.alma !== false,
    preferAlmaReader: state?.preferAlmaReader === true,
    mode: state?.mode === "full" || state?.mode === "focus" ? state.mode : "custom",
    resumeMode: state?.resumeMode === "full" ? "full" : "custom",
  } as const;
}

export const useWorkbenchMode = create<{
  mode: WorkbenchMode;
  alma: boolean;
  setAlma: (enabled: boolean) => void;
  almaGo: boolean;
  setAlmaGo: (enabled: boolean) => void;
  preferAlmaReader: boolean;
  setPreferAlmaReader: (enabled: boolean) => void;
  resumeMode: "custom" | "full";
  setMode: (mode: WorkbenchMode) => void;
}>()(
  persist(
    (set) => ({
      mode: "custom",
      alma: true,
      setAlma: (alma) => set({ alma, almaGo: false }),
      almaGo: import.meta.env?.VITE_TIANSHU_ALMA_GO_TRIAL === "1",
      setAlmaGo: (almaGo) => set({ almaGo }),
      preferAlmaReader: false,
      setPreferAlmaReader: (preferAlmaReader) => set({ preferAlmaReader }),
      resumeMode: "custom",
      setMode: (mode) =>
        set((state) => ({ mode, resumeMode: mode === "focus" ? state.resumeMode : mode })),
    }),
    {
      name: "t3code:workbench-mode:v1",
      partialize: ({ mode, resumeMode, alma, almaGo, preferAlmaReader }) => ({
        mode,
        resumeMode,
        alma,
        almaGo,
        preferAlmaReader,
      }),
      merge: (stored, current) => ({
        ...current,
        ...restoreWorkbenchPreferences(stored, current.almaGo),
      }),
    },
  ),
);
