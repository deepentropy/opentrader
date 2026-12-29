/*
 * Which broker each operation of the trading front goes to: the replay broker for a chart in Bar Replay, the broker
 * plugin's for any other; without a chart, the focused one's. Both brokers are faked: each answers with its own name
 * and records what it was asked.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => {
  type Call = [who: string, op: string, args: unknown[]];
  const calls: Call[] = [];
  const listeners = { replay: new Set<unknown>(), plugin: new Set<unknown>() };
  /** A broker whose every operation records its call and answers "<who>.<op>". */
  const fake = (who: "replay" | "plugin", ops: string[]) => {
    const out: Record<string, (...args: unknown[]) => unknown> = {};
    for (const op of ops) {
      out[op] = (...args: unknown[]) => {
        calls.push([who, op, args]);
        return `${who}.${op}`;
      };
    }
    out.version = () => (who === "replay" ? 10 : 3);
    // The front reads a chart's orders to cancel them one by one in replay.
    out.orders = (...args: unknown[]) => {
      calls.push([who, "orders", args]);
      return [];
    };
    out.onEvent = (fn: unknown) => {
      listeners[who].add(fn);
      return () => listeners[who].delete(fn);
    };
    return out;
  };
  const both = [
    "activePane",
    "tradability",
    "capabilities",
    "instrument",
    "symbol",
    "description",
    "iconUrl",
    "isStock",
    "quote",
    "currency",
    "balance",
    "position",
    "positions",
    "canReverse",
    "executions",
    "place",
    "modify",
    "cancel",
    "closePosition",
    "reverse",
    "setPositionBrackets",
    "setPositionExitLevels",
  ];
  return {
    calls,
    listeners,
    replay: fake("replay", both),
    plugin: fake("plugin", [...both, "depth", "watchDepth", "marginFree", "preview", "cancelAll", "trades"]),
    /** The charts in Bar Replay, replay on in the focused tab, and its focused chart. */
    inReplay: new Set<number>(),
    enabled: false,
    active: null as number | null,
    focused: [] as [where: string, id: unknown][],
  };
});

vi.mock("../../replay", () => ({
  isPaneInReplay: (id: number) => world.inReplay.has(id),
  replayEnabled: () => world.enabled,
  replayActivePane: () => world.active,
  setReplayActivePane: (id: number) => world.focused.push(["replay", id]),
}));
vi.mock("../../strategy-tester-store", () => ({ strategyTester: { setActiveChartId: (id: string) => world.focused.push(["charts", id]) } }));
vi.mock("../plugin-broker", () => ({ pluginBroker: world.plugin }));
vi.mock("../replay-broker", () => ({ replayBroker: world.replay }));

import { broker, brokerOf, focusPane, tradesOn } from "../broker";
import { pluginBroker } from "../plugin-broker";
import { replayBroker } from "../replay-broker";
import type { ExitLevel, OrderRequest, TradingEvent } from "../types";

const REPLAY_PANE = 1;
const LIVE_PANE = 2;
const REQ: OrderRequest = { symbol: "NASDAQ:AAPL", side: "buy", type: "limit", qty: 1, limitPrice: 100, stopPrice: null, takeProfit: null, stopLoss: null };
const LEVELS: ExitLevel[] = [{ qty: 1, takeProfit: 110, stopLoss: 90 }];

type Who = "replay" | "plugin";
/** An operation, how the front is asked for it, and the first arguments its broker receives. */
type Op = [name: string, ask: () => unknown, args: unknown[]];

/** Operations on the focused chart. */
const FOCUSED: Op[] = [
  ["activePane", () => broker.activePane(), []],
  ["tradability", () => broker.tradability(), []],
  ["capabilities", () => broker.capabilities(), []],
  ["instrument", () => broker.instrument(), [undefined]],
  ["symbol", () => broker.symbol(), []],
  ["description", () => broker.description("NASDAQ:AAPL"), ["NASDAQ:AAPL"]],
  ["iconUrl", () => broker.iconUrl("NASDAQ:AAPL"), ["NASDAQ:AAPL"]],
  ["isStock", () => broker.isStock("NASDAQ:AAPL"), ["NASDAQ:AAPL"]],
  ["quote", () => broker.quote(), []],
  ["currency", () => broker.currency(), [undefined]],
  ["balance", () => broker.balance(), []],
  ["canReverse", () => broker.canReverse(), []],
  ["place", () => broker.place(REQ), [REQ]],
  ["modify", () => broker.modify("o1", REQ), ["o1", REQ, undefined]],
  ["cancel", () => broker.cancel("o1"), ["o1", undefined]],
  ["reverse", () => broker.reverse(), [undefined]],
  ["closePosition", () => broker.closePosition(), [null, undefined]],
  ["setPositionBrackets", () => broker.setPositionBrackets(110, 90), [110, 90, undefined]],
  ["setPositionExitLevels", () => broker.setPositionExitLevels(LEVELS), [LEVELS, undefined]],
];

