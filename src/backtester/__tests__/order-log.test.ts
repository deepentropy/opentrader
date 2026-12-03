/**
 * Script Lab's order log (#444): the events the broker records when a run keeps it (placed, changed, cancelled,
 * refused with their reason), none when it does not.
 */
import { describe, expect, it } from "vitest";
import type { Broker } from "../broker";
import { runBacktest, type StrategyDefinition } from "../run";
import type { Bar, StrategyProperties } from "../types";

const DAY = 86_400;
function bar(i: number, open: number, high: number, low: number, close: number): Bar {
  return { time: 1_704_067_200 + i * DAY, open, high, low, close, volume: 1000 };
}
const rising = (n: number) => Array.from({ length: n }, (_, i) => bar(i, 100 + 2 * i, 101.5 + 2 * i, 98.5 + 2 * i, 101 + 2 * i));

function run(bars: Bar[], onBar: (i: number, s: Broker) => void, properties: Partial<StrategyProperties> = {}, orderLog = true) {
  const def: StrategyDefinition = {
    key: "test",
    title: "test",
    source: { id: "", name: "", author: "" },
    properties,
    defaultInputs: {},
    inputs: [],
    setup: () => onBar,
  };
  return runBacktest(bars, def, { orderLog });
}

describe("order log", () => {
  it("is not kept unless the run asks for it", () => {
    const r = run(rising(4), (i, s) => i === 0 && s.entry("L", "long", { qty: 1 }), {}, false);
    expect(r.orderLog).toBeUndefined();
  });

  it("records a placed entry once, a changed price, and a cancel", () => {
    const r = run(rising(5), (i, s) => {
      if (i === 0 || i === 1) s.entry("B", "long", { qty: 1, limit: 50 });
      if (i === 2) s.entry("B", "long", { qty: 1, limit: 51 });
      if (i === 3) s.cancel("B");
    });
    expect(r.orderLog?.map((e) => [e.bar, e.kind, e.id, e.order, e.price, e.reason])).toEqual([
      [0, "placed", "B", "entry", 50, undefined],
      [2, "changed", "B", "entry", 51, undefined],
      [3, "cancelled", "B", "entry", undefined, "cancel"],
    ]);
    expect(r.orderLog?.[0].time).toBe(rising(1)[0].time * 1000);
  });

  it("records a pyramiding refusal once while it lasts", () => {
    const r = run(rising(6), (_i, s) => {
      s.entry("L", "long", { qty: 1 });
    });
    const refused = r.orderLog?.filter((e) => e.kind === "refused") ?? [];
    expect(refused).toHaveLength(1);
    expect(refused[0]).toMatchObject({ id: "L", reason: "pyramiding" });
  });

  it("records the exits cancelled when the position closes", () => {
    const r = run(rising(6), (i, s) => {
      if (i === 0) s.entry("L", "long", { qty: 1 });
      if (i >= 1 && i <= 2) s.exit("X", { fromEntry: "L", limit: 500, stop: 1 });
      if (i === 3) s.close("L");
    });
    const kinds = r.orderLog?.map((e) => [e.kind, e.id, e.order, e.reason]);
    expect(kinds).toContainEqual(["placed", "X", "exit", undefined]);
    expect(kinds).toContainEqual(["placed", "L", "close", undefined]);
    expect(kinds).toContainEqual(["cancelled", "X", "exit", "flat"]);
  });
});
