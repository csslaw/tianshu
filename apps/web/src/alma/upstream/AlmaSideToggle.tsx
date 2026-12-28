/* Adapted from yetone/alma (MIT) 0638cf75e8b56e1f0549473e4e60572a103a3b91/src/components/herdr/SidebarSideToggle.tsx */
import { cn } from "~/lib/utils";
import { herdrIcon } from "./herdrIcon";
export function AlmaSideToggle({
  agents,
  onChange,
  icon,
  name,
  label,
  waiting,
  className,
}: {
  agents: boolean;
  waiting?: number | undefined;
  onChange: (herdr: boolean) => void;
  icon: string;
  name: string;
  label: string;
  className?: string;
}) {
  const segment = (side: boolean, label: string, icon: string, badge?: number) => (
    <button
      type="button"
      role="radio"
      tabIndex={agents === side ? 0 : -1}
      onKeyDown={(event) => {
        if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) {
          event.preventDefault();
          onChange(!side);
        }
      }}
      aria-checked={agents === side}
      onClick={() => agents !== side && onChange(side)}
      className={cn(
        "group relative z-10 flex h-7 flex-1 items-center justify-center gap-1.75 rounded-lg font-medium transition-[color,transform] duration-200 active:scale-[0.97]",
        agents === side ? "text-foreground" : "text-muted-foreground hover:text-foreground",
      )}
    >
      <img
        src={icon}
        alt=""
        draggable={false}
        className={cn(
          "-my-1 size-4.5 shrink-0 transition-[opacity,filter] duration-200",
          agents === side ? "opacity-100" : "opacity-60 grayscale group-hover:opacity-90",
        )}
      />
      {/* The count hangs off the label, outside the layout, so the
                icon and name sit in the same place with or without it. */}
      <span className="relative">
        {label}
        {badge !== undefined && (
          <span
            aria-hidden={!badge}
            className={cn(
              "absolute top-1/2 left-full ml-1.5 min-w-4 -translate-y-1/2 rounded-full bg-foreground/[0.08] px-1 text-center text-3xs font-semibold leading-4 text-foreground/80 tabular-nums transition-[opacity,scale] duration-200",
              badge ? "scale-100 opacity-100" : "scale-75 opacity-0",
            )}
          >
            {badge || null}
          </span>
        )}
      </span>
    </button>
  );
  return (
    <div
      className={cn("relative z-10 px-2.5 pb-1.5", className)}
      style={{ WebkitAppRegion: "no-drag" } as React.CSSProperties}
    >
      <div
        data-alma-switch=""
        role="radiogroup"
        aria-label={label}
        className="relative flex bg-foreground/[0.045] p-0.5 ring-1 ring-foreground/[0.04] ring-inset"
      >
        <span
          style={{ transform: agents ? "translateX(100%)" : "translateX(0)" }}
          aria-hidden
          className="absolute top-[2px] bottom-[2px] left-[2px] w-[calc(50%-2px)] rounded-lg bg-background transition-transform motion-reduce:transition-none dark:bg-white/[0.09]"
        />

        {segment(false, name, icon)}
        {segment(true, "Herdr", herdrIcon, waiting)}
      </div>
    </div>
  );
}
