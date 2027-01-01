import { create } from "zustand";
import type { EnvironmentId, HerdrSnapshot, HerdrTerminal } from "@t3tools/contracts";
import { useProjects } from "../state/entities";
import { useHerdr } from "./HerdrProvider";
import { deriveNativeChatRows, type NativeChatRow } from "./nativeSidebar.logic";

export interface HerdrChatSurface {
  readonly environmentId: EnvironmentId;
  readonly snapshot: HerdrSnapshot;
  readonly titles: ReadonlyMap<string, string>;
  readonly selectedAddress: string | null;
  readonly outputText: string | null;
  readonly select: (terminal: HerdrTerminal) => void;
}

export const useHerdrChatSurfaceStore = create<{
  surface: HerdrChatSurface | null;
  setSurface: (surface: HerdrChatSurface | null) => void;
}>((set) => ({
  surface: null,
  setSurface: (surface) => set({ surface }),
}));

function useNativeChatSurface(): HerdrChatSurface | null {
  const context = useHerdr();
  const stored = useHerdrChatSurfaceStore((state) => state.surface);
  if (context?.chat && context.snapshot) {
    return {
      environmentId: context.environment.environmentId,
      snapshot: context.snapshot,
      titles: context.titles,
      selectedAddress: context.selected?.address ?? null,
      outputText: context.output?.text ?? null,
      select: context.select,
    };
  }
  return stored;
}

export function useNativeChatRows(): {
  readonly rows: readonly NativeChatRow[];
  readonly environmentId: EnvironmentId | null;
  readonly selectedAddress: string | null;
  readonly select: ((terminal: HerdrTerminal) => void) | null;
} {
  const surface = useNativeChatSurface();
  const projects = useProjects();
  if (!surface) {
    return {
      rows: [],
      environmentId: null,
      selectedAddress: null,
      select: null,
    };
  }
  const rows = deriveNativeChatRows({
    snapshot: surface.snapshot,
    titles: surface.titles,
    projects,
    environmentId: surface.environmentId,
    selectedAddress: surface.selectedAddress,
    outputText: surface.outputText,
  });
  return {
    rows,
    environmentId: surface.environmentId,
    selectedAddress: surface.selectedAddress,
    select: surface.select,
  };
}
