import { HERDR_AGENT_KINDS, ProviderDriverKind, type HerdrAgent } from "@t3tools/contracts";
import { SquareTerminalIcon } from "lucide-react";
import { ClaudeAI, OpenAI } from "../components/Icons";
import { ProviderInstanceIcon } from "../components/chat/ProviderInstanceIcon";
import { cn } from "../lib/utils";

const AGENT_NAMES: Record<HerdrAgent, string> = {
  claude: "Claude Code",
  codex: "Codex",
  agy: "Antigravity",
  grok: "Grok",
  opencode: "OpenCode",
  pi: "Pi",
  omp: "Oh My Pi",
  amp: "Amp",
  devin: "Devin",
  hermes: "Hermes",
};

const HERDR_AGENT_SET = new Set<string>(HERDR_AGENT_KINDS);

export function isHerdrAgent(value: string | undefined): value is HerdrAgent {
  return value !== undefined && HERDR_AGENT_SET.has(value);
}

export function agentName(agent: HerdrAgent): string {
  return AGENT_NAMES[agent];
}

const LOGO_AGENTS = new Set<HerdrAgent>(["claude", "codex", "agy", "grok", "opencode", "pi"]);

/** The remaining agents share one terminal glyph, so an icon alone does not identify them. */
export function hasAgentLogo(agent: HerdrAgent): boolean {
  return LOGO_AGENTS.has(agent);
}

export function HerdrAgentIcon({ agent, className }: { agent: HerdrAgent; className?: string }) {
  if (agent === "claude") return <ClaudeAI className={cn("size-4 shrink-0", className)} />;
  if (agent === "codex") return <OpenAI className={cn("size-4 shrink-0", className)} />;
  if (hasAgentLogo(agent)) {
    return (
      <ProviderInstanceIcon
        driverKind={ProviderDriverKind.make(agent)}
        displayName={AGENT_NAMES[agent]}
        size="compact"
        className={cn("shrink-0", className)}
        {...(className ? { iconClassName: className } : {})}
      />
    );
  }
  return <SquareTerminalIcon className={cn("size-4 shrink-0 text-muted-foreground", className)} />;
}
