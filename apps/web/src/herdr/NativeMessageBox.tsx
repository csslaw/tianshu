import { useGT } from "gt-react";
import { ArrowUpIcon, LoaderCircleIcon } from "lucide-react";
import { type ReactNode } from "react";
import { Button } from "../components/ui/button";
import { Textarea } from "../components/ui/textarea";

export function NativeMessageBox({
  text,
  onChange,
  onSend,
  busy,
  disabled,
  action,
  placeholder,
  children,
}: {
  text: string;
  onChange: (text: string) => void;
  onSend: () => void;
  busy: boolean;
  disabled: boolean;
  action: string;
  placeholder: string;
  children?: ReactNode;
}) {
  const gt = useGT();
  const invalid = /[\x00-\x09\x0b-\x1f\x7f-\x9f]/u.test(text);
  const locked = disabled || busy || invalid || !text.trim();
  return (
    <div
      data-native-message=""
      data-chat-composer-form=""
      className="relative z-10 flex min-w-0 flex-col gap-1 px-3 py-2"
    >
      <div data-chat-composer-body="" className="min-w-0 text-sm">
        <Textarea
          unstyled
          rows={2}
          maxLength={16384}
          value={text}
          aria-label={action}
          readOnly={busy}
          data-testid="native-text"
          placeholder={placeholder}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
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
