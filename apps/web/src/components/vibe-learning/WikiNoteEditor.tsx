import type {
  CommitWikiMemoryAction,
  CommitWikiMemoryInput,
  CommitWikiMemoryResult,
  ReadWikiMemoryNoteResult,
} from "@t3tools/contracts";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Spinner } from "~/components/ui/spinner";
import { toastManager } from "~/components/ui/toast";
import { useUiText } from "~/i18n/useUiText";

interface EditorProps {
  readonly note: ReadWikiMemoryNoteResult;
  readonly canCommit: boolean;
  readonly onSubmit: (input: CommitWikiMemoryInput) => Promise<CommitWikiMemoryResult | null>;
  readonly onRefresh: () => void;
}

export function WikiNoteEditor({ note, canCommit, onSubmit, onRefresh }: EditorProps) {
  const uiText = useUiText();
  const [mode, setMode] = useState<CommitWikiMemoryAction | null>(null);
  const [summary, setSummary] = useState("");
  const [draft, setDraft] = useState("");
  const [target, setTarget] = useState("");
  const [selection, setSelection] = useState<{ id: string; hash: string } | null>(null);
  const [pending, setPending] = useState(false);
  const [preview, setPreview] = useState<{
    input: CommitWikiMemoryInput;
    result: CommitWikiMemoryResult;
  } | null>(null);
  const [failure, setFailure] = useState("");
  const [savedWarning, setSavedWarning] = useState("");

  if (!canCommit || note.vault !== "memory" || note.status !== "active" || !note.writable) {
    return (
      <p className="mb-3 rounded-md bg-muted px-3 py-2 text-muted-foreground">
        {uiText("Read only")}
      </p>
    );
  }

  const choices = note.facts ?? [];
  const currentId = selection?.hash === note.contentHash ? selection.id : "";
  const selected = choices.find((item) => item.id === currentId);
  const correcting = mode === "update_current";
  const editing = correcting || mode === "append";
  const claims = draft
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
  const ready =
    mode === "verify" ||
    (summary.trim() &&
      (editing
        ? correcting
          ? selected && claims.length === 1
          : claims.length > 0
        : target.trim() && target.trim() !== note.slug));
  const validPreview = preview && preview.input.expectedHash === note.contentHash ? preview : null;
  const actions: ReadonlyArray<[CommitWikiMemoryAction, string, boolean]> = [
    ["append", uiText("Append facts"), !!note.ambiguousCurrent],
    ["update_current", uiText("Correct a fact"), !!note.ambiguousCurrent || choices.length === 0],
    ["supersede", uiText("Mark superseded"), false],
    ["verify", uiText("Mark verified"), false],
  ];

  function reset(next: CommitWikiMemoryAction | null) {
    setMode(next);
    setPreview(null);
    setSelection(null);
    setDraft("");
    setTarget("");
    setSummary("");
    setFailure("");
  }

  async function submit() {
    if (!mode || pending || !ready) return;
    const input: CommitWikiMemoryInput = validPreview
      ? {
          ...validPreview.input,
          preview: false,
          ...(validPreview.result.successorHash
            ? { successorHash: validPreview.result.successorHash }
            : {}),
        }
      : {
          action: mode,
          slug: note.slug,
          vault: note.vault,
          expectedHash: note.contentHash,
          summary: mode === "verify" ? uiText("Verified via Wiki Memory Hub") : summary.trim(),
          ...(editing ? { newClaims: claims } : {}),
          ...(correcting && selected ? { replacedClaims: [selected.id] } : {}),
          ...(mode === "supersede" ? { supersededBy: target.trim() } : {}),
          preview: true,
        };
    setPending(true);
    setFailure("");
    const result = await onSubmit(input).catch(() => null);
    setPending(false);
    if (!result?.ok) {
      setPreview(null);
      if (result?.conflict) {
        setSelection(null);
        setFailure(uiText("Note changed externally; reloaded latest version"));
        onRefresh();
      } else {
        setFailure(result?.detail || uiText("Wiki commit failed"));
        if (!result) onRefresh();
      }
      return;
    }
    if (result.preview && input.preview) {
      setPreview({ input, result });
      return;
    }
    // An older host may already have saved the change. Never offer a second write.
    reset(null);
    const warning = result.partial || !!input.preview !== !!result.preview;
    const message = warning
      ? uiText("Saved. Check the warnings before retrying.")
      : uiText("Wiki memory updated");
    setSavedWarning(warning ? [message, ...(result.warnings ?? [])].join(" · ") : "");
    toastManager.add({
      type: warning ? "warning" : "success",
      title: message,
      description: note.slug,
    });
    onRefresh();
  }

  return (
    <section className="mb-3 space-y-2 border-y border-border/70 py-2.5">
      {savedWarning ? (
        <p role="status" className="text-warning">
          {savedWarning}
        </p>
      ) : null}
      {note.ambiguousCurrent ? (
        <p className="text-warning">
          {uiText("Multiple current sections. Review the source first.")}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-1.5">
        {actions.map(([action, label, disabled]) => (
          <Button
            key={action}
            type="button"
            size="xs"
            variant={mode === action ? "secondary" : "outline"}
            disabled={pending || disabled}
            onClick={() => reset(mode === action ? null : action)}
          >
            {label}
          </Button>
        ))}
      </div>
      {mode ? (
        <div className="space-y-2 rounded-lg border border-border/75 bg-background/75 p-3">
          {correcting ? (
            <>
              <select
                aria-label={uiText("Select the fact to replace")}
                value={currentId}
                disabled={pending}
                onChange={(event) => {
                  setSelection({ id: event.currentTarget.value, hash: note.contentHash });
                  setPreview(null);
                }}
                className="w-full rounded-md border border-border bg-background px-2 py-1 text-xs"
              >
                <option value="">{uiText("Select the fact to replace")}</option>
                {choices.map((choice) => (
                  <option key={choice.line} value={choice.id}>
                    {choice.line} · {choice.text.slice(0, 90)}
                  </option>
                ))}
              </select>
              {selected ? (
                <p className="max-h-44 overflow-auto text-xs whitespace-pre-wrap text-muted-foreground">
                  {[selected.date, selected.source, selected.text].filter(Boolean).join(" · ")}
                </p>
              ) : null}
            </>
          ) : null}
          {editing ? (
            <textarea
              rows={3}
              value={draft}
              disabled={pending}
              placeholder={
                correcting
                  ? uiText("Replacement fact")
                  : uiText("New Current State bullet claims (one per line)")
              }
              onChange={(e) => {
                setDraft(e.currentTarget.value);
                setPreview(null);
              }}
              className="w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-xs outline-none focus:ring-1 focus:ring-inset focus:ring-ring"
            />
          ) : null}
          {mode === "supersede" ? (
            <Input
              size="sm"
              value={target}
              disabled={pending}
              placeholder={uiText("Replacement note slug (e.g. new_service_guide)")}
              onChange={(e) => {
                setTarget(e.currentTarget.value);
                setPreview(null);
              }}
            />
          ) : null}
          {mode !== "verify" ? (
            <Input
              size="sm"
              value={summary}
              disabled={pending}
              maxLength={80}
              placeholder={uiText("Short changelog summary (log.md)")}
              onChange={(e) => {
                setSummary(e.currentTarget.value);
                setPreview(null);
              }}
            />
          ) : null}
          {validPreview ? (
            <>
              <pre className="max-h-72 overflow-auto rounded-md bg-muted p-2 text-2xs whitespace-pre-wrap wrap-anywhere">
                {validPreview.result.diff || uiText("No changes")}
              </pre>
              {validPreview.result.backlinksToReview?.length ? (
                <p className="text-warning">
                  {uiText("Backlinks ({count})", {
                    count: validPreview.result.backlinksToReview.length,
                  })}{" "}
                  · {validPreview.result.backlinksToReview.join(", ")}
                </p>
              ) : null}
            </>
          ) : null}
          {failure ? (
            <p role="alert" className="text-destructive">
              {failure}
            </p>
          ) : null}
          <div className="flex justify-end gap-1.5">
            <Button
              type="button"
              size="xs"
              disabled={pending}
              variant="ghost"
              onClick={() => reset(null)}
            >
              {uiText("Cancel")}
            </Button>
            <Button
              type="button"
              size="xs"
              disabled={pending || !ready || (validPreview !== null && !validPreview.result.diff)}
              onClick={() => void submit()}
            >
              {pending ? <Spinner className="size-3.5" /> : null}
              {validPreview ? uiText("Commit update") : uiText("Preview changes")}
            </Button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
