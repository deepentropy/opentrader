/*
 * Script Lab's order log (#444): the order events of a strategy run (placed, changed, cancelled, refused) and its fills,
 * in one list by bar.
 */
import type { BacktestReport, OrderEvent, OrderEventReason } from "../../backtester/types";

export type OrderLogKind = OrderEvent["kind"] | "filled";

export type OrderLogRow = {
  bar: number;
  /** UNIX ms. */
  time: number;
  kind: OrderLogKind;
  id: string;
  order: OrderEvent["order"];
  buy?: boolean;
  price?: number | null;
  qty?: number;
  limit?: number | null;
  stop?: number | null;
  /** An exit's distances in ticks. */
  profit?: number | null;
  loss?: number | null;
  reason?: OrderEventReason;
  /** The comment the script gave the order or its fill. */
  comment?: string;
};

/** The run's events and fills by bar; on one bar the events before the fills (an order is placed, then fills). */
export function orderLogRows(report: BacktestReport): OrderLogRow[] {
  const events: OrderLogRow[] = (report.orderLog ?? []).map((e) => ({ ...e }));
  const fills: OrderLogRow[] = report.filledOrders.map((f) => ({
    bar: f.bar,
    time: f.time,
    kind: "filled",
    id: f.id,
    order: f.entry === false ? "exit" : "entry",
    buy: f.buy,
    price: f.price,
    qty: f.qty,
    comment: f.comment && f.comment !== f.id ? f.comment : undefined,
  }));
  const out: OrderLogRow[] = [];
  let i = 0;
  let j = 0;
  // Both lists are in bar order: merged, events first on a bar.
  while (i < events.length || j < fills.length) {
    if (j >= fills.length || (i < events.length && events[i].bar <= fills[j].bar)) out.push(events[i++]);
    else out.push(fills[j++]);
  }
  return out;
}

/** The reason of an event as the order log shows it: English text the page translates, with the script function it
 *  names (`{0}`, not translated). */
export const REASON_TEXT: Record<OrderEventReason, { text: string; code?: string }> = {
  pyramiding: { text: "Pyramiding limit reached" },
  funds: { text: "Not enough funds" },
  "no-size": { text: "No valid quantity: price or equity at zero or below" },
  "allow-entry-in": { text: "It only closes the position: {0}", code: "strategy.risk.allow_entry_in" },
  "own-size": { text: "Its quantity costs more than the equity" },
  oca: { text: "OCA group" },
  reversal: { text: "The position reversed" },
  flat: { text: "The position closed" },
  "no-entry": { text: "No trade or entry left to exit" },
  cancel: { text: "Cancelled by {0}", code: "strategy.cancel" },
  "cancel-all": { text: "Cancelled by {0}", code: "strategy.cancel_all" },
  "risk-halt": { text: "A risk rule stopped trading for the day" },
};

export const KIND_TEXT: Record<OrderLogKind, string> = {
  placed: "Placed",
  changed: "Changed",
  filled: "Filled",
  cancelled: "Cancelled",
  refused: "Refused",
};
