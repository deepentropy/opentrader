/*
 * Usage statistics of the tabs in beta (src/data/analytics.ts): Script Lab, the Scalping Desk and Themes. Which are
 * opened and what is done in them, never what they show: no ticker, no script, no group name.
 *
 *   beta_tab_created  { screen }                  a tab made from the tab bar's "+" menu
 *   beta_screen_shown { screen }                  the tab shown, once per run of the app and screen
 *   beta_screen_action { screen, action, ... }    one action in it (below)
 *
 * Actions: script_lab run (a backtest kept), optimisation, repaint_check, symbol_list; desk window_added { window };
 * themes display { display }, group_opened { kind }, company_opened, chart_opened, basket_opened { kind }. One action counts once per
 * `REPEAT_MS` (a live chart keeps its run again every minute).
 */
import { track } from "./analytics";

export type BetaScreen = "script_lab" | "desk" | "themes";

const REPEAT_MS = 30_000;
const shown = new Set<BetaScreen>();
const last = new Map<string, number>();

export function trackTabCreated(screen: BetaScreen): void {
  track("beta_tab_created", { screen });
}

export function trackScreenShown(screen: BetaScreen): void {
  if (shown.has(screen)) return;
  shown.add(screen);
  track("beta_screen_shown", { screen });
}

export function trackScreenAction(screen: BetaScreen, action: string, detail: Record<string, string> = {}, now = Date.now()): void {
  const key = JSON.stringify([screen, action, detail]);
  const at = last.get(key);
  if (at !== undefined && now - at < REPEAT_MS) return;
  last.set(key, now);
  track("beta_screen_action", { screen, action, ...detail });
}
