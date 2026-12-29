import { translate, translateWith } from "../../i18n/translator";
/*
 * Replay broker: paper trading on the charts in Bar Replay. One account per
 * chart (ReplayAccount); orders go to the focused chart's account, the
 * positions, orders and executions of every chart are shown.
 *
 * The charts report their replayed updates here (window/chart/view/replay.tsx).
 * Lifecycle (reference app): a new start point, or the replay starting or
 * stopping, opens new accounts on every chart; a symbol change opens a new one
 * on that chart; an interval change keeps it. At the end of the session
 * (end of the data, Jump to real-time) the positions are closed and the
 * results shown (SessionResult). The settings ("Trading on historical data")
 * are per chart, dropped when replay closes; "Save as default" keeps them.
 */
import { createRoot, createSignal } from "solid-js";
import type { BacktestReport, Bar } from "../../backtester/types";
import { DEFAULT_SYMBOL } from "../../backtester/types";
import { getTickerInfo, isEconomicSymbol, isLocalSymbol } from "../datafeed";
import * as kv from "../kv";
import {
  isPaneInReplay,
  replayActivePane,
  replayEnabled,
  replayFinished,
  setReplayFinishHook,
  setReplayResetHook,
  setReplayTradingSave,
} from "../replay";
import { symbolSessions } from "../session";
import { ALL_CAPABILITIES, ANY_INSTRUMENT, type Instrument, type TradingCapabilities } from "./capabilities";
import { DEFAULT_REPLAY_SETTINGS, ReplayAccount, type ReplayAccountSnapshot, type ReplaySettings } from "./replay-account";
import {
  ORDER_LABEL,
  type Broker,
  type ExitLevel,
  type OrderRequest,
  type Side,
  type Tradability,
  type TradingEvent,
  type TradingExecution,
  type TradingOrder,
  type TradingPosition,
  type TradingQuote,
} from "./types";

/** End of a session with trades: the "Congrats, trader!" / "Keep training" dialog. */
export type SessionResult = {
  id: number;
  symbol: string;
  description: string;
  iconUrl: string | null;
  currency: string;
  netProfit: number;
  /** Winning / closed trades (0..1); null without a winning trade. */
  winRate: number | null;
  bestTrade: number | null;
};

type SymbolMeta = {
  mintick: number;
  /** Money a unit makes per price point (a future's multiplier). */
  pointValue: number;
  timezone: string;
  currency: string | null;
  description: string;
  iconUrl: string | null;
  /** Script symbol type ("stock", "fund", …); null when unknown. */
  symbolType: string | null;
};

const DEFAULTS_KEY = "ot:replay-trading:defaults";

function readDefaults(): ReplaySettings {
  try {
    const v = JSON.parse(kv.getItem(DEFAULTS_KEY) ?? "null") as Partial<ReplaySettings> | null;
    return { ...DEFAULT_REPLAY_SETTINGS, ...(v ?? {}) };
  } catch {
    return DEFAULT_REPLAY_SETTINGS;
  }
}

