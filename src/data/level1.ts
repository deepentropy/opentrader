/*
 * Level 1 of the symbols the Scalping Desk shows: the best bid and ask with their sizes, and the last trades (the
 * tape). The backend streams them for the symbols a view declares (`setLevel1`, `createTape`): real-time on a
 * real-time session or from a data plugin, 15 minutes late otherwise. The last price, the change and the day's
 * figures of the same symbols are the watchlist's quotes (./quotes).
 *
 * Desktop app only: the web version has no level 1 (its server streams no quotes).
 */
import { createSignal, onCleanup, createEffect, on, type Accessor } from "solid-js";
import { createStore, produce } from "solid-js/store";
import { commands, events } from "../bindings";
import { onChartQuote, onTicks, setTickSubscription } from "./datafeed-live";
import { isClosedSymbol, isEconomicSymbol, isLocalSymbol } from "./datafeed";
import { isSpreadSymbol } from "./spread-symbol";

export type Level1 = {
  /** UNIX ms of the quote, 0 when not known. */
  time: number;
  bid: number | null;
  ask: number | null;
  /** Shares at the bid and at the ask. */
  bidSize: number | null;
  askSize: number | null;
  /** Short names of the exchanges holding the best bid and the best ask ("NSDQ", "ARCA"); null when not known. */
  bidExchange?: string | null;
  askExchange?: string | null;
};

const isDesktop = () => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

const [quotes, setQuotes] = createStore<Record<string, Level1>>({});

/** A quote into the store: an older one than the kept one (a snapshot behind the stream) does not replace it, and a
 *  side it does not carry keeps its last value. A side without its exchange (a snapshot's) keeps the exchange known
 *  for the same price. */
export function takeLevel1(symbol: string, q: Level1): void {
  const key = symbol.toUpperCase();
  const kept = quotes[key];
  if (kept && q.time > 0 && kept.time > q.time) return;
  setQuotes(key, {
    time: q.time,
    bid: q.bid ?? kept?.bid ?? null,
    ask: q.ask ?? kept?.ask ?? null,
    bidSize: q.bid == null ? (kept?.bidSize ?? null) : q.bidSize,
    askSize: q.ask == null ? (kept?.askSize ?? null) : q.askSize,
    bidExchange: q.bid == null ? (kept?.bidExchange ?? null) : (q.bidExchange ?? (kept?.bid === q.bid ? kept?.bidExchange : null) ?? null),
    askExchange: q.ask == null ? (kept?.askExchange ?? null) : (q.askExchange ?? (kept?.ask === q.ask ? kept?.askExchange : null) ?? null),
  });
}

let started = false;
function start(): void {
  if (started || !isDesktop()) return;
  started = true;
  void onChartQuote((q) =>
    takeLevel1(q.symbol, { time: q.time ?? 0, bid: q.bid, ask: q.ask, bidSize: q.bidSize, askSize: q.askSize, bidExchange: q.bidExchange, askExchange: q.askExchange }),
  );
  // The data changed tier (real-time ↔ 15 minutes late): the quotes of the other tier are from another time.
  void events.marketTier.listen(() => setQuotes(produce((s) => { for (const k of Object.keys(s)) delete s[k]; })));
}

/** The bid and ask of `symbol` (reactive); undefined until a quote came. */
export function level1For(symbol: string | null | undefined): Level1 | undefined {
  start();
  return symbol ? quotes[symbol.toUpperCase()] : undefined;
}

/** Whether a symbol can have level 1: not an imported series, an economic one, a closed listing or a formula. */
export function hasLevel1(symbol: string | null | undefined): symbol is string {
  return !!symbol && !isLocalSymbol(symbol) && !isEconomicSymbol(symbol) && !isClosedSymbol(symbol) && !isSpreadSymbol(symbol);
}

const declared = new Map<string, string>();

/** The symbols the view `key` shows level 1 of (none: the view closed). The backend unions the views of every
 *  window. */
