/*
 * The broker the trading UI talks to: the replay broker on a chart in Bar Replay (paper trading), else the broker
 * plugin the user connected (#315). The order ticket, the DOM and the toasts follow the focused chart; the chart
 * trading lines ask for their own chart (`paneId`).
 */
import { isPaneInReplay, replayActivePane, replayEnabled, setReplayActivePane } from "../replay";
import { strategyTester } from "../strategy-tester-store";
import { pluginBroker } from "./plugin-broker";
import { replayBroker } from "./replay-broker";
import type { ExitLevel, OrderRequest, Side, TradingEvent } from "./types";

/** The broker of a chart (none given: of the focused one). */
export function brokerOf(paneId?: number | null) {
  if (paneId != null) return isPaneInReplay(paneId) ? replayBroker : pluginBroker;
  return replayEnabled() && replayActivePane() !== null ? replayBroker : pluginBroker;
}

/** A chart shows trading (its lines, the Buy / Sell buttons): in replay, or traded through the connected broker. */
export const tradesOn = (paneId: number) => isPaneInReplay(paneId) || pluginBroker.trades(paneId);

/** Make a chart the focused one of its broker (its Buy / Sell buttons clicked). */
export function focusPane(paneId: number) {
  if (isPaneInReplay(paneId)) setReplayActivePane(paneId);
  else strategyTester.setActiveChartId(String(paneId));
}

const refusals = new Set<(e: TradingEvent) => void>();

/** The current broker, read through: every call goes to `brokerOf` its chart. */
export const broker = {
  version: () => replayBroker.version() + pluginBroker.version(),
  activePane: () => brokerOf().activePane(),
  tradability: () => brokerOf().tradability(),
  /** What the broker of a chart (none given: of the focused one) supports. */
  capabilities: (paneId?: number | null) => brokerOf(paneId).capabilities(),
  /** How the ticker of a chart (none given: of the focused one) trades: lots, point value, the broker's ticket fields. */
  instrument: (paneId?: number | null) => brokerOf(paneId).instrument(paneId),
  symbol: () => brokerOf().symbol(),
  description: (symbol: string) => brokerOf().description(symbol),
  iconUrl: (symbol: string) => brokerOf().iconUrl(symbol),
  isStock: (symbol: string) => brokerOf().isStock(symbol),
  quote: () => brokerOf().quote(),
  /** The focused chart's order book: the connected broker's (`broker.depth`); none in replay, which quotes one price. */
  depth: () => (brokerOf() === pluginBroker ? pluginBroker.depth() : null),
  /** A DOM tab shows the order book (until the returned function is called). */
  watchDepth: () => pluginBroker.watchDepth(),
  currency: (paneId?: number | null) => brokerOf(paneId).currency(paneId ?? undefined),
  /** The account's cash: the replay account's capital and net profit, or the broker's balance. */
  balance: () => brokerOf().balance(),
  /** The account's free margin (the ticket's "Margin used"); null when the broker doesn't say (the replay account
   *  trades without margin). */
  marginFree: () => (brokerOf() === pluginBroker ? pluginBroker.marginFree() : null),
  /** The focused chart's broker previews the order before it is sent (capability `orderPreview`). */
  preview: (req: OrderRequest) => pluginBroker.preview(req),
  position: (paneId: number) => brokerOf(paneId).position(paneId),
  /** The positions a chart draws, each on its own line: a hedging account's several positions of its ticker (#446),
   *  else its one position. */
  positions: (paneId: number) => brokerOf(paneId).positions(paneId),
  /** The chart's position may be reversed (not in a hedging account). */
  canReverse: (paneId?: number) => brokerOf(paneId).canReverse(),
  orders: (paneId: number) => brokerOf(paneId).orders(paneId),
  executions: (paneId: number) => brokerOf(paneId).executions(paneId),
  place: (req: OrderRequest) => brokerOf().place(req),
  modify: (id: string, req: OrderRequest, paneId?: number) => brokerOf(paneId).modify(id, req, paneId),
  cancel: (id: string, paneId?: number) => brokerOf(paneId).cancel(id, paneId),
  /** Cancel the orders and exits of a chart, of one side or all (the DOM's "CXL"). */
  cancelAll: (side: Side | null, paneId: number) => {
    if (brokerOf(paneId) === pluginBroker) return pluginBroker.cancelAll(side, paneId);
    // The replay account changes at once; cancelling an order takes its brackets along: skip the ones gone.
    for (const o of replayBroker.orders(paneId)) {
      if ((!side || o.side === side) && replayBroker.orders(paneId).some((x) => x.id === o.id)) replayBroker.cancel(o.id, paneId);
    }
  },
  /** `positionId`: one of the positions the chart draws (#446); none, the chart's position. */
  closePosition: (qty: number | null = null, paneId?: number, positionId: string | null = null) =>
    brokerOf(paneId) === pluginBroker ? pluginBroker.closePosition(qty, paneId, positionId) : replayBroker.closePosition(qty, paneId),
  reverse: (paneId?: number) => brokerOf(paneId).reverse(paneId),
  setPositionBrackets: (tp: number | null, sl: number | null, paneId?: number, positionId: string | null = null) =>
    brokerOf(paneId) === pluginBroker ? pluginBroker.setPositionBrackets(tp, sl, paneId, positionId) : replayBroker.setPositionBrackets(tp, sl, paneId),
  /** The position's exit levels (#330), in place of its take profit / stop loss. */
  setPositionExitLevels: (levels: ExitLevel[], paneId?: number, positionId: string | null = null) =>
    brokerOf(paneId) === pluginBroker ? pluginBroker.setPositionExitLevels(levels, paneId, positionId) : replayBroker.setPositionExitLevels(levels, paneId),
  onEvent(fn: (e: TradingEvent) => void): () => void {
    const offReplay = replayBroker.onEvent(fn);
    const offPlugin = pluginBroker.onEvent(fn);
    refusals.add(fn);
    return () => {
      offReplay();
      offPlugin();
      refusals.delete(fn);
    };
  },
  /** An order the app refused before sending it (a dragged line at a price not valid, #370): the rejection toast. */
  refuse(e: Omit<TradingEvent, "kind">) {
    for (const fn of refusals) fn({ ...e, kind: "rejected" });
  },
};
