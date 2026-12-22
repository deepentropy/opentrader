import { describe, expect, it, vi } from "vitest";

const kv = vi.hoisted(() => ({ store: new Map<string, string>() }));
vi.mock("../../data/kv", () => ({
  getItem: (k: string) => kv.store.get(k) ?? null,
  setItem: (k: string, v: string) => void kv.store.set(k, v),
  removeItem: (k: string) => void kv.store.delete(k),
  onExternalChange: () => () => undefined,
}));
vi.mock("../../data/datafeed", () => ({
  isFullSymbol: (s: string) => s.includes(":"),
  tickerOf: (s: string) => s.slice(s.indexOf(":") + 1),
  shownTicker: (s: string) => s.slice(s.indexOf(":") + 1).replace(/~\d{8}$/, ""),
  toFullSymbol: (s: string) => Promise.resolve(`NASDAQ:${s}`),
  // ZZZZ is not a symbol.
  resolveSymbol: (s: string) => (s.endsWith("ZZZZ") ? Promise.reject(new Error("unknown")) : Promise.resolve({ fullName: s.includes(":") ? s : `NASDAQ:${s}` })),
}));
const rail = vi.hoisted(() => ({ tab: "" }));
vi.mock("../../window/shell/app-dialogs", () => ({ setActiveRailTab: (t: string) => (rail.tab = t) }));

import { createWatchlistTools } from "../watchlist-tools";
import { watchlistStore } from "../../data/watchlist-store";
import { flagOf } from "../../data/symbol-flags";
import { onListFull } from "../../data/watchlist-limit";

const tools = createWatchlistTools();
const run = (name: string, args: Record<string, unknown> = {}) => tools.find((t) => t.name === name)!.run(args) as Promise<Record<string, unknown>>;

