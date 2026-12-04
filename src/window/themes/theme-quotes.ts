/*
 * Today's price, change and market value of the companies listed, read from the screener's market table: it loads
 * every 10 s while the screen is shown, and each update reads the listed tickers in one scan. A company the table
 * does not hold has no value (the screen falls back on the last close of the themes).
 */
import { createEffect, onCleanup, untrack } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { onScreenerUpdate, screenerClose, screenerOpen, screenerScan } from "../../data/screener-api";

export type ThemeQuote = { last: number | null; change: number | null; cap: number | null };

const COLUMNS = ["close", "change", "market_cap_basic"];
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** The quotes of `tickers` by ticker, kept current while the component lives. `owner` names the screener's reader. */
export function useThemeQuotes(owner: string, tickers: () => string[]): (ticker: string) => ThemeQuote | undefined {
  const [quotes, setQuotes] = createStore<Record<string, ThemeQuote>>({});
  let open = true;
  let off: (() => void) | null = null;
  const read = async () => {
    const list = untrack(tickers);
    if (!open || !list.length) return;
    const res = await screenerScan({ columns: COLUMNS, filter: [], sort: null, range: [0, list.length], tickers: list });
    if (!open) return;
    const next: Record<string, ThemeQuote> = {};
    for (const r of res.rows) next[r.s.toUpperCase()] = { last: num(r.d[0]), change: num(r.d[1]), cap: num(r.d[2]) };
    setQuotes(reconcile(next));
  };
  const failed = (e: unknown) => console.warn("[themes] quotes", e);
  void screenerOpen(owner).then(read).catch(failed);
  void onScreenerUpdate((u) => {
    if (!u.error) void read().catch(failed);
  }).then((f) => (open ? (off = f) : f()));
  // Another group: its companies at once, not at the next update.
  createEffect(() => {
    tickers();
    void read().catch(failed);
  });
  onCleanup(() => {
    open = false;
    off?.();
    void screenerClose(owner).catch(() => {});
  });
  return (ticker) => quotes[ticker.toUpperCase()];
}
