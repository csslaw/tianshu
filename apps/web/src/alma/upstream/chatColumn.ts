/* Adapted from yetone/alma (MIT) 0638cf75e8b56e1f0549473e4e60572a103a3b91/src/lib/chatColumn.ts */
/** The pane's own inset: the column and the composer start 12px from its left edge and the composer sits 12px off its bottom. */
export const CHAT_PANE_INSET = "pl-3 pb-3";

/**
 * Each message row's gutter inside the scroller: 24px past the pane inset on the
 * left, and 39px on the right (15px keeps right-aligned user bubbles clear of
 * the scrollbar, plus the same 24px). It lives on the rows, not the scroller,
 * so the scrollbar stays at the pane's edge.
 */
export const CHAT_ROW_GUTTER = "pl-6 pr-[39px]";

/** The composer's right inset; with CHAT_PANE_INSET it fills the pane's width. */
export const CHAT_COMPOSER_INSET = "pr-2.5";
