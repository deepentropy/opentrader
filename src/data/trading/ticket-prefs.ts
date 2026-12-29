/*
 * The order ticket's last choices: the quantity, the order type, the broker's ticket fields and the time in force the
 * next order starts from. Kept apart from the ticket's state (trading-ui.ts), which asks the brokers: the broker
 * plugin reads these choices for the orders it sends, and would import that state back.
 */
import { createRoot } from "solid-js";
import { persisted } from "../persisted";
import type { OrderType } from "./types";

export type TicketPrefs = { qty: string; orderType: OrderType; fields?: Record<string, string>; duration?: string };
const DEFAULT_PREFS: TicketPrefs = { qty: "1", orderType: "market" };

// The ticket's choices follow every window.
export const [ticketPrefs, setTicketPrefs] = createRoot(() =>
  persisted<TicketPrefs>("ot:order-ticket:prefs", {
    parse: (raw) => ({ ...DEFAULT_PREFS, ...((JSON.parse(raw) as Partial<TicketPrefs> | null) ?? {}) }),
    default: DEFAULT_PREFS,
    sync: true,
  }),
);

/** Quantity the next order starts with (the ticket's last one): the chart's
 *  one-click Buy / Sell buttons use it (reactive). */
export function ticketQty(): number {
  const q = Number(ticketPrefs().qty);
  return Number.isFinite(q) && q > 0 ? q : 1;
}

/** The broker ticket fields' last picked values (a product type): the next orders start from them, the chart's
 *  one-click orders too. */
export function ticketFieldPrefs(): Record<string, string> {
  return ticketPrefs().fields ?? {};
}

/** The time in force last picked (#349): the next orders start from it when the broker takes it for their type. */
export function ticketDurationPref(): string | undefined {
  return ticketPrefs().duration;
}

/** The quantity of the next orders (chart Buy / Sell quantity calculator). */
export function setTicketQty(qty: number) {
  setTicketPrefs({ ...ticketPrefs(), qty: String(qty) });
}
