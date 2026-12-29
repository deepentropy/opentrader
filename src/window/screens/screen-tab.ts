/*
 * Screen tabs: a tab that shows a whole view of its own in place of the chart layout. Three kinds:
 *  - "desk"   the Scalping Desk: level 1 windows (quote, time and sales, small chart, quote list) placed freely;
 *  - "themes" the Themes browser: categories, tags and micro-tags of the listed companies, their weight in each
 *             and the companies whose prices move together;
 *  - "screener" the Stock Screener with the whole tab (the screener panel's screen: one screen for the app, so the
 *             tab keeps nothing of its own).
 * The tab carries the screen's own state (saved with the tabs, moved with the tab to another window).
 */
import { newDesk, reviveDesk, type DeskState } from "../desk/desk-state";
import { reviveThemes, type ThemesState } from "../themes/themes-state";

export type ScreenTab = { kind: "desk"; desk: DeskState } | { kind: "themes"; themes: ThemesState } | { kind: "screener" };
export type ScreenKind = ScreenTab["kind"];

/** A new screen of `kind`. */
export function newScreen(kind: ScreenKind): ScreenTab {
  return kind === "desk" ? { kind, desk: newDesk() } : kind === "themes" ? { kind, themes: {} } : { kind };
}

/** A stored screen read back (undefined when it is none). */
export function reviveScreen(raw: unknown): ScreenTab | undefined {
  const r = raw as { kind?: unknown; desk?: unknown; themes?: unknown } | null | undefined;
  if (!r || typeof r !== "object") return undefined;
  if (r.kind === "desk") return { kind: "desk", desk: reviveDesk(r.desk) };
  if (r.kind === "themes") return { kind: "themes", themes: reviveThemes(r.themes) };
  if (r.kind === "screener") return { kind: "screener" };
  return undefined;
}

/** A copy that shares nothing with `screen` ("Duplicate tab"). */
export function cloneScreen(screen: ScreenTab): ScreenTab {
  return reviveScreen(JSON.parse(JSON.stringify(screen)))!;
}

/** Icon and name of a screen kind, for its tab and the tab bar's "+" menu. */
export const SCREEN_META: Record<ScreenKind, { icon: string; title: string }> = {
  desk: { icon: "screen-desk", title: "Scalping Desk" },
  themes: { icon: "screen-themes", title: "Themes" },
  screener: { icon: "rr-screener-dialog-button", title: "Stock Screener" },
};
