import { create } from "zustand";
import { persist } from "zustand/middleware";
import { createContext, useContext } from "react";

export const AlmaLayoutContext = createContext(false);
export const useAlmaLayout = () => useContext(AlmaLayoutContext);

export type WorkbenchMode = "custom" | "full" | "focus";
export const useWorkbenchMode = create<{
  mode: WorkbenchMode;
  alma: boolean;
  setAlma: (enabled: boolean) => void;
  preferAlmaReader: boolean;
  setPreferAlmaReader: (enabled: boolean) => void;
  resumeMode: "custom" | "full";
  setMode: (mode: WorkbenchMode) => void;
}>()(
  persist(
    (set) => ({
      mode: "custom",
      alma: true,
      setAlma: (alma) => set({ alma }),
      preferAlmaReader: false,
      setPreferAlmaReader: (preferAlmaReader) => set({ preferAlmaReader }),
      resumeMode: "custom",
      setMode: (mode) =>
        set((state) => ({ mode, resumeMode: mode === "focus" ? state.resumeMode : mode })),
    }),
    {
      name: "t3code:workbench-mode:v1",
      partialize: ({ mode, resumeMode, alma, preferAlmaReader }) => ({
        mode,
        resumeMode,
        alma,
        preferAlmaReader,
      }),
      merge: (stored, current) => {
        const mode = (stored as { mode?: unknown } | null)?.mode;
        const resumeMode = (stored as { resumeMode?: unknown } | null)?.resumeMode;
        return {
          ...current,
          alma: (stored as { alma?: unknown } | null)?.alma !== false,
          preferAlmaReader:
            (stored as { preferAlmaReader?: unknown } | null)?.preferAlmaReader === true,
          mode: mode === "full" || mode === "focus" ? mode : "custom",
          resumeMode: resumeMode === "full" ? "full" : "custom",
        };
      },
    },
  ),
);
