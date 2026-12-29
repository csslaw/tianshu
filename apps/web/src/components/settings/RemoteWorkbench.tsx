import { useAtomValue } from "@effect/atom-react";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  type EnvironmentId,
  type ProviderInstanceConfig,
  type RemoteWorkbenchState,
  type RemoteWorkbenchRequest,
} from "@t3tools/contracts";
import { useGT, useLocale } from "gt-react";
import { useState } from "react";
import { serverEnvironment } from "../../state/server";
import { AgentInstallTerminal } from "../onboarding/AgentInstallTerminal";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogPanel,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Button } from "../ui/button";

const driver = ProviderDriverKind.make("fastctx");
type Account = RemoteWorkbenchState["accounts"][number];

interface Props {
  environmentId: EnvironmentId;
  instances: Readonly<Record<string, ProviderInstanceConfig>>;
  persist: (id: ProviderInstanceId, config: ProviderInstanceConfig) => Promise<boolean>;
  selected?: (id: ProviderInstanceId) => void;
  refresh: () => void;
}

export function RemoteWorkbench({ environmentId, instances, persist, selected, refresh }: Props) {
  const gt = useGT();
  const language = useLocale().startsWith("zh") ? "zh" : "en";
  const bridge = window.desktopBridge?.remoteWorkbench;
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<RemoteWorkbenchState | null>(null);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [terminal, setTerminal] = useState(false);
  if (!bridge) return null;
  const existing = Object.entries(instances).filter(([, item]) => item.driver === driver);
  const connect = async (a: Account, machine?: string) => {
    const matched = existing.find(([, item]) => {
      const c = item.config;
      if (!c || typeof c !== "object") return false;
      return (
        "account" in c &&
        c.account === a.account &&
        "hub" in c &&
        c.hub === a.hub &&
        ("machine" in c ? c.machine : undefined) === machine
      );
    });
    let key = matched?.[0] ?? "fastctx";
    if (!matched) {
      for (let i = 2; instances[key]; i++) key = "fastctx-" + i;
    }
    const id = ProviderInstanceId.make(key);
    setPending(true);
    try {
      const saved = await persist(id, {
        ...matched?.[1],
        driver,
        enabled: true,
        config: { account: a.account, hub: a.hub, ...(machine ? { machine } : {}) },
      });
      if (saved) {
        selected?.(id);
        refresh();
        setOpen(false);
      } else {
        setFailed(true);
      }
    } catch {
      setFailed(true);
    }
    setPending(false);
  };
  const request = async (input: RemoteWorkbenchRequest) => {
    setPending(true);
    setFailed(false);
    try {
      const result = await bridge(input);
      setState(result);
      if (input.action === "login" && result.status === "ready") {
        const targets = result.accounts.filter((a) => a.account === input.account && a.online);
        const target = targets[0];
        if (target && targets.length === 1 && target.machines.length <= 1)
          await connect(target, target.machines[0]);
      }
      if (input.action === "logout") refresh();
    } catch {
      setFailed(true);
    }
    setPending(false);
  };
  const warning = failed
    ? gt("Connection failed.")
    : state?.status === "refused"
      ? gt("Check the address, account and password.")
      : state?.status === "incompatible"
        ? gt("Update the desktop client to connect.")
        : state?.status === "offline" || state?.status === "unavailable"
          ? gt("The remote client could not start.")
          : null;
  return (
    <>
      <Button
        size="xs"
        variant="outline"
        data-testid="remote-workbench"
        onClick={() => {
          setOpen(true);
          setTerminal(false);
          void request({ action: "status" });
        }}
      >
        <img src="/agents/fastctx.png" className="size-4 rounded" alt="" />
        {gt("Remote Claude Code")}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className={terminal ? "sm:max-w-4xl" : "sm:max-w-md"}>
          <DialogHeader>
            <DialogTitle>{gt("Remote Claude Code")}</DialogTitle>
            <DialogDescription>
              {gt("Use a remote machine and continue its conversations here.")}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            {terminal && config && state?.terminal ? (
              <AgentInstallTerminal
                session={{
                  environmentId,
                  driver: "fastctx",
                  cwd: config.cwd,
                  keybindings: config.keybindings,
                  // A PTY shares stdin's nonblocking flag with stdout. The TUI needs a separate writer.
                  command:
                    state.terminal === "windows"
                      ? `$env:FASTCTX_HOME=$env:TIANSHU_WORKBENCH_DIR; $env:FASTCTX_LANG="${language}"; & $env:TIANSHU_WORKBENCH_BINARY ui\r`
                      : `FASTCTX_HOME="$TIANSHU_WORKBENCH_DIR" FASTCTX_LANG=${language} "$TIANSHU_WORKBENCH_BINARY" ui > /dev/tty\r`,
                }}
                onClose={() => {
                  setTerminal(false);
                  void request({ action: "status" });
                  refresh();
                }}
                onCommandFinished={refresh}
              />
            ) : (
              <div className="grid gap-4">
                {state?.accounts.map((a) => (
                  <div
                    key={a.hub + "/" + a.account}
                    className="grid gap-2 rounded-xl border border-border px-3 py-2"
                  >
                    <div className="flex items-center gap-2 text-sm">
                      <span className="min-w-0 flex-1 truncate font-medium">
                        {a.account} · {a.hub}
                      </span>
                      {a.online ? null : (
                        <span className="text-xs text-muted-foreground">{gt("Offline")}</span>
                      )}
                      <Button
                        size="xs"
                        variant="ghost-muted"
                        disabled={pending}
                        onClick={() =>
                          void request({ action: "logout", account: a.account, hub: a.hub })
                        }
                      >
                        {gt("Sign out")}
                      </Button>
                    </div>
                    {a.online &&
                      (a.machines.length ? a.machines : [undefined]).map((machine) => (
                        <Button
                          key={machine ?? "default"}
                          variant="outline"
                          size="sm"
                          disabled={pending}
                          onClick={() => void connect(a, machine)}
                        >
                          {machine ? gt("Connect to {machine}", { machine }) : gt("Connect")}
                        </Button>
                      ))}
                  </div>
                ))}
                {warning ? (
                  <div role="alert" className="text-sm text-destructive">
                    {warning}
                  </div>
                ) : null}
                {pending ? (
                  <div role="status" className="text-sm text-muted-foreground">
                    {gt("Connecting…")}
                  </div>
                ) : null}
                {state && state.status !== "unavailable" && state.status !== "incompatible" ? (
                  <details open={!state.accounts.length}>
                    <summary className="cursor-pointer text-sm font-medium">
                      {state.accounts.length ? gt("Add account") : gt("Sign in")}
                    </summary>
                    <form
                      className="mt-3 grid gap-3"
                      onSubmit={(e) => {
                        e.preventDefault();
                        const form = e.currentTarget;
                        const data = new FormData(form);
                        const input = {
                          action: "login" as const,
                          account: String(data.get("account") ?? "").trim(),
                          address: String(data.get("address") ?? "").trim(),
                          password: String(data.get("password") ?? ""),
                        };
                        const password = form.elements.namedItem("password");
                        if (password instanceof HTMLInputElement) password.value = "";
                        void request(input);
                      }}
                    >
                      <label className="grid gap-1.5 text-xs">
                        {gt("Hub address")}
                        <Input
                          required
                          autoCapitalize="none"
                          autoCorrect="off"
                          spellCheck={false}
                          name="address"
                          placeholder="host:7443"
                          defaultValue={state.address}
                        />
                      </label>
                      <label className="grid gap-1.5 text-xs">
                        {gt("Account")}
                        <Input required autoComplete="username" name="account" />
                      </label>
                      <label className="grid gap-1.5 text-xs">
                        {gt("Password")}
                        <Input
                          required
                          type="password"
                          autoComplete="current-password"
                          name="password"
                        />
                      </label>
                      <Button type="submit" size="sm" disabled={pending}>
                        {gt("Sign in")}
                      </Button>
                    </form>
                  </details>
                ) : null}
                <div className="flex items-center justify-between gap-2">
                  <Button
                    size="xs"
                    variant="ghost-muted"
                    disabled={pending}
                    onClick={() => void request({ action: "status" })}
                  >
                    {gt("Refresh")}
                  </Button>
                  {state?.terminal && config ? (
                    <Button
                      variant="ghost-muted"
                      size="xs"
                      disabled={pending}
                      onClick={() => setTerminal(true)}
                    >
                      {gt("Open full workbench")}
                    </Button>
                  ) : null}
                </div>
              </div>
            )}
          </DialogPanel>
        </DialogContent>
      </Dialog>
    </>
  );
}
