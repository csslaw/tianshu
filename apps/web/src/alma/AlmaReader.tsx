import { useGT, useLocale } from "gt-react";
import { type ReactNode, useEffect, useEffectEvent, useRef, useState } from "react";

import { Button } from "../components/ui/button";
import { toastManager } from "../components/ui/toast";
import type { TimelineEntry } from "../session-logic";
import { readingRows } from "./reader.logic";
import { readerAssets } from "./readerAssets";
import { readerFrame } from "./readerFrame";

export interface ReadingOptions {
  bottom: number;
  dark: boolean;
  onClose: () => void;
}

type Entries = ReadonlyArray<TimelineEntry>;

export function AlmaReadingSurface({
  reader,
  entries,
  threadKey,
  children,
}: {
  reader: ReadingOptions | undefined;
  entries: Entries;
  threadKey: string;
  children: ReactNode;
}) {
  return (
    <>
      <div className="contents" inert={reader ? true : undefined}>
        {children}
      </div>
      {reader ? <AlmaReader key={threadKey} {...reader} entries={entries} /> : null}
    </>
  );
}

function AlmaReader({ entries, bottom, dark, onClose }: ReadingOptions & { entries: Entries }) {
  const gt = useGT();
  const language = useLocale();
  const rows = readingRows(entries);
  const reading = JSON.stringify({ rows, language });
  const count = rows.length;
  const { ref, theme } = useAlmaFrame({ reading, dark, count, onClose });

  return (
    <section
      aria-label={gt("Alma reader")}
      className="absolute inset-x-0 top-0 z-10 flex min-h-0 flex-col bg-background"
      style={{ bottom }}
      data-testid="alma-reader"
    >
      <div className="flex w-full max-w-(--chat-content-max-width) shrink-0 flex-wrap items-center gap-3 self-center px-4 py-1 text-xs text-muted-foreground">
        <span className="mr-auto" role="status">
          {count === 0
            ? gt("No text messages to display.")
            : theme === null
              ? gt("Loading…")
              : gt("Alma · {count} recent text messages", { count })}
        </span>
        {readerAssets && (
          <a href={readerAssets.notices} download="Alma-notices.txt" className="hover:underline">
            {gt("Third-party notices")}
          </a>
        )}
        <Button size="sm" variant="outline" onClick={onClose}>
          {gt("Return to full timeline")}
        </Button>
      </div>
      {/* Electron suspends MyGo's first animation frame in a hidden iframe. */}
      <iframe
        ref={ref}
        title={gt("Alma reader")}
        className="min-h-0 w-full max-w-(--chat-content-max-width) flex-1 self-center border-0 bg-background"
        inert={theme === null}
        sandbox="allow-scripts"
        data-ready={theme !== null}
        data-scheme={theme ?? undefined}
      />
    </section>
  );
}

function useAlmaFrame({
  dark,
  reading,
  count,
  onClose,
}: {
  dark: boolean;
  reading: string;
  count: number;
  onClose: () => void;
}) {
  const gt = useGT();
  const ref = useRef<HTMLIFrameElement>(null);
  const close = useEffectEvent(onClose);
  const unavailable = useEffectEvent(() => {
    toastManager.add({ type: "error", title: gt("Unable to open the Alma reader.") });
    onClose();
  });
  const port = useRef<MessagePort | null>(null);
  const currentTheme = useEffectEvent(() => dark);
  const [result, setResult] = useState<{
    reading: string;
    theme: "light" | "dark";
  } | null>(null);
  const theme = result?.reading === reading ? result.theme : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- MyGo watches data-mygo-theme inside its opaque frame.
  useEffect(() => {
    port.current?.postMessage(dark);
  }, [dark]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- transfers the current thread snapshot to its own sandbox and tears down the frame on navigation.
  useEffect(() => {
    const frame = ref.current;
    const assets = readerAssets;
    if (!frame || !assets || count === 0) return;
    const controller = new AbortController();
    const { signal } = controller;
    const channel = new MessageChannel();
    const failed = () => {
      if (!signal.aborted) unavailable();
      controller.abort();
    };
    const timeout = window.setTimeout(failed, 30_000);
    const init = async () => {
      const [runtime, response] = await Promise.all([
        assets.runtime(),
        fetch(assets.bundle, { signal }),
      ]);
      if (!response.ok) throw new Error("Alma reader unavailable");
      const binary = await response.arrayBuffer();
      if (signal.aborted) return;
      channel.port1.onmessage = (event) => {
        if (signal.aborted) return;
        if (event.data === "close") return close();
        window.clearTimeout(timeout);
        if (event.data?.count !== count || typeof event.data.dark !== "boolean") return failed();
        setResult({ reading, theme: event.data.dark ? "dark" : "light" });
      };
      frame.addEventListener(
        "load",
        () => {
          if (signal.aborted || !frame.contentWindow) return;
          frame.contentWindow.postMessage("alma:init", "*", [channel.port2]);
          port.current = channel.port1;
          channel.port1.postMessage({ binary, reading, dark: currentTheme() }, [binary]);
        },
        { once: true, signal },
      );
      frame.srcdoc = readerFrame(runtime);
    };
    void init().catch(failed);
    return () => {
      window.clearTimeout(timeout);
      controller.abort();
      port.current = null;
      channel.port1.close();
      channel.port2.close();
      frame.removeAttribute("srcdoc");
    };
  }, [reading, count]);
  return { ref, theme };
}
