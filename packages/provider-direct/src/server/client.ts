import type {
  ModelSelection,
  ProviderApprovalDecision,
  ProviderUserInputAnswers,
  RuntimeMode,
  ServerProvider,
} from "@t3tools/contracts";
import type * as Schema from "effect/Schema";

export interface DirectModel {
  readonly id: string;
  readonly label: string;
  readonly isDefault?: boolean;
  readonly efforts?: readonly string[];
  readonly defaultEffort?: string;
  readonly contextWindow?: number;
}
export interface DirectCatalog {
  readonly models: readonly DirectModel[];
  readonly skills?: ServerProvider["skills"];
  readonly version?: string;
  readonly modes?: readonly { id: string; label: string; isDefault?: boolean }[];
}

export interface DirectEntry {
  readonly sessionId: string;
  readonly previousIds?: readonly string[];
  readonly title: string;
  readonly cwd: string;
  readonly model?: string;
  readonly updatedAt?: string;
}
export interface DirectFile {
  readonly name: string;
  readonly mime: string;
  readonly bytes: Uint8Array;
  readonly path?: string;
}
export interface DirectMessage {
  readonly id: string;
  readonly text: string;
  readonly files: readonly DirectFile[];
  readonly selection: ModelSelection;
}

export type DirectEvent =
  | { kind: "bound"; id: string }
  | { kind: "started"; id: string }
  | { kind: "assistant" | "reasoning"; id: string; text: string; partial?: boolean }
  | {
      kind: "tool";
      id: string;
      name: string;
      input?: unknown;
      output?: string;
      status: "running" | "failed" | "completed";
    }
  | { kind: "context"; used: number; window?: number }
  | { kind: "notice"; text: string }
  | {
      kind: "approval";
      id: string;
      title: string;
      description: string;
      options: readonly {
        id: string;
        label: string;
        action: "accept" | "decline" | "acceptForSession";
      }[];
    }
  | {
      kind: "question";
      id: string;
      questions: readonly {
        id: string;
        question: string;
        required?: boolean;
        allowCustomAnswer?: boolean;
        options: readonly { label: string; description: string }[];
      }[];
    }
  | { kind: "settled"; id: string }
  | { kind: "end"; status: "completed" | "interrupted" | "failed"; reason?: string };
export interface HistoricalLine {
  readonly id: string;
  readonly role: "user" | "assistant" | "reasoning";
  readonly text: string;
  readonly at?: string;
}
export interface NativeTurn {
  readonly tools?: { readonly url: string; readonly authorization: string };
  readonly cwd: string;
  readonly message: DirectMessage;
  readonly sessionId?: string;
  readonly resume?: boolean;
  readonly runtimeMode?: RuntimeMode;
  readonly outputSchema?: Record<string, Schema.Json>;
  readonly emit: (event: DirectEvent) => void;
  readonly signal: AbortSignal;
}
export interface DirectClient {
  readonly canonicalSessionId?: (id: string, signal: AbortSignal) => Promise<string>;
  readonly catalog: (signal: AbortSignal) => Promise<DirectCatalog>;
  readonly list: (cwd: string, signal: AbortSignal) => Promise<readonly DirectEntry[]>;
  readonly usage?: (signal: AbortSignal) => Promise<ServerProvider["usageLimits"]>;
  readonly history: (
    id: string,
    cwd: string,
    signal: AbortSignal,
  ) => Promise<readonly HistoricalLine[]>;
  readonly run: (turn: NativeTurn) => Promise<void>;
  readonly interrupt: (signal: AbortSignal) => Promise<void>;
  readonly steer?: (message: DirectMessage, signal: AbortSignal) => Promise<void>;
  readonly answer?: (
    id: string,
    decision: ProviderApprovalDecision | undefined,
    answers: ProviderUserInputAnswers | undefined,
    signal: AbortSignal,
  ) => Promise<void>;
  readonly next?: (signal: AbortSignal) => Promise<readonly DirectEvent[]>;
  readonly dispose?: () => void;
}
