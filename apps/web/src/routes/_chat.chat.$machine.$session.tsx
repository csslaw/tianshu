import { createFileRoute } from "@tanstack/react-router";
import { NativeConversation } from "../herdr/NativeConversation";

export const Route = createFileRoute("/_chat/chat/$machine/$session")({
  component: NativeConversation,
});
