/*
 * An order goes to the symbol the ticket shows, or nowhere. Orders are sent to the focused chart's ticker, and the
 * account manager opens the ticket on a position's symbol ("Create new order…"): an order for another symbol than the
 * chart's is refused, by the connected broker and by Bar Replay's paper account, and not previewed.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";

const sent = vi.hoisted(() => ({ places: [] as { ticker: string; side: string; qty: number }[], previews: 0, modifies: 0 }));
const ok = <T>(data?: T) => Promise.resolve({ status: "ok" as const, data: data as T });

vi.mock("../../../bindings", () => ({
  events: {},
  commands: {
    brokerSetActive: () =>
      ok({
        version: 1,
        brokers: [],
        active: "ibkr",
        activeName: "Interactive Brokers",
        pluginConnected: true,
        // The broker plugin is the data plugin too: its tickers are the symbols of its exchange.
        dataExchange: "IBKR",
        dataExchanges: [],
        tradingEnabled: true,
        notices: [],
        state: {
          connected: true,
          positionMode: "netting",
          account: { id: "DU1", currency: "USD", isDemo: true },
          positions: [{ id: "272093", ticker: "MSFT", side: "buy", qty: 10, avgPrice: 400 }],
          orders: [{ id: "17:9", ticker: "MSFT", side: "buy", type: "limit", qty: 5, filledQty: 0, limitPrice: 390, status: "working" }],
          executions: [],
        },
      }),
    brokerResolveSymbol: (symbol: string) => ok(symbol.split(":")[1]),
    brokerPlace: (ticket: { ticker: string; side: string; qty: number }) => (sent.places.push(ticket), ok("1")),
    brokerPreviewOrder: () => (sent.previews++, ok({ sections: [] })),
    brokerModify: () => (sent.modifies++, ok()),
  },
}));

import { describeTicket, buildTicket } from "../../../window/trading/ticket";
import { strategyTester } from "../../strategy-tester-store";
import { broker } from "../broker";
import { pluginBroker } from "../plugin-broker";
import { tradingUi } from "../trading-ui";
import type { OrderRequest, TradingEvent } from "../types";

const PANE = 7;
const ORDER: OrderRequest = { symbol: "IBKR:AAPL", side: "buy", type: "market", qty: 1, limitPrice: null, stopPrice: null, takeProfit: null, stopLoss: null };

beforeAll(async () => {
  // One chart, focused, on AAPL.
  pluginBroker.registerChart(PANE, () => "IBKR:AAPL");
  strategyTester.setActiveChartId(String(PANE));
  await pluginBroker.setActive("ibkr");
  pluginBroker.trades(PANE); // asks the chart's ticker
  await new Promise((r) => setTimeout(r, 0));
});

describe("Create new order… on a position of another symbol than the focused chart's", () => {
  it("does not send the order the ticket shows for MSFT to AAPL", async () => {
    expect(broker.symbol()).toBe("IBKR:AAPL");
    const position = pluginBroker.account()!.positions[0];
    // The menu row of the MSFT position (AccountManager.tsx positionMenu).
    tradingUi.openOrderTicket({ symbol: pluginBroker.chartSymbolFor(position.ticker) ?? undefined });
    const draft = { ...tradingUi.draft()!, orderType: "market" as const, qty: "1" };
    // What the ticket shows: its title is the draft's symbol, its button this line.
    expect(draft.symbol).toBe("IBKR:MSFT");
    expect(describeTicket(draft, 2)).toBe("1 MSFT MARKET");
    const req = buildTicket(draft, null);
    if (typeof req === "string") throw new Error(req);
    expect(req.symbol).toBe("IBKR:MSFT");
    const refused: TradingEvent[] = [];
    const off = broker.onEvent((e) => refused.push(e));
    broker.place(req);
    expect(await pluginBroker.preview(req)).toBe("Select a chart to trade its symbol.");
    off();
    // Never to another ticker, and the user is told.
    expect(sent.places).toEqual([]);
    expect(sent.previews).toBe(0);
    expect(refused).toMatchObject([{ kind: "rejected", symbol: "IBKR:MSFT", message: "Select a chart to trade its symbol." }]);
  });

  it("sends an order made for the focused chart's symbol", () => {
    broker.place({ ...ORDER, symbol: "ibkr:aapl" });
    expect(sent.places.map((t) => t.ticker)).toEqual(["AAPL"]);
  });

  it("does not modify an order of another symbol with the chart's ticker", () => {
    const o = { ...ORDER, symbol: "IBKR:MSFT", type: "limit" as const, qty: 5, limitPrice: 391 };
    pluginBroker.modify("17:9", o, PANE);
    expect(sent.modifies).toBe(0);
  });

  it("knows which positions the ticket can trade as it is", () => {
    expect(pluginBroker.focusedOn("AAPL")).toBe(true);
    expect(pluginBroker.focusedOn("MSFT")).toBe(false);
  });
});