export const replayBroker = createRoot(() => {
  /** Bumped on every change readers depend on (accounts, prices, metas). */
  const [version, setVersion] = createSignal(0);
  const bump = () => setVersion((v) => v + 1);

  const accounts = new Map<number, ReplayAccount>();
  /** Symbol and last replayed bar of each chart in replay. */
  const panes = new Map<number, { symbol: string; last: Bar | null }>();
  const metas = new Map<string, SymbolMeta | "loading">();
  const settingsByPane = new Map<number, ReplaySettings>();
  const listeners = new Set<(e: TradingEvent) => void>();
  const [results, setResults] = createSignal<SessionResult[]>([]);
  let undoSink: ((paneId: number, before: ReplaySettings, after: ReplaySettings, label: string) => void) | null = null;
  let resultSeq = 0;

  const meta = (symbol: string): SymbolMeta | null => {
    version();
    const m = metas.get(symbol);
    if (m === "loading") return null;
    if (m) return m;
    metas.set(symbol, "loading");
    void Promise.all([getTickerInfo(symbol).catch(() => null), symbolSessions(symbol).catch(() => null)]).then(([info, sess]) => {
      metas.set(symbol, {
        mintick: sess?.mintick ?? 0.01,
        pointValue: sess?.pointValue ?? 1,
        timezone: sess?.timeZone ?? DEFAULT_SYMBOL.timezone,
        // Economic series have no currency: not tradable. An imported series
        // has none either but is a price series: traded in US dollars unless
        // the session's settings pick a currency.
        currency: isEconomicSymbol(symbol)
          ? null
          : (info?.currency ?? "").toUpperCase() || (isLocalSymbol(symbol) ? "USD" : null),
        description: info?.name ?? symbol,
        iconUrl: info?.iconUrl ?? null,
        symbolType: info?.symbolType ?? null,
      });
      bump();
    });
    return null;
  };

  // A new start point, and the replay starting or stopping: new accounts on
  // the charts of that tab (each tab has its own replay). Replay closed: the
  // settings that were not saved as default go too.
  setReplayResetHook((paneIds, closed) => {
    for (const id of paneIds) {
      accounts.delete(id);
      if (closed) {
        settingsByPane.delete(id);
        panes.delete(id);
      }
    }
    setResults([]);
    bump();
  });

  const emit = (acc: ReplayAccount) => {
    for (const e of acc.takeEvents()) for (const l of listeners) l(e);
  };

  const settingsOf = (paneId: number): ReplaySettings => settingsByPane.get(paneId) ?? readDefaults();

  const currencyOf = (s: ReplaySettings, m: SymbolMeta | null) => (s.currency !== "NONE" ? s.currency : m?.currency ?? "USD");

  /** The account of a chart, opened at its last replayed bar. */
  const accountOf = (paneId: number, create: boolean): ReplayAccount | null => {
    const p = panes.get(paneId);
    let acc = accounts.get(paneId) ?? null;
    if (acc && p && acc.symbol !== p.symbol) {
      accounts.delete(paneId);
      acc = null;
    }
    if (acc || !create || !p?.last) return acc;
    const m = meta(p.symbol);
    if (!m || !m.currency) return null;
    const s = settingsOf(paneId);
    acc = new ReplayAccount(
      p.symbol,
      { ...DEFAULT_SYMBOL, mintick: m.mintick, pointValue: m.pointValue, timezone: m.timezone, qtyStep: 0.01 },
      s,
      currencyOf(s, m),
      p.last,
    );
    accounts.set(paneId, acc);
    return acc;
  };

  const activeId = () => replayActivePane();

  const tradabilityOf = (paneId: number | null): Tradability => {
    version();
    const launch = { ok: false as const, reason: "launch" as const, title: "Launch replay to start", text: "Select a bar to start replay and get trading." };
    if (!replayEnabled() || paneId === null || !isPaneInReplay(paneId) || replayFinished()) return launch;
    const p = panes.get(paneId);
    if (!p?.last) return launch;
    const m = meta(p.symbol);
    if (!m) return { ok: false, reason: "loading", title: "", text: "" };
    if (!m.currency) {
      return { ok: false, reason: "symbol", title: "", text: translateWith("You can’t trade the symbol {0} within the Replay session.", p.symbol) };
    }
    return { ok: true, reason: "ok", title: "", text: "" };
  };

  /** Run a command on the focused chart's account. */
  const withActive = <T>(fn: (acc: ReplayAccount) => T, paneId = activeId()): T | null => {
    if (paneId === null || !tradabilityOf(paneId).ok) return null;
    const acc = accountOf(paneId, true);
    if (!acc) return null;
    const out = fn(acc);
    emit(acc);
    bump();
    return out;
  };

  // A saved replay keeps each chart's account ("Save this replay").
  setReplayTradingSave({
    snapshot: (paneId) => {
      const acc = accounts.get(paneId);
      if (acc) return acc.snapshot();
      return settingsByPane.has(paneId) ? { settingsOnly: settingsOf(paneId) } : null;
    },
    restore: (paneId, snap) => {
      const s = snap as ReplayAccountSnapshot | { settingsOnly: ReplaySettings };
      if ("settingsOnly" in s) {
        settingsByPane.set(paneId, s.settingsOnly);
      } else {
        const p = panes.get(paneId);
        if (!p || p.symbol !== s.symbol) return;
        settingsByPane.set(paneId, s.settings);
        accounts.set(paneId, ReplayAccount.restore(s));
      }
      bump();
    },
  });

  // End of the session: positions closed, results for the end dialog.
  setReplayFinishHook((paneIds) => {
    let traded = false;
    const out: SessionResult[] = [];
    for (const [paneId, acc] of accounts) {
      if (!paneIds.includes(paneId) || !acc.hasExecutions) continue;
      traded = true;
      acc.flatten();
      emit(acc);
      if (acc.netProfit === 0) continue;
      const perf = acc.report().performance.all;
      const m = metas.get(acc.symbol);
      out.push({
        id: ++resultSeq,
        symbol: acc.symbol,
        description: m && m !== "loading" ? m.description : acc.symbol,
        iconUrl: m && m !== "loading" ? m.iconUrl : null,
        currency: acc.currency,
        netProfit: acc.netProfit,
        winRate: perf.largestWinTrade !== null ? perf.percentProfitable : null,
        bestTrade: perf.largestWinTrade,
      });
    }
    bump();
    if (out.length) setResults((r) => [...r, ...out]);
    return traded;
  });

  return {
    version,

    // ── Chart feed (replay.tsx) ──────────────────────────────────────────
    /** A chart was cut at the replay time (start, or its data reloaded). */
    paneStarted(paneId: number, symbol: string, last: Bar | null) {
      panes.set(paneId, { symbol, last });
      void meta(symbol);
      const acc = accounts.get(paneId);
      if (acc && acc.symbol !== symbol) accounts.delete(paneId);
      bump();
    },
    /** Replayed updates of a chart (each one's price path) and its last bar. */
    paneUpdates(paneId: number, paths: Bar[], last: Bar | null) {
      const p = panes.get(paneId);
      if (p) p.last = last;
      const acc = accounts.get(paneId);
      if (acc) {
        for (const b of paths) acc.update(b);
        emit(acc);
      }
      bump();
    },
    paneStopped(paneId: number) {
      panes.delete(paneId);
      bump();
    },

    // ── Reads ────────────────────────────────────────────────────────────
    activePane: activeId,
    tradability: () => tradabilityOf(activeId()),
    /** Paper trading takes every order type, brackets, partial closes and modifications. */
    capabilities: (): TradingCapabilities => ALL_CAPABILITIES,
    /** The replayed symbol's point value (a future's multiplier); any quantity. */
    instrument: (paneId?: number | null): Instrument => {
      version();
      const id = paneId ?? activeId();
      const sym = id !== null ? panes.get(id)?.symbol : undefined;
      const pv = sym ? meta(sym)?.pointValue : undefined;
      return pv && pv !== 1 ? { ...ANY_INSTRUMENT, pointValue: pv } : ANY_INSTRUMENT;
    },
    /** The focused chart's symbol. */
    symbol: (): string | null => {
      version();
      const id = activeId();
      return id !== null ? panes.get(id)?.symbol ?? null : null;
    },
    description(symbol: string): string {
      return meta(symbol)?.description ?? symbol;
    },
    iconUrl(symbol: string): string | null {
      return meta(symbol)?.iconUrl ?? null;
    },
    /** A stock: the order ticket counts shares, else units. */
    isStock(symbol: string): boolean {
      return meta(symbol)?.symbolType === "stock";
    },
    /** bid = ask = the last replayed price (no spread). */
    quote: (): TradingQuote | null => {
      version();
      const id = activeId();
      if (id === null) return null;
      const p = panes.get(id);
      if (!p?.last) return null;
      const m = meta(p.symbol);
      const tick = m?.mintick ?? 0.01;
      const acc = accounts.get(id);
      const last = acc && acc.symbol === p.symbol ? acc.last : Math.round(p.last.close / tick) * tick;
      return { symbol: p.symbol, bid: last, ask: last, last, minTick: tick };
    },
    /** No order book: the replay quotes one price. */
    depth: (): null => null,
    currency: (paneId: number | null = activeId()): string => {
      version();
      if (paneId === null) return "USD";
      const acc = accounts.get(paneId);
      if (acc) return acc.currency;
      const p = panes.get(paneId);
      return currencyOf(settingsOf(paneId), p ? meta(p.symbol) : null);
    },
    position(paneId: number): TradingPosition | null {
      version();
      return accountOf(paneId, false)?.position() ?? null;
    },
    /** The positions the chart draws: the replay account's one position. */
    positions(paneId: number): TradingPosition[] {
      version();
      const p = accountOf(paneId, false)?.position() ?? null;
      return p ? [p] : [];
    },
    canReverse: (): boolean => true,
    orders(paneId: number): TradingOrder[] {
      version();
      return accountOf(paneId, false)?.orders() ?? [];
    },
    executions(paneId: number): TradingExecution[] {
      version();
      return accountOf(paneId, false)?.executions() ?? [];
    },
    /** The focused chart's account cash: its initial capital and net profit. */
    balance(): number {
      version();
      const id = activeId();
      const acc = id !== null ? accountOf(id, false) : null;
      const capital = (id === null ? readDefaults() : settingsOf(id)).initialCapital;
      return capital + (acc && acc.hasExecutions ? acc.report().performance.all.netProfit : 0);
    },
    /** No free margin: the replay account trades without margin. */
    marginFree: (): null => null,
    /** Report of the focused chart's account (Replay Trading panel). */
    report(): BacktestReport | null {
      version();
      const id = activeId();
      if (id === null) return null;
      const acc = accountOf(id, false);
      return acc && acc.hasExecutions ? acc.report() : null;
    },

    // ── Commands (focused chart unless a chart is given) ─────────────────
    place: (req: OrderRequest) =>
      withActive((a) => {
        if (req.symbol.toUpperCase() === a.symbol.toUpperCase()) return a.place(req);
        // A ticket opened on another symbol than the focused chart's: the order is not for this account.
        const e: TradingEvent = { kind: "rejected", label: ORDER_LABEL[req.type], symbol: req.symbol, side: req.side, qty: req.qty, price: req.limitPrice ?? req.stopPrice, message: translate("Select a chart to trade its symbol.") };
        for (const l of listeners) l(e);
        return null;
      }),
    modify: (id: string, req: OrderRequest, paneId?: number) => withActive((a) => a.modify(id, req), paneId),
    cancel: (id: string, paneId?: number) => withActive((a) => a.cancel(id), paneId),
    /** Cancel the orders and exits of a chart, of one side or all (the DOM's "CXL"). */
    cancelAll(side: Side | null, paneId: number) {
      // The account changes at once; cancelling an order takes its brackets along: skip the ones gone.
      for (const o of this.orders(paneId)) {
        if ((!side || o.side === side) && this.orders(paneId).some((x) => x.id === o.id)) this.cancel(o.id, paneId);
      }
    },
    closePosition: (qty: number | null = null, paneId?: number) => withActive((a) => a.closePosition(qty), paneId),
    reverse: (paneId?: number) => withActive((a) => a.reverse(), paneId),
    setPositionBrackets: (tp: number | null, sl: number | null, paneId?: number) => withActive((a) => a.setPositionBrackets(tp, sl), paneId),
    setPositionExitLevels: (levels: ExitLevel[], paneId?: number) => withActive((a) => a.setPositionExitLevels(levels), paneId),
    onEvent(fn: (e: TradingEvent) => void): () => void {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },

    // ── Settings ─────────────────────────────────────────────────────────
    settings: (paneId = activeId()): ReplaySettings => {
      version();
      return paneId === null ? readDefaults() : settingsOf(paneId);
    },
    setSettings(s: ReplaySettings, paneId = activeId()) {
      if (paneId === null) return;
      settingsByPane.set(paneId, s);
      const acc = accounts.get(paneId);
      if (acc) {
        const p = panes.get(paneId);
        acc.applySettings(s, currencyOf(s, p ? meta(p.symbol) : null));
      }
      bump();
    },
    /** A change made in the settings dialog: an undo step when the window
     *  has an undo history (see setSettingsUndo), else applied directly. */
    changeSettings(s: ReplaySettings, label: string, paneId = activeId()) {
      if (paneId === null) return;
      const before = settingsOf(paneId);
      if (undoSink) undoSink(paneId, before, s, label);
      else this.setSettings(s, paneId);
    },
    /** The window's undo history records the settings changes (App). */
    setSettingsUndo(fn: typeof undoSink) {
      undoSink = fn;
    },
    saveDefaults(s: ReplaySettings) {
      kv.setItem(DEFAULTS_KEY, JSON.stringify(s));
    },
    factoryDefaults: (): ReplaySettings => ({ ...DEFAULT_REPLAY_SETTINGS }),

    // ── End of session ───────────────────────────────────────────────────
    results,
    dismissResult(id: number) {
      setResults((r) => r.filter((x) => x.id !== id));
    },
  };
}) satisfies Broker;
