import { describe, expect, it, vi } from "vitest";

vi.mock("../../data/kv", () => ({ getItem: () => null, setItem: () => undefined, removeItem: () => undefined, onExternalChange: () => () => undefined }));
const opened = vi.hoisted(() => [] as string[]);
vi.mock("../../window/shell/app-dialogs", () => ({ setActiveRailTab: (id: string) => opened.push(`rail ${id}`), setOakPanelOpen: () => opened.push("editor") }));
vi.mock("../../data/screener-store", () => ({ screenerPanel: { setOpen: () => opened.push("screener") } }));
vi.mock("../../data/trade-journal", () => ({ tradeJournal: { setOpen: () => opened.push("journal") } }));
vi.mock("../../data/strategy-tester-store", () => ({ strategyTester: { setCollapsed: (c: boolean) => opened.push(`tester ${c}`) } }));

import { createViewTools, parseTime, PANELS } from "../view-tools";

const tool = (studies: string[], name: string) =>
  createViewTools({ studies: () => studies, isStrategy: (id) => id.startsWith("strategy:"), paneIndex: () => 0 }).find((t) => t.name === name)!;

describe("view tools", () => {
  it("reads times as UNIX seconds, milliseconds or dates", () => {
    expect(parseTime(1700000000, "from")).toBe(1700000000);
    expect(parseTime(1700000000123, "from")).toBe(1700000000);
    expect(parseTime("2024-03-01", "from")).toBe(Date.UTC(2024, 2, 1) / 1000);
    expect(parseTime("2024-03-01T14:30", "from")).toBe(Date.UTC(2024, 2, 1, 14, 30) / 1000);
    expect(() => parseTime("last week", "from")).toThrow(/UNIX seconds or a date/);
  });

  it("opens a panel by its id, the Strategy Tester only with a strategy on the chart", async () => {
    await tool([], "open_panel").run({ panel: "alerts" });
    expect(opened).toEqual(["rail alerts"]);
    await expect(tool(["volume"], "open_panel").run({ panel: "strategy_tester" })).rejects.toThrow(/No strategy on the focused chart/);
    await tool(["strategy:ma-cross"], "open_panel").run({ panel: "strategy_tester" });
    expect(opened.slice(-1)).toEqual(["tester false"]);
    await expect(tool([], "open_panel").run({ panel: "news" })).rejects.toThrow(/Unknown panel/);
    expect(Object.keys(PANELS)).toContain("script_editor");
  });
});