export function setLevel1(key: string, symbols: readonly string[]): void {
  if (!isDesktop()) return;
  start();
  const list = [...new Set(symbols.filter(hasLevel1).map((s) => s.toUpperCase()))].sort();
  const sent = list.join(",");
  if ((declared.get(key) ?? "") === sent) return;
  if (list.length) declared.set(key, sent);
  else declared.delete(key);
  void commands.setLevel1Subscription(key, list).then(
    (r) => {
      if (r.status === "error") console.warn("[level1] subscription refused:", r.error);
    },
    (e) => console.warn("[level1] subscription failed:", e),
  );
}

// ── The tape ───────────────────────────────────────────────────────────────

/** One trade of the tape. `side`: 1 at the ask or above (a buyer took it), -1 at the bid or below, 0 between or not
 *  known. */
export type Print = { timeMs: number; price: number; size: number; side: 1 | -1 | 0 };

/** Trades a tape keeps. */
export const TAPE_MAX = 400;
/** Trades read when a tape opens. */
const TAPE_SEED = 120;

type TickRow = { timeMs: number; price: number; volume: number };

/** The side of a trade against the quote at hand; without a quote, against the price before it (an uptick is a
 *  buyer, a downtick a seller, the same price keeps the side before). */
export function printSide(price: number, quote: Pick<Level1, "bid" | "ask"> | undefined, before: Print | undefined): 1 | -1 | 0 {
  if (quote?.ask != null && price >= quote.ask) return 1;
  if (quote?.bid != null && price <= quote.bid) return -1;
  if (quote?.ask != null && quote?.bid != null) return 0;
  if (!before) return 0;
  return price > before.price ? 1 : price < before.price ? -1 : before.side;
}

/** `ticks` (oldest first) put before `prints` (newest first): the ones newer than the newest print, each with its
 *  side, the list cut at TAPE_MAX. */
export function withTicks(prints: readonly Print[], ticks: readonly TickRow[], quote: Pick<Level1, "bid" | "ask"> | undefined): Print[] {
  let newest = prints[0];
  const added: Print[] = [];
  for (const t of ticks) {
    if (newest && t.timeMs < newest.timeMs) continue;
    newest = { timeMs: t.timeMs, price: t.price, size: t.volume, side: printSide(t.price, quote, newest) };
    added.unshift(newest);
  }
  return added.length ? [...added, ...prints].slice(0, TAPE_MAX) : (prints as Print[]);
}

/** The tape of `symbol()` (newest first) for the view `slot`: its last trades read once, then the live ones. The
 *  symbol's ticks stream while the tape lives. */
export function createTape(symbol: Accessor<string | undefined>, slot: string): { prints: Accessor<Print[]>; last: Accessor<Print | undefined> } {
  const [prints, setPrints] = createSignal<Print[]>([]);
  if (!isDesktop()) return { prints, last: () => undefined };
  start();
  let current: string | undefined;
  createEffect(
    on(symbol, (sym) => {
      const s = hasLevel1(sym) ? sym.toUpperCase() : undefined;
      current = s;
      setPrints([]);
      void setTickSubscription(s ?? null, slot).catch((e) => console.warn("[level1] ticks subscription failed:", e));
      if (!s) return;
      // The trades before the live ones; a source that has none for this symbol answers an error, and the tape
      // starts empty.
      void commands.getTicks(s, null, null, TAPE_SEED).then(
        (r) => {
          if (current !== s || r.status === "error") return;
          const seed = withTicks([], r.data as TickRow[], undefined);
          // Live trades came first: they stay on top of the older ones.
          setPrints((live) => (live.length ? [...live, ...seed.filter((p) => p.timeMs < live[live.length - 1].timeMs)].slice(0, TAPE_MAX) : seed));
        },
        () => undefined,
      );
    }),
  );
  let off: (() => void) | undefined;
  let gone = false;
  void onTicks((ev) => {
    if (!current || ev.symbol.toUpperCase() !== current) return;
    setPrints((list) => withTicks(list, ev.ticks as TickRow[], quotes[current!]));
  }).then((un) => {
    if (gone) un();
    else off = un;
  });
  onCleanup(() => {
    gone = true;
    off?.();
    void setTickSubscription(null, slot).catch(() => undefined);
  });
  return { prints, last: () => prints()[0] };
}
