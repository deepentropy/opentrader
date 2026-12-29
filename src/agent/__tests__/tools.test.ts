import { describe, expect, it } from "vitest";
import { handleMessage } from "../mcp";
import { createAgentTools } from "../tools";

// A focused chart with no bars loaded and no study: enough to list the tools and to reach their argument checks.
const host = {
  tabs: {
    activePaneState: () => ({ symbol: "NASDAQ:AAPL", interval: "1D", session: "regular", indicators: [] }),
    activeTab: () => ({ id: "tab1", activePane: 0 }),
  },
  drawings: { drawingKeyFor: () => "NASDAQ:AAPL" },
} as unknown as Parameters<typeof createAgentTools>[0];

const tools = createAgentTools(host);
const run = (name: string, args: Record<string, unknown>) => tools.find((t) => t.name === name)!.run(args);

describe("agent tools", () => {
  // What an agent reads to choose a tool and write its arguments: a change here changes how agents use the app (and
  // the examples recorded with these texts). Review it, then update with `npx vitest run -u`.
  it("lists the same tools, in the same order, with the same texts and argument schemas", async () => {
    const server = { name: "opentrader", version: () => "0", instructions: "", tools, resources: () => [], prompts: [] };
    const answer = JSON.parse(await handleMessage(server, JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })));
    await expect(`${JSON.stringify(answer.result.tools, null, 2)}\n`).toMatchFileSnapshot("./__snapshots__/tools-list.json");
  });

  it("refuses arguments that are missing or of the wrong kind, saying which", async () => {
    await expect(run("set_symbol", {})).rejects.toThrow('"symbol" is required (a string).');
    await expect(run("set_symbol", { symbol: "  " })).rejects.toThrow('"symbol" is required (a string).');
    await expect(run("get_bars", { limit: 0 })).rejects.toThrow('"limit" must be a positive integer.');
    await expect(run("get_bars", { limit: "many" })).rejects.toThrow('"limit" must be a positive integer.');
    await expect(run("write_script", { name: "x" })).rejects.toThrow('"source" is required.');
    await expect(run("add_drawing", { kind: "no-such-kind", points: [] })).rejects.toThrow('Unknown drawing kind "no-such-kind". See the opentrader://drawings/tools resource.');
    await expect(run("add_drawing", { kind: "trend-line", points: [] })).rejects.toThrow('"points" must be a non-empty array of {time, price}.');
    await expect(run("add_drawing", { kind: "trend-line", points: [{ time: "soon", price: 1 }] })).rejects.toThrow("Point 1 needs a numeric time (UNIX seconds) and price.");
    await expect(run("add_drawing", { kind: "trend-line", points: [{ time: 1700000000, price: 1 }] })).rejects.toThrow('"trend-line" needs 2 point(s), got 1.');
    const points = [{ time: 1700000000, price: 1 }, { time: 1700086400, price: 2 }];
    await expect(run("add_drawing", { kind: "trend-line", points, style: ["red"] })).rejects.toThrow('"style" must be an object.');
  });
});
