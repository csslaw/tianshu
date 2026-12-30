import { useGT } from "gt-react";
import { ArrowUpIcon, LoaderCircleIcon, PaperclipIcon, XIcon, FileIcon } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { randomUUID } from "~/lib/utils";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../components/ui/tooltip";
import { getProviderAttachmentLimitError, type HerdrSlashCommand } from "@t3tools/contracts";
import { formatAttachmentSize } from "@t3tools/client-runtime/state/attachments";
import { prepareAttachmentFile } from "../components/chat/uploadAttachmentFile";
import { useHerdr } from "./HerdrProvider";
import { Button } from "../components/ui/button";
import { Textarea } from "../components/ui/textarea";

export function NativeMessageBox({
  text,
  filesKey,
  onChange,
  onSend,
  busy,
  disabled,
  action,
  placeholder,
  commands,
  children,
}: {
  text: string;
  filesKey: string;
  onChange: (text: string) => void;
  onSend: () => void;
  busy: boolean;
  disabled: boolean;
  action: string;
  placeholder: string;
  commands?: readonly HerdrSlashCommand[];
  children?: ReactNode;
}) {
  const gt = useGT();
  const state = useHerdr();
  const chooser = useRef<HTMLInputElement>(null);
  const [error, setError] = useState(false);
  const [over, drag] = useState(false);
  const [slashDismissed, setSlashDismissed] = useState<string | null>(null);
  const [slashIndex, setSlashIndex] = useState(0);
  const files = state?.files.get(filesKey) ?? [];
  const canAttach = state?.canAttach;
  const slashQuery = /^\/([\w:.-]*)$/.exec(text)?.[1];
  const filteredCommands =
    slashQuery !== undefined && commands?.length && slashDismissed !== text
      ? commands
          .filter((cmd) => {
            if (!slashQuery) return true;
            const q = slashQuery.toLowerCase();
            return cmd.name.toLowerCase().includes(q) || cmd.description.toLowerCase().includes(q);
          })
          .slice(0, 12)
      : [];
  const activeSlashIndex =
    filteredCommands.length > 0 ? Math.min(slashIndex, filteredCommands.length - 1) : 0;
  const selectCommand = (cmd: HerdrSlashCommand) => {
    setSlashDismissed(null);
    setSlashIndex(0);
    onChange(`/${cmd.name} `);
  };
  const add = (picked: FileList) => {
    if (!picked.length || !state?.canAttach || busy) return;
    const combined = [...files, ...Array.from(picked, (file) => ({ id: randomUUID(), file }))];
    const checked = combined.map(({ file }) => prepareAttachmentFile(file));
    const sizes = checked.flatMap((c) =>
      c.ok
        ? [
            {
              type: c.prepared.kind,
              mimeType: c.prepared.mimeType,
              sizeBytes: c.prepared.file.size,
            },
          ]
        : [],
    );
    if (checked.some((c) => !c.ok) || getProviderAttachmentLimitError(sizes)) {
      setError(true);
      return;
    }
    setError(false);
    state.setFiles(filesKey, combined);
  };
  const invalid = /[\x00-\x09\x0b-\x1f\x7f-\x9f]/u.test(text);
  const locked = disabled || busy || invalid || (!text.trim() && !files.length);
  return (
    <div
      data-native-message=""
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes("Files")) {
          event.preventDefault();
          event.stopPropagation();
          if (canAttach && !busy) drag(true);
        }
      }}
      onDragLeave={(event) => {
        if (
          !(event.relatedTarget instanceof Node) ||
          !event.currentTarget.contains(event.relatedTarget)
        )
          drag(false);
      }}
      onDrop={(event) => {
        drag(false);
        if (event.dataTransfer.files.length) {
          event.preventDefault();
          event.stopPropagation();
          add(event.dataTransfer.files);
        }
      }}
      data-chat-composer-form=""
      className="relative z-10 flex min-w-0 flex-col gap-1 px-3 py-2"
    >
      {over && (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-xl border border-dashed border-primary bg-background/90 text-sm">
          {gt("Drop files here")}
        </div>
      )}
      {files.length > 0 && (
        <div
          className="flex max-h-32 flex-wrap gap-1 overflow-y-auto"
          data-testid="native-attachments"
        >
          {files.map(({ file, id }) => (
            <div
              key={id}
              className="flex min-w-0 max-w-full items-center gap-1 rounded-lg border border-border/80 bg-muted/40 px-2 py-1 text-xs"
            >
              <FileIcon className="size-3.5 shrink-0 text-muted-foreground" />
              <Tooltip>
                <TooltipTrigger render={<span className="max-w-48 truncate" />}>
                  {file.name}
                </TooltipTrigger>
                <TooltipPopup>{file.name}</TooltipPopup>
              </Tooltip>
              <span className="shrink-0 text-2xs text-muted-foreground">
                {formatAttachmentSize(file.size)}
              </span>
              <Button
                type="button"
                size="icon-xs"
                variant="ghost-muted"
                disabled={busy}
                aria-label={gt("Remove {name}", { name: file.name })}
                onClick={() => {
                  state?.setFiles(
                    filesKey,
                    files.filter((entry) => entry.id !== id),
                  );
                  setError(false);
                }}
              >
                <XIcon />
              </Button>
            </div>
          ))}
        </div>
      )}
      {error && (
        <div role="alert" className="text-xs text-destructive">
          {gt(
            "Check the file type and size. Images can be up to 10 MiB and other files up to 50 MiB.",
          )}
        </div>
      )}
      <div data-chat-composer-body="" className="relative min-w-0 text-sm">
        {filteredCommands.length > 0 && (
          <div
            data-testid="native-slash-menu"
            role="listbox"
            className="absolute right-0 bottom-full left-0 z-30 mb-1 max-h-60 overflow-y-auto rounded-xl border border-border bg-popover p-1 shadow-lg"
          >
            {filteredCommands.map((cmd, idx) => (
              <button
                key={`${cmd.source}:${cmd.name}`}
                type="button"
                role="option"
                aria-selected={idx === activeSlashIndex}
                data-testid={"native-slash-" + cmd.name}
                onMouseEnter={() => setSlashIndex(idx)}
                onClick={() => selectCommand(cmd)}
                className={
                  "flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs " +
                  (idx === activeSlashIndex
                    ? "bg-accent text-accent-foreground"
                    : "hover:bg-accent/50")
                }
              >
                <span className="shrink-0 font-mono font-medium">/{cmd.name}</span>
                {cmd.hint ? (
                  <span className="shrink-0 font-mono text-2xs text-muted-foreground">
                    {cmd.hint}
                  </span>
                ) : null}
                <span className="min-w-0 flex-1 truncate text-muted-foreground">
                  {cmd.description}
                </span>
                <span className="shrink-0 rounded bg-muted px-1 py-0.5 text-3xs text-muted-foreground">
                  {cmd.source === "builtin"
                    ? gt("Built-in")
                    : cmd.source === "skill"
                      ? gt("Skill")
                      : gt("Command")}
                </span>
              </button>
            ))}
          </div>
        )}
        <Textarea
          unstyled
          rows={2}
          maxLength={16384}
          value={text}
          aria-label={action}
          readOnly={busy}
          onPaste={(event) => {
            if (event.clipboardData.files.length && canAttach) {
              event.preventDefault();
              event.stopPropagation();
              add(event.clipboardData.files);
            }
          }}
          data-testid="native-text"
          placeholder={placeholder}
          onChange={(event) => {
            setSlashDismissed(null);
            setSlashIndex(0);
            onChange(event.target.value);
          }}
          onKeyDown={(event) => {
            if (filteredCommands.length > 0 && !event.nativeEvent.isComposing) {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                setSlashIndex((i) => (i + 1) % filteredCommands.length);
                return;
              }
              if (event.key === "ArrowUp") {
                event.preventDefault();
                setSlashIndex((i) => (i - 1 + filteredCommands.length) % filteredCommands.length);
                return;
              }
              if (event.key === "Tab" || event.key === "Enter") {
                const picked = filteredCommands[activeSlashIndex];
                if (picked) {
                  event.preventDefault();
                  selectCommand(picked);
                  return;
                }
              }
              if (event.key === "Escape") {
                event.preventDefault();
                setSlashDismissed(text);
                return;
              }
            }
            if (
              event.nativeEvent.isComposing ||
              event.keyCode === 229 ||
              event.key !== "Enter" ||
              event.shiftKey ||
              event.altKey
            )
              return;
            event.preventDefault();
            if (!locked) onSend();
          }}
        />
      </div>
      {invalid ? (
        <div role="alert" className="text-xs text-destructive">
          {gt("Remove tabs or control characters before sending.")}
        </div>
      ) : null}
      <div
        data-chat-composer-footer=""
        className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs"
      >
        {canAttach && (
          <>
            <input
              type="file"
              multiple
              ref={chooser}
              data-testid="native-file"
              className="hidden"
              onChange={(event) => {
                if (event.currentTarget.files) add(event.currentTarget.files);
                event.currentTarget.value = "";
              }}
            />
            <Button
              type="button"
              size="icon-sm"
              variant="ghost-muted"
              aria-label={gt("Attach files")}
              title={gt("Attach files")}
              disabled={busy}
              onClick={() => chooser.current?.click()}
            >
              <PaperclipIcon />
            </Button>
          </>
        )}
        {children}
        <div className="ml-auto shrink-0">
          <Button
            type="button"
            size="icon-sm"
            data-alma-send=""
            data-testid="native-send"
            aria-label={action}
            title={action}
            disabled={locked}
            onClick={onSend}
          >
            {busy ? <LoaderCircleIcon /> : <ArrowUpIcon />}
          </Button>
        </div>
      </div>
    </div>
  );
}
