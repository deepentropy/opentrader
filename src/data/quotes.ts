/*
 * Background live-quote store.
 *
 * Holds the latest per-symbol quote from the live feed (the gateway REST
 * snapshot poller, or a WS push after an upgrade) in a process-singleton
 * solid-store, and keeps the "watchlist" subscription registered for the
 * active list's symbols whether or not the watchlist panel is mounted.
 *
 * Why this lives outside the Watchlist component: the panel unmounts when the
 * rail tab closes (RightRail uses <Show>). Previously the live state, the
 * `trade-tick` listener, and the subscription all lived in the component, so
 * closing the panel cleared the subscription (background updates stopped) and
 * dropped the cached quotes (a refetch flash on reopen). Hoisting them here
 * makes the feed run for the app's lifetime: the panel just reads this store,
 * so reopening shows the current prices instantly and they never stop ticking.
 */
import { createRoot, createEffect, createSignal } from "solid-js";
import { createStore } from "solid-js/store";
import { getTickerSnapshot, isClosedSymbol, isEconomicSymbol, isLocalSymbol, onTradeTick, type TradeTick } from "./datafeed";
import { setSubscription } from "./subscriptions";
import { onAppEvent } from "./app-events";
import { localSymbol } from "./local-series";
import { watchlistStore } from "./watchlist-store";
import { evaluateSpread, isSpreadSymbol, parseSpread, spreadLegs, spreadQuote, type SpreadNode } from "./spread-symbol";

/** Live per-symbol quote. Fields stay null until a tick carries them, so the
 *  static seed value shows until then. `last`/`change`/`changePercent`/`volume`/`dayHigh`/`dayLow` are the regular
 *  session; `extChangePercent` is the pre/post-market move; `time` is the start of the latest trade's minute (UNIX
 *  ms, pre/post-market included); `receivedMs` is when the app got it (UNIX ms, this computer's clock). */
export type LiveQuote = {
  last: number;
  change: number | null;
  changePercent: number | null;
  extChangePercent: number | null;
  volume: number | null;
  dayHigh: number | null;
  dayLow: number | null;
  time: number | null;
  receivedMs: number;
  source: "live" | "prev" | null;
};

// Keyed by upper-case full name ("NASDAQ:AAPL", as live events carry it). A solid-store so consumers get fine-grained
// reactivity per field (a row only re-renders the cell whose value changed).
const [quotes, setQuotes] = createStore<Record<string, LiveQuote>>({});

/** Reactive read of one symbol's quote (undefined until a tick arrives). */
export function quoteFor(symbol: string): LiveQuote | undefined {
  const key = symbol.toUpperCase();
  return isSpreadSymbol(key) ? spreadQuoteFor(key) : quotes[key];
}

const trees = new Map<string, { tree: SpreadNode | null; legs: string[] }>();

/** A formula's quote from its legs' (their subscription streams the legs, see setWatchlistSubscription): its last
 *  price and change (spreadQuote), the day's range as a bar's, the volumes summed. Undefined until every leg has
 *  one. */
function spreadQuoteFor(key: string): LiveQuote | undefined {
  let f = trees.get(key);
  if (!f) {
    f = { tree: parseSpread(key), legs: spreadLegs(key) };
    trees.set(key, f);
  }
  const { tree, legs } = f;
  if (!tree) return undefined;
  const qs = legs.map((l) => quotes[l]);
  if (qs.some((q) => !q)) return undefined;
  const byLeg = new Map(legs.map((l, k) => [l, qs[k]]));
  const q = spreadQuote(tree, (l) => byLeg.get(l));
  if (!q) return undefined;
  const day = [q.last, evaluateSpread(tree, (l) => byLeg.get(l)?.dayHigh ?? undefined), evaluateSpread(tree, (l) => byLeg.get(l)?.dayLow ?? undefined)].filter(
    (v) => !Number.isNaN(v),
  );
  return {
    last: q.last,
    change: q.change,
    changePercent: q.changePercent,
    extChangePercent: null,
    volume: qs.reduce((sum, x) => sum + (x.volume ?? 0), 0),
    dayHigh: Math.max(...day),
    dayLow: Math.min(...day),
    time: Math.max(0, ...qs.map((x) => x.time ?? 0)) || null,
    receivedMs: Math.max(...qs.map((x) => x.receivedMs)),
    source: qs.some((x) => x.source === "live") ? "live" : qs.some((x) => x.source === "prev") ? "prev" : null,
  };
}

