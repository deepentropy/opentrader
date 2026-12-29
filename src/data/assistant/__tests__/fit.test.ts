import { describe, expect, it } from "vitest";
import { CHAT_ROOM, fitMessages, LEFT_OUT, shortResult, tokens, type WireMessage } from "../fit";

const user = (content: string): WireMessage => ({ role: "user", content });
const said = (content: string): WireMessage => ({ role: "assistant", content });
const step = (id: string, content: string): WireMessage[] => [
  { role: "assistant", content: null, tool_calls: [{ id, type: "function", function: { name: "list_indicators", arguments: "{}" } }] },
  { role: "tool", tool_call_id: id, content },
];
const count = (ms: WireMessage[]) => ms.reduce((n, m) => n + tokens(m.content ?? ""), 0);
const words = (n: number) => "abc ".repeat(n);

describe("the chat in the model's context", () => {
  it("a chat that fits is sent as it is", () => {
    const ms = [user("Show apple"), ...step("a", words(300)), said("Done.")];
    expect(fitMessages(ms, CHAT_ROOM)).toEqual(ms);
  });

  it("the results of earlier questions go first, the words stay", () => {
    const ms = [user("one"), ...step("a", words(2000)), said("Found."), user("two"), ...step("b", words(2000))];
    const out = fitMessages(ms, CHAT_ROOM);
    expect(out.map((m) => m.role)).toEqual(ms.map((m) => m.role));
    expect(out[2].content).toBe(LEFT_OUT);
    expect(out[3].content).toBe("Found.");
    expect(out[6].content).toBe(ms[6].content);
    // The chat itself is not changed.
    expect(ms[2].content).toBe(words(2000));
  });

  it("then the earliest questions whole: what is left starts with a question", () => {
    const ms = Array.from({ length: 40 }, (_, i) => [user(`question ${i}`), said(words(200))]).flat();
    const out = fitMessages([...ms, user("last")], CHAT_ROOM);
    expect(out.length).toBeLessThan(ms.length);
    expect(out[0].role).toBe("user");
    expect(out[out.length - 1]).toEqual(user("last"));
  });

  it("one question with many lookups keeps the latest", () => {
    const ms = [user("What does it mean?"), ...Array.from({ length: 12 }, (_, i) => step(`s${i}`, words(600))).flat()];
    const out = fitMessages(ms, CHAT_ROOM);
    expect(out[0].content).toBe("What does it mean?");
    expect(out[2].content).toBe(LEFT_OUT);
    expect(out[out.length - 1]!.content).toBe(words(600));
    expect(count(out)).toBeLessThanOrEqual(CHAT_ROOM);
  });

  it("a last result or a pasted text longer than the room is cut, and says so", () => {
    for (const ms of [[user("read it"), ...step("a", words(9000))], [user(words(9000))], [user(words(5000)), ...step("a", words(5000))]]) {
      const out = fitMessages(ms, CHAT_ROOM);
      expect(count(out)).toBeLessThanOrEqual(CHAT_ROOM);
      expect(out[out.length - 1]!.content).toMatch(/^abc abc .*\n…\(cut: \d+ more characters\)$/s);
    }
  });
});

describe("long results, shorter for the local model", () => {
  it("the screener's fields: their ids", () => {
    const fields = Array.from({ length: 370 }, (_, i) => ({ field: `F${i}`, title: `The title of field ${i}`, kind: i === 1 ? "text" : "number" }));
    const v = shortResult("list_screener_fields", { fields }) as { numberFields: string; textFields: string };
    expect(v.textFields).toBe("F1");
    expect(v.numberFields.split(" ")).toHaveLength(369);
  });

  it("the chart: the focused pane whole, the others by symbol, interval and study ids; a short one stays as it is", () => {
    const pane = (index: number) => ({ index, symbol: "NASDAQ:AAPL", interval: "20", chartType: "candle", session: "RTH", studies: [{ id: "sma", type: "sma", name: "SMA", inputs: { a: words(100) } }] });
    const chart = { layout: "16c4", focusedPane: 11, panes: Array.from({ length: 16 }, (_, i) => pane(i)) };
    const v = shortResult("get_chart", chart) as typeof chart;
    expect(v.panes[11]).toEqual(pane(11));
    expect(v.panes[0]).toEqual({ index: 0, symbol: "NASDAQ:AAPL", interval: "20", studies: ["sma"] });
    const one = { layout: "s", focusedPane: 0, panes: [pane(0)] };
    expect(shortResult("get_chart", one)).toBe(one);
  });

  it("bars: the latest rows are the ones kept", () => {
    const rows = Array.from({ length: 500 }, (_, i) => [1794459600 + i, 98.25, 98.38, 97.38, 97.44, 13869193]);
    const v = shortResult("get_bars", { symbol: "X", rows }) as { note: string; rows: number[][] };
    expect(v.rows[v.rows.length - 1]).toEqual(rows[499]);
    expect(v.rows.length).toBeLessThan(500);
    expect(v.note).toBe(`The latest ${v.rows.length} rows: ${500 - v.rows.length} older ones left out.`);
    expect(tokens(JSON.stringify(v))).toBeLessThan(CHAT_ROOM);
  });
});