/** Operations on a given chart. */
const ofPane = (pane: number): Op[] => [
  ["capabilities", () => broker.capabilities(pane), []],
  ["instrument", () => broker.instrument(pane), [pane]],
  ["currency", () => broker.currency(pane), [pane]],
  ["position", () => broker.position(pane), [pane]],
  ["positions", () => broker.positions(pane), [pane]],
  ["canReverse", () => broker.canReverse(pane), []],
  ["executions", () => broker.executions(pane), [pane]],
  ["modify", () => broker.modify("o1", REQ, pane), ["o1", REQ, pane]],
  ["cancel", () => broker.cancel("o1", pane), ["o1", pane]],
  ["reverse", () => broker.reverse(pane), [pane]],
  ["closePosition", () => broker.closePosition(2, pane, "p9"), [2, pane]],
  ["setPositionBrackets", () => broker.setPositionBrackets(110, 90, pane, "p9"), [110, 90, pane]],
  ["setPositionExitLevels", () => broker.setPositionExitLevels(LEVELS, pane, "p9"), [LEVELS, pane]],
];

/** Ask the front and give its answer with the calls the brokers received. */
function asked(ask: () => unknown) {
  world.calls.length = 0;
  const answer = ask();
  return { answer, calls: [...world.calls] };
}

function expectRouted(ops: Op[], who: Who) {
  for (const [name, ask, args] of ops) {
    const { answer, calls } = asked(ask);
    expect(calls.map(([w, op]) => `${w}.${op}`), name).toEqual([`${who}.${name}`]);
    expect(calls[0][2].slice(0, args.length), name).toEqual(args);
    expect(answer, name).toBe(`${who}.${name}`);
  }
}

function setReplay(enabled: boolean, active: number | null, panes: number[]) {
  world.enabled = enabled;
  world.active = active;
  world.inReplay = new Set(panes);
}

beforeEach(() => {
  world.calls.length = 0;
  world.focused.length = 0;
});

describe("replay off", () => {
  beforeEach(() => setReplay(false, null, []));

  it("sends the focused chart's operations to the broker plugin", () => {
    expect(brokerOf()).toBe(pluginBroker);
    expectRouted(FOCUSED, "plugin");
  });

  it("sends every chart's operations to the broker plugin", () => {
    for (const pane of [REPLAY_PANE, LIVE_PANE]) {
      expect(brokerOf(pane)).toBe(pluginBroker);
      expectRouted(ofPane(pane), "plugin");
      expect(asked(() => broker.orders(pane))).toEqual({ answer: [], calls: [["plugin", "orders", [pane]]] });
    }
  });

  it("names the position of a hedging account to the broker plugin", () => {
    expect(asked(() => broker.closePosition(2, LIVE_PANE, "p9")).calls).toEqual([["plugin", "closePosition", [2, LIVE_PANE, "p9"]]]);
    expect(asked(() => broker.closePosition()).calls).toEqual([["plugin", "closePosition", [null, undefined, null]]]);
    expect(asked(() => broker.setPositionBrackets(110, 90, LIVE_PANE, "p9")).calls).toEqual([["plugin", "setPositionBrackets", [110, 90, LIVE_PANE, "p9"]]]);
    expect(asked(() => broker.setPositionBrackets(110, 90)).calls).toEqual([["plugin", "setPositionBrackets", [110, 90, undefined, null]]]);
    expect(asked(() => broker.setPositionExitLevels(LEVELS, LIVE_PANE, "p9")).calls).toEqual([["plugin", "setPositionExitLevels", [LEVELS, LIVE_PANE, "p9"]]]);
    expect(asked(() => broker.setPositionExitLevels(LEVELS)).calls).toEqual([["plugin", "setPositionExitLevels", [LEVELS, undefined, null]]]);
  });

  it("reads the order book and the free margin of the broker plugin", () => {
    expect(asked(() => broker.depth())).toEqual({ answer: "plugin.depth", calls: [["plugin", "depth", []]] });
    expect(asked(() => broker.marginFree())).toEqual({ answer: "plugin.marginFree", calls: [["plugin", "marginFree", []]] });
  });

  it("cancels a chart's orders through the broker plugin", () => {
    expect(asked(() => broker.cancelAll("sell", LIVE_PANE)).calls).toEqual([["plugin", "cancelAll", ["sell", LIVE_PANE]]]);
    expect(asked(() => broker.cancelAll(null, LIVE_PANE)).calls).toEqual([["plugin", "cancelAll", [null, LIVE_PANE]]]);
  });

  it("focuses a chart in the charts' own focus", () => {
    focusPane(LIVE_PANE);
    expect(world.focused).toEqual([["charts", String(LIVE_PANE)]]);
  });
});

