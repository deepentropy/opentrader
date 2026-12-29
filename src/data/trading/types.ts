/*
 * Broker-neutral trading types: what the order ticket, the toasts, the chart
 * trading lines and the dialogs read from a broker, and what a broker must
 * offer them (`Broker`): the replay broker (paper trading in Bar Replay) and
 * a broker plugin's account both do.
 */
import type { DepthBook } from "./depth-book";

export type Side = "buy" | "sell";
export type OrderType = "market" | "limit" | "stop" | "stopLimit";

/** One exit level of an order or a position (#330): a part of its quantity with its own take profit and stop loss.
 *  `id` is the broker's (the level's bracket lines and cancels name it); a request leaves it out. */
export type ExitLevel = { id?: string; qty: number; takeProfit: number | null; stopLoss: number | null };

/** A working order. Brackets of an order (take profit / stop loss) are their
 *  own orders with `parentId` set. */
export type TradingOrder = {
  id: string;
  symbol: string;
  side: Side;
  type: OrderType;
  /** What is left to fill. */
  qty: number;
  /** What was already filled when `qty` was read (a connected broker's order). */
  filledQty?: number;
  limitPrice: number | null;
  stopPrice: number | null;
  /** "order": a placed order; "tp" / "sl": a bracket of an order or of the
   *  position (`parentId` = the order id, or the position id). */
  kind: "order" | "tp" | "sl";
  parentId: string | null;
  /** The brackets an order carries until it fills. */
  takeProfit: number | null;
  stopLoss: number | null;
  /** Stop-limit: its stop was reached, only the limit works. */
  stopTriggered?: boolean;
  /** Its exit levels, in place of one take profit / stop loss (#330). */
  exitLevels?: ExitLevel[];
  /** A bracket of an exit level: the level's id. */
  levelId?: string;
};

export type TradingPosition = {
  id: string;
  symbol: string;
  side: Side;
  /** Absolute quantity. */
  qty: number;
  avgPrice: number;
  /** Unrealized profit at the last price, account currency. */
  pl: number;
  takeProfit: number | null;
  stopLoss: number | null;
  /** Its exit levels, in place of one take profit / stop loss (#330). */
  exitLevels?: ExitLevel[];
};

/** Parent id of a position's brackets: "position", the chart's one position; "position@<id>", one of the positions
 *  of a hedging account, each drawn on its own (#446). */
export const positionParent = (positionId?: string | null): string => (positionId ? `position@${positionId}` : "position");

/** The position a bracket's parent names: "" the chart's one position, the broker's id for a hedging account's
 *  position, null when the parent is an order. */
export function parentPosition(parentId: string | null | undefined): string | null {
  if (parentId === "position") return "";
  return parentId?.startsWith("position@") ? parentId.slice("position@".length) : null;
}

export type TradingExecution = {
  id: string;
  symbol: string;
  side: Side;
  qty: number;
  price: number;
  /** UNIX seconds. */
  time: number;
};

export type TradingQuote = {
  symbol: string;
  bid: number | null;
  ask: number | null;
  last: number | null;
  minTick: number;
};

/** What the order ticket sends. */
export type OrderRequest = {
  symbol: string;
  side: Side;
  type: OrderType;
  qty: number;
  limitPrice: number | null;
  stopPrice: number | null;
  takeProfit: number | null;
  stopLoss: number | null;
  /** The values picked in the broker's own ticket fields (a product type); left out, the last ones picked. */
  fields?: Record<string, string>;
  /** The time in force picked (a broker duration id); left out, the last one picked or the broker's default. */
  duration?: string;
  /** The broker's preview id of an order the user confirmed on the confirmation page. */
  confirmId?: string;
  /** A modified order: what was filled when its `qty` (what is left) was read. */
  filledQty?: number;
  /** Exit levels (#330), in place of `takeProfit` / `stopLoss` (then null): each its quantity, take profit and stop
   *  loss. */
  exitLevels?: ExitLevel[];
};

/** Order notifications (toasts). `label`: "Market", "Limit", "Stop",
 *  "Stop Limit", "Take Profit", "Stop Loss". */
export type TradingEvent = {
  kind: "placed" | "executed" | "modified" | "cancelled" | "rejected";
  label: string;
  symbol: string;
  side: Side;
  qty: number;
  /** The order price (none for a market order). */
  price: number | null;
  message?: string;
};

export const ORDER_LABEL: Record<OrderType, string> = {
  market: "Market",
  limit: "Limit",
  stop: "Stop",
  stopLimit: "Stop Limit",
};

