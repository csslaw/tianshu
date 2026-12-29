import { createFileRoute } from "@tanstack/react-router";
import { NativeConversation } from "../herdr/NativeConversation";

export const Route = createFileRoute("/_chat/chat/$machine/$session")({
  validateSearch: ({ nativeProject }: Record<string, unknown>): { nativeProject?: string } =>
    typeof nativeProject === "string" && nativeProject.trim()
      ? { nativeProject: nativeProject.trim() }
      : {},
  component: NativeConversation,
});
