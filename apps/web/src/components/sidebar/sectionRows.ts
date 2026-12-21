// One geometry for every sidebar section. A section group insets its content by 8px, so caption
// text starts at x=16 and row text at x=30, with the status dot centred at x=20.
export const SIDEBAR_CAP_CLASS =
  "flex h-7 items-center gap-1.5 px-2 text-xs font-medium tracking-wider text-sidebar-muted-foreground";

const SIDEBAR_COUNT_CLASS =
  "inline-flex min-w-5 items-center justify-center rounded-full px-1.5 text-xs tracking-normal tabular-nums";

export const sidebarCountClass = (tone: "neutral" | "warning") =>
  tone === "warning"
    ? // The warning fill stays mid-amber in both modes, so only dark digits read on it.
      `${SIDEBAR_COUNT_CLASS} bg-warning font-semibold text-black`
    : `${SIDEBAR_COUNT_CLASS} bg-muted`;

// Two-line rows are 46px (6 + 18 + 16 + 6); a one-line row passes `h-7.5 py-0` to land on 30px.
export const SIDEBAR_ROW_CLASS =
  "relative block w-full min-w-0 rounded-lg py-1.5 pr-2 pl-5.5 text-left outline-none hover:bg-sidebar-row-hover focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring aria-[current=page]:bg-sidebar-row-active";

export const SIDEBAR_ROW_TITLE_CLASS = "flex h-4.5 min-w-0 items-center gap-2";

export const SIDEBAR_ROW_TITLE_TEXT_CLASS =
  "min-w-0 flex-1 truncate text-ui-body leading-4.5 font-medium text-sidebar-foreground";

export const SIDEBAR_ROW_TIME_CLASS = "shrink-0 text-xs tabular-nums text-sidebar-muted-foreground";

const SIDEBAR_ROW_DETAIL = "block truncate text-xs";

export const SIDEBAR_ROW_DETAIL_CLASS = `${SIDEBAR_ROW_DETAIL} text-sidebar-muted-foreground`;
export const SIDEBAR_ROW_DETAIL_ACTIVE_CLASS = `${SIDEBAR_ROW_DETAIL} text-info-foreground`;
export const SIDEBAR_ROW_DETAIL_WARNING_CLASS = `${SIDEBAR_ROW_DETAIL} font-medium text-warning-foreground`;

export const SIDEBAR_STATUS_DOT_CLASS = "absolute top-3 left-2.25 size-1.5 rounded-full";