/** What a broker supports (#320, see capabilities.ts). */
export type TradingCapabilities = {
  /** Order types, in the ticket's order. */
  orderTypes: OrderType[];
  /** Take profit / stop loss on a new order. */
  brackets: boolean;
  /** Take profit / stop loss on an open position. */
  positionBrackets: boolean;
  /** Close part of a position. */
  partialClose: boolean;
  /** Modify a working order's price or quantity. */
  modifyOrders: boolean;
  /** Order price rules (#370, see price-rules.ts): a stop / the stop of a stop limit may sit on either side of the
   *  market; a limit may not cross it. */
  stopOrdersBothSides: boolean;
  stopLimitOrdersBothSides: boolean;
  strictLimitPrice: boolean;
  /** The broker previews an order before it is sent (its commission, margin…): the ticket's confirmation page. */
  orderPreview: boolean;
  /** Several exit levels on an order or a position, each a part of its quantity with its own take profit and stop loss
   *  (#330); at most `maxExitLevels`. */
  exitLevels: boolean;
  maxExitLevels: number;
};

/** A choice the broker needs with each order (a product type, trading outside regular hours…): a selector or a
 *  checkbox ("true" / "false") in the order ticket, for the order types it names (all: null) and, when it is about an
 *  exit, while that exit is on. */
export type TicketField = {
  id: string;
  label: string;
  kind: "select" | "checkbox";
  options: { value: string; label: string }[];
  default: string;
  orderTypes: OrderType[] | null;
  exit: "tp" | "sl" | null;
};

/** A time in force the broker takes (#349): its id goes with the order, the label shows in the ticket. */
export type TicketDuration = { id: string; label: string; orderTypes: OrderType[] | null; default: boolean };

/** How the ticket's ticker trades: the quantities the broker takes (units) and the money one unit moves by a point. */
export type Instrument = {
  qtyMin: number | null;
  /** Orders are whole multiples of it: the lot size. */
  qtyStep: number | null;
  qtyMax: number | null;
  pointValue: number;
  fields: TicketField[];
  /** Its times in force; none: the broker's own, and the ticket shows no selector. */
  durations: TicketDuration[];
  /** The margin an order takes as a share of its value (the ticket's "Margin used"); null: the broker doesn't say. */
  marginRate: number | null;
};

/** What the order ticket shows instead of the form when trading is off. */
export type Tradability = { ok: boolean; reason: "ok" | "launch" | "symbol" | "loading"; title: string; text: string };

/**
 * A broker, as the trading front asks it (broker.ts picks one per call: the chart's, else the focused chart's). A
 * broker has its own focused chart; an operation without a chart is for that one. An operation added here must be
 * given by both brokers: each is checked against this list where it is made.
 */
export interface Broker {
  /** Bumped on every change its readers depend on. */
  version: () => number;
  /** Its focused chart. */
  activePane: () => number | null;
  /** Whether the focused chart can be traded; when not, what the ticket says. */
  tradability: () => Tradability;
  capabilities: () => TradingCapabilities;
  /** How the ticker of a chart (none given: of the focused one) trades. */
  instrument: (paneId?: number | null) => Instrument;
  /** The focused chart's symbol. */
  symbol: () => string | null;
  description: (symbol: string) => string;
  iconUrl: (symbol: string) => string | null;
  /** A stock: the order ticket counts shares, else units. */
  isStock: (symbol: string) => boolean;
  /** The focused chart's bid, ask and last price. */
  quote: () => TradingQuote | null;
  /** The focused chart's order book; null when the broker has none. */
  depth: () => DepthBook | null;
  /** The account currency of a chart (none given: of the focused one). */
  currency: (paneId?: number) => string;
  /** The account's cash. */
  balance: () => number;
  /** The account's free margin; null when the broker doesn't say. */
  marginFree: () => number | null;
  /** The chart's position, as the ticket and the DOM read it: one, netted. */
  position: (paneId: number) => TradingPosition | null;
  /** The positions the chart draws, each on its own line (#446). */
  positions: (paneId: number) => TradingPosition[];
  /** A position may be reversed. */
  canReverse: () => boolean;
  /** The chart's working orders, each followed by its brackets, then the brackets of its positions. */
  orders: (paneId: number) => TradingOrder[];
  executions: (paneId: number) => TradingExecution[];

  // Commands: for the given chart, else the focused one. What comes of one is in the account's state and the events.
  /** Null: the focused chart is not tradable, nothing was sent and nothing refused. */
  place: (req: OrderRequest) => string | null;
  modify: (id: string, req: OrderRequest, paneId?: number) => void;
  /** An order, or a bracket by its line's id (its take profit or stop loss goes, or its exit level). */
  cancel: (id: string, paneId?: number) => void;
  /** Cancel the orders and exits of a chart, of one side or all. */
  cancelAll: (side: Side | null, paneId: number) => void;
  /** `qty` null: all of it. `positionId`: one of the positions the chart draws; none, the chart's position. */
  closePosition: (qty: number | null, paneId?: number, positionId?: string | null) => void;
  reverse: (paneId?: number) => void;
  setPositionBrackets: (tp: number | null, sl: number | null, paneId?: number, positionId?: string | null) => void;
  /** The position's exit levels (#330), in place of its take profit / stop loss. */
  setPositionExitLevels: (levels: ExitLevel[], paneId?: number, positionId?: string | null) => void;
  /** Order notifications, until the returned function is called. */
  onEvent: (fn: (e: TradingEvent) => void) => () => void;
}
