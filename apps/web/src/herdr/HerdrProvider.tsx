import { useAtomValue } from "@effect/atom-react";
import { createHerdrSnapshotCommand } from "@t3tools/client-runtime/state/herdr";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  isHerdrError,
  type HerdrError,
  type HerdrSnapshotInput,
  type HerdrTarget,
  type HerdrSnapshot,
  type HerdrTerminal,
  type EnvironmentId,
} from "@t3tools/contracts";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";

import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import {
  useEnvironments,
  usePrimaryEnvironmentId,
  type EnvironmentPresentation,
} from "../state/environments";

const command = createHerdrSnapshotCommand(connectionAtomRuntime);

type Issue = HerdrError["reason"] | "permission" | "disconnected";
interface Observation {
  snapshot: HerdrSnapshot | null;
  target: HerdrTarget | null;
  issue: Issue | null;
}

const Context = createContext<{
  environment: EnvironmentPresentation;
  environments: EnvironmentPresentation[];
  changeEnvironment: (id: EnvironmentId) => void;
  snapshot: HerdrSnapshot | null;
  issue: Issue | null;
  selected: HerdrTerminal | null;
  target: HerdrTarget | null;
  select: (terminal: HerdrTerminal | null) => void;
  output: HerdrSnapshot["output"];
  includeFinished: boolean;
  showFinished: (show: boolean) => void;
  refresh: () => void;
} | null>(null);

export function useHerdr() {
  return useContext(Context);
}

export function HerdrProvider({ active, children }: { active: boolean; children: ReactNode }) {
  if (!active) return children;
  return <ConnectedHerdr>{children}</ConnectedHerdr>;
}

function ConnectedHerdr({ children }: { children: ReactNode }) {
  const primary = usePrimaryEnvironmentId();
  const { environments } = useEnvironments();
  const [chosen, changeEnvironment] = useState<EnvironmentId | null>(null);
  const environment =
    environments.find((item) => item.environmentId === (chosen ?? primary)) ?? environments[0];
  if (!environment) return children;
  return (
    <Observer
      key={environment.environmentId}
      environment={environment}
      environments={environments}
      changeEnvironment={changeEnvironment}
    >
      {children}
    </Observer>
  );
}

interface ObserverProps {
  environment: EnvironmentPresentation;
  environments: EnvironmentPresentation[];
  changeEnvironment: (id: EnvironmentId) => void;
  children: ReactNode;
}

function Observer(props: ObserverProps) {
  const permitted = useAtomValue(command.permissionAtom(props.environment.environmentId));
  return (
    <ObservationSession key={permitted ? "allowed" : "denied"} permitted={permitted} {...props} />
  );
}

function ObservationSession({
  environment,
  environments,
  changeEnvironment,
  children,
  permitted,
}: ObserverProps & { permitted: boolean }) {
  const { environmentId } = environment;
  const [input, setInput] = useState<HerdrSnapshotInput>({ target: null, includeFinished: false });
  const [result, setResult] = useState<Observation | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- one in-flight observation per visible Herdr view, cancelled on target, connection or permission change.
  useEffect(() => {
    if (!permitted) return;
    const { target } = input;
    let timer: number | undefined;
    let current: AbortController | undefined;
    const observe = async () => {
      if (document.hidden) return;
      const controller = new AbortController();
      current = controller;
      const reply = await runAtomCommand(
        appAtomRegistry,
        command,
        { environmentId, input },
        { signal: controller.signal, reportDefect: false, reportFailure: false },
      );
      if (controller.signal.aborted) return;
      if (reply._tag === "Success") {
        setResult({ snapshot: reply.value, issue: null, target });
      } else {
        const error = squashAtomCommandFailure(reply);
        setResult({
          snapshot: null,
          target,
          issue: isHerdrError(error) ? error.reason : "disconnected",
        });
      }
      timer = window.setTimeout(observe, reply._tag === "Failure" ? 8_000 : target ? 2_000 : 5_000);
    };
    const stop = () => {
      current?.abort();
      window.clearTimeout(timer);
    };
    const visibility = () => {
      stop();
      if (!document.hidden) void observe();
    };
    void observe();
    document.addEventListener("visibilitychange", visibility);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [environmentId, permitted, input]);

  const { target, includeFinished } = input;
  const snapshot = permitted ? (result?.snapshot ?? null) : null;
  const selected =
    target && snapshot?.coreId === target.coreId
      ? (snapshot.terminals.find(
          (row) => row.address === target.address && row.createdAt === target.createdAt,
        ) ?? null)
      : null;
  const select = (row: HerdrTerminal | null) => {
    setInput({
      ...input,
      target:
        row && snapshot
          ? { coreId: snapshot.coreId, address: row.address, createdAt: row.createdAt }
          : null,
    });
  };
  return (
    <Context
      value={{
        environment,
        environments,
        changeEnvironment,
        snapshot,
        issue: !permitted ? "permission" : (result?.issue ?? null),
        target,
        selected,
        select,
        includeFinished,
        showFinished: (show) => {
          setInput({
            target: !show && selected?.status === "finished" ? null : target,
            includeFinished: show,
          });
        },
        output: selected && result?.target === target ? (snapshot?.output ?? null) : null,
        refresh: () => setInput({ ...input }),
      }}
    >
      {children}
    </Context>
  );
}