function applyTick(t: TradeTick): void {
  const key = t.symbol.toUpperCase();
  const cur = quotes[key];
  // Null fields (the WS push path carries none) must not clobber a value the
  // poller already supplied — keep the prior value for those.
  setQuotes(key, {
    last: t.price,
    change: t.change ?? cur?.change ?? null,
    changePercent: t.changePercent ?? cur?.changePercent ?? null,
    extChangePercent: t.extChangePercent ?? cur?.extChangePercent ?? null,
    volume: t.volume ?? cur?.volume ?? null,
    dayHigh: t.dayHigh ?? cur?.dayHigh ?? null,
    dayLow: t.dayLow ?? cur?.dayLow ?? null,
    time: t.tradeTime != null ? t.tradeTime * 1000 : cur?.time ?? null,
    receivedMs: Date.now(),
    source: t.source ?? cur?.source ?? null,
  });
}

/** The web version is a demo without a live stream: every listed symbol's last values are read the way an economic
 *  series' are (when listed, and again every half hour). */
const LIVE_FEED = import.meta.env.MODE !== "web";

const ECONOMIC_REFRESH_MS = 30 * 60_000;
const economicRead = new Set<string>();
const [economicTick, setEconomicTick] = createSignal(0);

/** A symbol's last value, read once: an economic or imported series' (no day fields), or with `day` a ticker's whole
 *  snapshot (the web version's). */
function loadEconomic(symbol: string, day = false): void {
  const key = symbol.toUpperCase();
  if (economicRead.has(key)) return;
  economicRead.add(key);
  getTickerSnapshot(key)
    .then((s) =>
      setQuotes(key, {
        last: s.last,
        change: s.change,
        changePercent: s.changePercent,
        extChangePercent: day ? s.extChangePercent : null,
        volume: day ? s.dayVolume : null,
        dayHigh: day ? s.dayHigh : null,
        dayLow: day ? s.dayLow : null,
        time: null,
        receivedMs: Date.now(),
        source: day && s.source === "live" ? "live" : "prev",
      }),
    )
    .catch(() => {
      economicRead.delete(key);
      // An imported series is read from this computer: a failure means it is gone (deleted, renamed, emptied), so
      // its row shows no value rather than the old one. A server's series keeps its value through a network error.
      if (isLocalSymbol(key)) setQuotes(key, undefined!);
    });
}

/** Imported series re-imported, synced from their folder, renamed or deleted (#437): their last bar read again now,
 *  not at the next half-hour read. */
function onLocalSeriesChanged({ names }: { names: string[] }): void {
  for (const n of names) economicRead.delete(localSymbol(n).toUpperCase());
  setEconomicTick((n) => n + 1);
}

// App-lifetime feed: one tick listener and one subscription effect, owned by a
// detached root so they never get torn down with a component.
createRoot(() => {
  // Keep the backend subscribed to the active list's symbols at all times.
  // (The alert engine contributes its own symbols under a separate key — see
  // data/subscriptions.ts for the union coordinator.)
  createEffect(() => {
    const a = watchlistStore.active();
    const rows = a ? [...a.groups.flatMap((g) => g.rows), ...a.extras] : [];
    const symbols = [...new Set(rows.map((r) => r.ticker.toUpperCase()))];
    setSubscription("watchlist", symbols);
    // Economic and imported series and closed listings have no live feed:
    // their last value, read when listed and again every half hour.
    void economicTick();
    for (const sym of symbols) {
      if (isEconomicSymbol(sym) || isLocalSymbol(sym)) loadEconomic(sym);
      // A closed listing: its last session, with its day fields.
      else if (isClosedSymbol(sym)) loadEconomic(sym, true);
      // A formula's quote is made from its legs'.
      else if (!LIVE_FEED) for (const leg of isSpreadSymbol(sym) ? spreadLegs(sym) : [sym]) loadEconomic(leg, true);
    }
  });
  setInterval(() => { economicRead.clear(); setEconomicTick((n) => n + 1); }, ECONOMIC_REFRESH_MS);

  onTradeTick(applyTick);
  onAppEvent("local-series-changed", onLocalSeriesChanged);
});