describe("replay on, its chart focused", () => {
  beforeEach(() => setReplay(true, REPLAY_PANE, [REPLAY_PANE]));

  it("sends the focused chart's operations to the replay broker", () => {
    expect(brokerOf()).toBe(replayBroker);
    expectRouted(FOCUSED, "replay");
  });

  it("sends the operations of the chart in replay to the replay broker", () => {
    expect(brokerOf(REPLAY_PANE)).toBe(replayBroker);
    expectRouted(ofPane(REPLAY_PANE), "replay");
    expect(asked(() => broker.orders(REPLAY_PANE))).toEqual({ answer: [], calls: [["replay", "orders", [REPLAY_PANE]]] });
  });

  it("sends the operations of a chart out of replay to the broker plugin", () => {
    expect(brokerOf(LIVE_PANE)).toBe(pluginBroker);
    expectRouted(ofPane(LIVE_PANE), "plugin");
    expect(asked(() => broker.orders(LIVE_PANE))).toEqual({ answer: [], calls: [["plugin", "orders", [LIVE_PANE]]] });
    expect(asked(() => broker.closePosition(2, LIVE_PANE, "p9")).calls).toEqual([["plugin", "closePosition", [2, LIVE_PANE, "p9"]]]);
    expect(asked(() => broker.cancelAll("buy", LIVE_PANE)).calls).toEqual([["plugin", "cancelAll", ["buy", LIVE_PANE]]]);
  });

  it("has no order book and no free margin, and asks the broker plugin for neither", () => {
    const depth = asked(() => broker.depth());
    expect(depth.answer).toBeNull();
    expect(depth.calls.filter(([who]) => who === "plugin")).toEqual([]);
    const margin = asked(() => broker.marginFree());
    expect(margin.answer).toBeNull();
    expect(margin.calls.filter(([who]) => who === "plugin")).toEqual([]);
  });

  it("does not cancel the orders of the chart in replay through the broker plugin", () => {
    expect(asked(() => broker.cancelAll(null, REPLAY_PANE)).calls.filter(([who]) => who === "plugin")).toEqual([]);
  });

  it("focuses the chart in replay in the replay, another chart in the charts' own focus", () => {
    focusPane(REPLAY_PANE);
    focusPane(LIVE_PANE);
    expect(world.focused).toEqual([
      ["replay", REPLAY_PANE],
      ["charts", String(LIVE_PANE)],
    ]);
  });
});

describe("replay on, none of its charts focused", () => {
  beforeEach(() => setReplay(true, null, [REPLAY_PANE]));

  it("sends the focused chart's operations to the broker plugin", () => {
    expect(brokerOf()).toBe(pluginBroker);
    expectRouted(FOCUSED, "plugin");
    expect(asked(() => broker.depth()).answer).toBe("plugin.depth");
    expect(asked(() => broker.marginFree()).answer).toBe("plugin.marginFree");
  });

  it("still sends the operations of the chart in replay to the replay broker", () => {
    expect(brokerOf(REPLAY_PANE)).toBe(replayBroker);
    expectRouted(ofPane(REPLAY_PANE), "replay");
  });
});

describe("a chart in replay in a tab that is not the focused one", () => {
  // Replay is on in another tab: the focused tab is not in replay.
  beforeEach(() => setReplay(false, REPLAY_PANE, [REPLAY_PANE]));

  it("sends the focused chart's operations to the broker plugin, the chart's to the replay broker", () => {
    expectRouted(FOCUSED, "plugin");
    expectRouted(ofPane(REPLAY_PANE), "replay");
  });
});

describe("whatever the replay", () => {
  it.each([
    ["off", false, null, []],
    ["on", true, REPLAY_PANE, [REPLAY_PANE]],
  ] as const)("watches the order book and previews an order with the broker plugin (replay %s)", (_name, enabled, active, panes) => {
    setReplay(enabled, active, [...panes]);
    expect(asked(() => broker.watchDepth())).toEqual({ answer: "plugin.watchDepth", calls: [["plugin", "watchDepth", []]] });
    expect(asked(() => broker.preview(REQ))).toEqual({ answer: "plugin.preview", calls: [["plugin", "preview", [REQ]]] });
  });

  it("counts the changes of both brokers", () => {
    expect(broker.version()).toBe(13);
  });

  it("shows trading on a chart in replay, else on a chart the broker plugin trades", () => {
    setReplay(true, REPLAY_PANE, [REPLAY_PANE]);
    expect(asked(() => tradesOn(REPLAY_PANE))).toEqual({ answer: true, calls: [] });
    expect(asked(() => tradesOn(LIVE_PANE))).toEqual({ answer: "plugin.trades", calls: [["plugin", "trades", [LIVE_PANE]]] });
  });

  it("gives the events of both brokers and the app's own refusals to a listener, until it leaves", () => {
    const got: TradingEvent[] = [];
    const fn = (e: TradingEvent) => got.push(e);
    const off = broker.onEvent(fn);
    expect(world.listeners.replay.has(fn)).toBe(true);
    expect(world.listeners.plugin.has(fn)).toBe(true);
    broker.refuse({ label: "Limit", symbol: "NASDAQ:AAPL", side: "buy", qty: 1, price: 100, message: "No." });
    expect(got).toEqual([{ kind: "rejected", label: "Limit", symbol: "NASDAQ:AAPL", side: "buy", qty: 1, price: 100, message: "No." }]);
    off();
    expect(world.listeners.replay.size).toBe(0);
    expect(world.listeners.plugin.size).toBe(0);
    broker.refuse({ label: "Limit", symbol: "NASDAQ:AAPL", side: "buy", qty: 1, price: 100 });
    expect(got).toHaveLength(1);
  });
});