describe("watchlist tools", () => {
  it("creates a list with sections and shows it; unknown symbols are reported", async () => {
    const r = await run("create_watchlist", { name: "Semis", symbols: ["NVDA"], sections: [{ name: "memory", symbols: ["MU", "ZZZZ"] }] });
    expect(r).toMatchObject({ name: "Semis", symbols: ["NASDAQ:NVDA"], sections: [{ name: "MEMORY", symbols: ["NASDAQ:MU"] }], unknownSymbols: ["ZZZZ"] });
    expect(watchlistStore.active()?.name).toBe("Semis");
    expect(rail.tab).toBe("base");
  });

  it("adds to the end of a section, making it when missing, and skips what is there", async () => {
    await run("add_to_watchlist", { name: "semis", symbols: ["AMD", "NVDA"], section: "logic" });
    const r = await run("add_to_watchlist", { symbols: ["INTC"], section: "LOGIC" });
    expect(r.added).toEqual(["NASDAQ:INTC"]);
    const w = await run("get_watchlist", { name: "Semis" });
    expect(w.symbols).toEqual(["NASDAQ:NVDA"]);
    expect(w.sections).toEqual([
      { name: "MEMORY", symbols: ["NASDAQ:MU"] },
      { name: "LOGIC", symbols: ["NASDAQ:AMD", "NASDAQ:INTC"] },
    ]);
  });

  it("removes by ticker or full name, renames, flags", async () => {
    const r = await run("remove_from_watchlist", { name: "Semis", symbols: ["mu", "NASDAQ:AMD", "TSLA"] });
    expect(r).toMatchObject({ removed: ["NASDAQ:MU", "NASDAQ:AMD"], notInList: ["TSLA"] });
    await run("rename_watchlist", { name: "Semis", newName: "Chips" });
    expect(watchlistStore.lists().some((l) => l.name === "Chips")).toBe(true);
    await run("flag_symbols", { symbols: ["NVDA"], color: "red" });
    expect(flagOf("NASDAQ:NVDA")).toBe("red");
    await expect(run("flag_symbols", { symbols: ["NVDA"], color: "gold" })).rejects.toThrow(/color/);
  });

  it("deletes a list but not a colour list", async () => {
    await expect(run("delete_watchlist", { name: "Red list" })).rejects.toThrow(/cannot be deleted/);
    expect(await run("delete_watchlist", { name: "Chips" })).toEqual({ deleted: "Chips" });
    await expect(run("get_watchlist", { name: "Chips" })).rejects.toThrow(/No watchlist named/);
  });

  it("tells apart two lists named alike but for capitals", async () => {
    await run("create_watchlist", { name: "Tech", symbols: ["AAPL", "MSFT"] });
    const made = await run("create_watchlist", { name: "tech", symbols: ["ORCL"] });
    expect(made).toMatchObject({ name: "tech", symbols: ["NASDAQ:ORCL"] });
    expect(watchlistStore.active()?.name).toBe("tech");
    await run("add_to_watchlist", { name: "tech", symbols: ["AMD"] });
    await run("remove_from_watchlist", { name: "tech", symbols: ["ORCL"] });
    expect((await run("get_watchlist", { name: "tech" })).symbols).toEqual(["NASDAQ:AMD"]);
    expect((await run("get_watchlist", { name: "Tech" })).symbols).toEqual(["NASDAQ:AAPL", "NASDAQ:MSFT"]);
    expect(await run("delete_watchlist", { name: "tech" })).toEqual({ deleted: "tech" });
    // One left: any case finds it.
    expect((await run("get_watchlist", { name: "TECH" })).symbols).toEqual(["NASDAQ:AAPL", "NASDAQ:MSFT"]);
    await run("delete_watchlist", { name: "Tech" });
  });

  it("renames and deletes a user's list named like a colour list, not a colour list itself", async () => {
    await run("create_watchlist", { name: "Color picks", symbols: ["AMD"] });
    expect(await run("rename_watchlist", { name: "Color picks", newName: "Color ideas" })).toMatchObject({ to: "Color ideas" });
    expect(await run("delete_watchlist", { name: "Color ideas" })).toEqual({ deleted: "Color ideas" });
    await expect(run("rename_watchlist", { name: "Red list", newName: "Mine" })).rejects.toThrow(/cannot be renamed/);
    await expect(run("delete_watchlist", { name: "Blue list" })).rejects.toThrow(/cannot be deleted/);
  });

  it("moves symbols in the order given to the top, the bottom, a section or next to a symbol; adds at the top (#441)", async () => {
    await run("create_watchlist", { name: "Order", symbols: ["A", "B", "C", "D"], sections: [{ name: "S1", symbols: ["E", "F"] }, { name: "S2", symbols: ["G"] }] });
    const order = async () => {
      const w = (await run("get_watchlist", { name: "Order" })) as { symbols: string[]; sections: { name: string; symbols: string[] }[] };
      const bare = (xs: string[]) => xs.map((s) => s.split(":")[1]).join("");
      return [bare(w.symbols), ...w.sections.map((s) => `${s.name}:${bare(s.symbols)}`)].join(" ");
    };
    // A full custom sort: every symbol to the top, in the order wanted.
    expect(await run("move_in_watchlist", { name: "Order", symbols: ["D", "nasdaq:b", "ZZ"] })).toEqual({ watchlist: "Order", moved: ["NASDAQ:D", "NASDAQ:B"], notInList: ["ZZ"] });
    expect(await order()).toBe("DBAC S1:EF S2:G");
    await run("move_in_watchlist", { name: "Order", symbols: ["A"], position: "bottom" });
    expect(await order()).toBe("DBC S1:EF S2:GA");
    await run("move_in_watchlist", { name: "Order", symbols: ["G", "D"], section: "s1" });
    expect(await order()).toBe("BC S1:GDEF S2:A");
    await run("move_in_watchlist", { name: "Order", symbols: ["B"], section: "S1", position: "bottom" });
    expect(await order()).toBe("C S1:GDEFB S2:A");
    await run("move_in_watchlist", { name: "Order", symbols: ["A", "C"], after: "E" });
    expect(await order()).toBe(" S1:GDEACFB S2:");
    await run("move_in_watchlist", { name: "Order", symbols: ["B"], before: "G" });
    expect(await order()).toBe(" S1:BGDEACF S2:");
    await expect(run("move_in_watchlist", { name: "Order", symbols: ["B"], before: "B" })).rejects.toThrow(/one of the symbols moved/);
    await expect(run("move_in_watchlist", { name: "Order", symbols: ["B"], section: "NOPE" })).rejects.toThrow(/no section "NOPE"/);
    await expect(run("move_in_watchlist", { name: "Order", symbols: ["B"], position: "top", after: "G" })).rejects.toThrow(/one place/);
    await expect(run("move_in_watchlist", { name: "Order", symbols: ["ZZ"] })).rejects.toThrow(/Nothing was moved/);
    // Added at the top of the list (above the first section) and of a section.
    await run("add_to_watchlist", { name: "Order", symbols: ["X"], position: "top" });
    await run("add_to_watchlist", { name: "Order", symbols: ["Y"], section: "S2", position: "top" });
    expect(await order()).toBe("X S1:BGDEACF S2:Y");
  });

  it("edits sections: rename, nest, take out, move with their content, fold, remove; names a basket", async () => {
    await run("create_watchlist", {
      name: "Secs",
      sections: [
        { name: "TECH", symbols: ["A"], subsections: [{ name: "CHIPS", symbols: ["B"] }] },
        { name: "BANKS", symbols: ["C"] },
        { name: "ENERGY", symbols: ["D"] },
      ],
    });
    type Sec = { name: string; symbols: (string | { symbol: string; name?: string })[]; collapsed?: true; subsections?: Sec[] };
    const bare = (xs: Sec["symbols"]) => xs.map((s) => (typeof s === "string" ? s : (s.name ?? s.symbol)).split(":").pop()).join("");
    const one = (x: Sec): string => [`${x.name}${x.collapsed ? "-" : ""}:${bare(x.symbols)}`, ...(x.subsections ?? []).map((u) => `>${one(u)}`)].join(" ");
    const shape = async () => ((await run("get_watchlist", { name: "Secs" })).sections as Sec[]).map(one).join(" ");
    expect(await shape()).toBe("TECH:A >CHIPS:B BANKS:C ENERGY:D");
    // Into another section: at its end, a subsection.
    expect(await run("edit_watchlist_section", { name: "Secs", section: "energy", into: "TECH" })).toMatchObject({ section: "ENERGY", subsectionOf: "TECH" });
    expect(await shape()).toBe("TECH:A >CHIPS:B >ENERGY:D BANKS:C");
    // Out of it: a section right after it.
    await run("edit_watchlist_section", { name: "Secs", section: "CHIPS", into: null });
    expect(await shape()).toBe("TECH:A >ENERGY:D CHIPS:B BANKS:C");
    await expect(run("edit_watchlist_section", { name: "Secs", section: "CHIPS", into: null })).rejects.toThrow(/not a subsection/);
    await expect(run("edit_watchlist_section", { name: "Secs", section: "BANKS", into: "ENERGY" })).rejects.toThrow(/two levels/);
    // A section moves with its symbols and subsections.
    await run("edit_watchlist_section", { name: "Secs", section: "TECH", position: "bottom" });
    expect(await shape()).toBe("CHIPS:B BANKS:C TECH:A >ENERGY:D");
    await run("edit_watchlist_section", { name: "Secs", section: "TECH", before: "chips" });
    expect(await shape()).toBe("TECH:A >ENERGY:D CHIPS:B BANKS:C");
    await run("edit_watchlist_section", { name: "Secs", section: "CHIPS", after: "BANKS" });
    expect(await shape()).toBe("TECH:A >ENERGY:D BANKS:C CHIPS:B");
    await expect(run("edit_watchlist_section", { name: "Secs", section: "BANKS", before: "ENERGY" })).rejects.toThrow(/among a section's subsections/);
    await expect(run("edit_watchlist_section", { name: "Secs", section: "TECH", after: "ENERGY" })).rejects.toThrow(/one of its subsections/);
    await expect(run("edit_watchlist_section", { name: "Secs", section: "TECH", into: "BANKS", position: "top" })).rejects.toThrow(/one place/);
    await expect(run("edit_watchlist_section", { name: "Secs", section: "TECH" })).rejects.toThrow(/Nothing to change/);
    // Rename and fold.
    await run("edit_watchlist_section", { name: "Secs", section: "chips", newName: "semis", collapsed: true });
    expect(await shape()).toBe("TECH:A >ENERGY:D BANKS:C SEMIS-:B");
    // A new subsection made by add_to_watchlist.
    await run("add_to_watchlist", { name: "Secs", symbols: ["E"], section: "soft", subsectionOf: "tech" });
    expect(await shape()).toBe("TECH:A >ENERGY:D >SOFT:E BANKS:C SEMIS-:B");
    // A basket's name, found by it afterwards.
    await run("add_to_watchlist", { name: "Secs", symbols: ["NVDA*2+AAPL*3"], section: "BANKS" });
    const named = await run("name_in_watchlist", { name: "Secs", symbol: "NVDA*2+AAPL*3", shownAs: "BigCap" });
    expect(named).toMatchObject({ shownAs: "BigCap" });
    expect(await shape()).toBe("TECH:A >ENERGY:D >SOFT:E BANKS:CBigCap SEMIS-:B");
    await run("name_in_watchlist", { name: "Secs", symbol: "bigcap", shownAs: null });
    expect(await shape()).toMatch(/BANKS:CNVDA\*2\+AAPL\*3 /);
    // Removing a section keeps its symbols (they join the section above); its subsections become sections.
    expect(await run("remove_from_watchlist", { name: "Secs", sections: ["tech", "NOPE"] })).toMatchObject({ removedSections: ["TECH"], notInList: ["NOPE"] });
    expect((await run("get_watchlist", { name: "Secs" })).symbols).toEqual(["NASDAQ:A"]);
    expect(await shape()).toMatch(/^ENERGY:D SOFT:E BANKS:/);
  });

  it("refuses a change past 1000 symbols and sections whole, without the user's warning (#358)", async () => {
    const warned: string[] = [];
    onListFull((k) => warned.push(k));
    const syms = (n: number, p: string) => Array.from({ length: n }, (_, i) => `${p}${i}`);
    await expect(run("create_watchlist", { name: "Huge", symbols: syms(1001, "H") })).rejects.toThrow(/at most 1000/);
    expect(watchlistStore.lists().some((l) => l.name === "Huge")).toBe(false);
    await run("create_watchlist", { name: "Big", symbols: syms(999, "B") });
    await expect(run("add_to_watchlist", { name: "Big", symbols: ["X1"], section: "NEW" })).rejects.toThrow(/would hold 1001/);
    await expect(run("add_to_watchlist", { name: "Big", symbols: ["X1", "X2"] })).rejects.toThrow(/Nothing was changed/);
    expect((await run("add_to_watchlist", { name: "Big", symbols: ["B0", "X1"] })).added).toEqual(["NASDAQ:X1"]);
    await expect(run("flag_symbols", { symbols: syms(1001, "F"), color: "orange" })).rejects.toThrow(/orange list/);
    expect(flagOf("NASDAQ:F0")).toBeNull();
    expect(warned).toEqual([]);
  });
});
