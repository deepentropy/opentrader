import { describe, expect, it, vi } from "vitest";
import type { Group, Row } from "../watchlist";

const kv = vi.hoisted(() => ({ store: new Map<string, string>() }));
vi.mock("../kv", () => ({
  getItem: (k: string) => kv.store.get(k) ?? null,
  setItem: (k: string, v: string) => void kv.store.set(k, v),
  removeItem: (k: string) => void kv.store.delete(k),
  onExternalChange: () => () => undefined,
}));
vi.mock("../datafeed", () => ({
  isFullSymbol: (s: string) => s.includes(":"),
  tickerOf: (s: string) => s.slice(s.indexOf(":") + 1),
  shownTicker: (s: string) => s.slice(s.indexOf(":") + 1).replace(/~\d{8}$/, ""),
  toFullSymbol: (s: string) => Promise.resolve(`NASDAQ:${s}`),
}));

import {
  DELETED_LIST_ID,
  canMoveItems,
  canNestItems,
  canUnnestItems,
  colorListId,
  giveFullNames,
  isDeletedList,
  isSectionId,
  listItems,
  sectionId,
  sectionNameOf,
  sectionParents,
  shownItems,
  withSectionContent,
  watchlistStore as wl,
} from "../watchlist-store";
import { flagOf, flagSymbols } from "../symbol-flags";
import { MAX_LIST_ITEMS, listItemCount, onListFull, type ListFullKind } from "../watchlist-limit";

const row = (ticker: string): Row => ({ ticker, short: ticker.slice(ticker.indexOf(":") + 1), last: "—", changePercent: "", prePostChange: "" });
const items = () => listItems(wl.active()!);
/** A fresh active list holding `spec`: tickers, "#NAME" for a section header, "##NAME" for a subsection's. */
function fresh(spec: string[]): string {
  const groups: Group[] = [];
  const extras: Row[] = [];
  for (const s of spec) {
    if (s.startsWith("##")) groups.push({ name: s.slice(2), rows: [], level: 2 });
    else if (s.startsWith("#")) groups.push({ name: s.slice(1), rows: [] });
    else (groups.length ? groups[groups.length - 1].rows : extras).push(row(s));
  }
  if (groups.length) return wl.importList("Test", groups, extras)!;
  // A list with no section (an import would put the rows under "IMPORTED").
  const id = wl.createList("Test");
  wl.addSymbols(extras, null);
  return id;
}
const S = sectionId;

describe("a user's list named \"Color ...\"", () => {
  it("is a list like the others: offered while empty, deleted", () => {
    const id = wl.createList("Color picks");
    expect(id).toBe("color-picks");
    wl.setActive("watchlist");
    expect(wl.shownLists().map((l) => l.id)).toContain(id);
    wl.deleteList(id);
    expect(wl.lists().map((l) => l.id)).not.toContain(id);
  });
  it("named as a colour, it does not take the colour list's place", () => {
    const id = wl.createList("Color blue");
    expect(id).not.toBe(colorListId("blue"));
    wl.deleteList(id);
    wl.deleteList(colorListId("blue"));
    expect(wl.lists().map((l) => l.id)).toContain(colorListId("blue"));
    expect(wl.lists().map((l) => l.id)).not.toContain(id);
  });
});

describe("bare tickers", () => {
  it("take their full name, or go when the list holds the symbol already", () => {
    fresh(["NASDAQ:NFLX", "NASDAQ:ADBE", "#MORE", "NASDAQ:AMD"]);
    // Pasted from elsewhere: two already there (one in a section), one new between them.
    wl.addSymbols(["NFLX", "MU", "AMD"].map(row), null);
    const l = JSON.parse(JSON.stringify(wl.active()!));
    giveFullNames(l, new Map(["NFLX", "MU", "AMD"].map((t) => [t, `NASDAQ:${t}`])));
    expect(listItems(l)).toEqual(["NASDAQ:NFLX", "NASDAQ:ADBE", S("MORE"), "NASDAQ:AMD", "NASDAQ:MU"]);
  });
});

describe("item ids", () => {
  it("section ids carry a ### prefix", () => {
    expect(sectionId("TECH")).toBe("###TECH");
    expect(isSectionId("###TECH")).toBe(true);
    expect(isSectionId("NASDAQ:AAPL")).toBe(false);
    expect(sectionNameOf("###TECH")).toBe("TECH");
    expect(isDeletedList(DELETED_LIST_ID)).toBe(true);
    expect(isDeletedList(undefined)).toBe(false);
    expect(colorListId("red")).toBe("color-red");
  });

  it("listItems / shownItems: ungrouped rows first, then each header and its rows", () => {
    const l = { extras: [row("A")], groups: [{ name: "S1", rows: [row("B"), row("C")] }, { name: "S2", rows: [row("D")] }] };
    expect(listItems(l)).toEqual(["A", S("S1"), "B", "C", S("S2"), "D"]);
    expect(shownItems(l, new Set(["S1"]))).toEqual(["A", S("S1"), S("S2"), "D"]);
    expect(shownItems({ extras: [], groups: [] }, new Set())).toEqual([]);
  });
});

describe("canMoveItems", () => {
  // S2 is collapsed (its rows hidden); S3 is expanded and empty; T is a subsection of S3.
  const groups: Group[] = [
    { name: "S1", rows: [] },
    { name: "S2", rows: [] },
    { name: "S3", rows: [] },
    { name: "T", rows: [], level: 2 },
  ];
  const shown = ["A", S("S1"), "B", "C", S("S2"), S("S3"), S("T"), "D"];

  it("symbols go anywhere", () => {
    expect(canMoveItems(shown, groups, ["B"], "A", false)).toBe(true);
    expect(canMoveItems(shown, groups, ["B", "D"], "C", true)).toBe(true);
  });

  it("a section, collapsed or not, lands only on a section boundary", () => {
    for (const sec of [S("S1"), S("S2")]) {
      expect(canMoveItems(shown, groups, [sec], S("S3"), false)).toBe(true);
      expect(canMoveItems(shown, groups, [sec], "A", true)).toBe(true); // A is followed by a header
      expect(canMoveItems(shown, groups, [sec], "C", true)).toBe(true);
      expect(canMoveItems(shown, groups, [sec], "B", false)).toBe(false);
      expect(canMoveItems(shown, groups, [sec], "B", true)).toBe(false);
      expect(canMoveItems(shown, groups, [sec], "D", true)).toBe(true); // the last item
    }
  });

  it("a section does not land among another section's subsections; a subsection does", () => {
    expect(canMoveItems(shown, groups, [S("S1")], S("T"), false)).toBe(false);
    expect(canMoveItems(shown, groups, [S("S1")], S("S3"), true)).toBe(false);
    expect(canMoveItems(shown, groups, [S("T")], S("S2"), false)).toBe(true);
    expect(canMoveItems(shown, groups, [S("T"), "D"], "C", true)).toBe(true);
  });
});

describe("withSectionContent", () => {
  const l = {
    extras: [row("A")],
    groups: [
      { name: "P", rows: [row("B")] },
      { name: "S", rows: [row("C")], level: 2 as const },
      { name: "Q", rows: [row("D")] },
    ],
  };
  it("a section brings its rows and subsections, a subsection its rows", () => {
    expect(withSectionContent(l, [S("P")])).toEqual([S("P"), "B", S("S"), "C"]);
    expect(withSectionContent(l, [S("S"), "A"])).toEqual(["A", S("S"), "C"]);
    expect(withSectionContent(l, [S("Q"), "B"])).toEqual(["B", S("Q"), "D"]);
  });
});

describe("watchlistStore: lists", () => {
  it("seeds the default list with its sections, and every colour list", () => {
    const seed = wl.lists().find((l) => l.id === "watchlist")!;
    expect(seed.name).toBe("Watchlist");
    expect(seed.groups.map((g) => g.name)).toEqual(["INDEX", "LARGE CAPS"]);
    expect(seed.groups[0].rows.map((r) => r.ticker)).toEqual(["AMEX:SPY", "NASDAQ:QQQ", "AMEX:DIA", "AMEX:IWM"]);
    expect(wl.lists().filter((l) => l.id.startsWith("color-")).map((l) => l.name)).toEqual([
      "Red list",
      "Blue list",
      "Green list",
      "Orange list",
      "Purple list",
      "Cyan list",
      "Pink list",
    ]);
    // Empty colour lists are hidden, except the Red list.
    const shown = wl.shownLists().map((l) => l.id);
    expect(shown).toContain("color-red");
    expect(shown).not.toContain("color-blue");
  });

  it("names new lists uniquely and switches to them", () => {
    const a = wl.createList("Tech");
    const b = wl.createList("Tech");
    expect(a).toBe("tech");
    expect(b).toBe("tech-2");
    expect(wl.lists().find((l) => l.id === b)!.name).toBe("Tech 2");
    expect(wl.activeId()).toBe(b);
    expect(wl.createList("  !!  ")).toBe("list");
  });

  it("copies the active list or any list", () => {
    fresh(["A", "#S1", "B"]);
    wl.setSectionsCollapsed(["S1"], true);
    const copy = wl.copyActive();
    expect(wl.activeId()).toBe(copy);
    expect(wl.active()!.name).toMatch(/^Test.* copy$/);
    expect(items()).toEqual(["A", S("S1"), "B"]);
    expect(wl.active()!.collapsed).toEqual(["S1"]);
    const other = wl.copyList("watchlist", "Mine")!;
    expect(wl.activeId()).toBe(copy);
    expect(wl.lists().find((l) => l.id === other)!.groups).toHaveLength(2);
    expect(wl.copyList("nope")).toBeUndefined();
  });

  it("deletes lists, except colour lists and Deleted symbols; the first list takes over", () => {
    const id = wl.createList("Doomed");
    wl.setAlert(id, 5);
    wl.deleteList(id);
    expect(wl.lists().some((l) => l.id === id)).toBe(false);
    expect(wl.activeId()).toBe(wl.lists()[0].id);
    expect(wl.alertFor(id)).toBeUndefined();
    wl.deleteList("color-red");
    expect(wl.lists().some((l) => l.id === "color-red")).toBe(true);
  });

  it("renames (trimmed, empty ignored) and toggles favourites", () => {
    const id = wl.createList("Old");
    wl.renameList(id, "  New  ");
    expect(wl.active()!.name).toBe("New");
    wl.renameList(id, "   ");
    expect(wl.active()!.name).toBe("New");
    wl.renameActive("Newer");
    expect(wl.active()!.name).toBe("Newer");
    wl.toggleFavorite(id);
    expect(wl.active()!.favorite).toBe(true);
    wl.toggleFavorite(id);
    expect(wl.active()!.favorite).toBe(false);
  });

  it("sets and removes a list's emoji, not on Deleted symbols", () => {
    const id = wl.createList("Rockets");
    wl.setListEmoji(id, "🚀");
    expect(wl.active()!.emoji).toBe("🚀");
    wl.setListEmoji(id, "");
    expect(wl.active()!.emoji).toBeNull();
    wl.setListEmoji(DELETED_LIST_ID, "🚀");
    expect(wl.lists().find((l) => l.id === DELETED_LIST_ID)?.emoji ?? null).toBeNull();
  });

  it("moves a list before or after another one", () => {
    const a = wl.createList("Move A");
    const b = wl.createList("Move B");
    const c = wl.createList("Move C");
    const order = () => wl.lists().map((l) => l.id).filter((x) => [a, b, c].includes(x));
    wl.moveList(c, a, false);
    expect(order()).toEqual([c, a, b]);
    wl.moveList(c, b, true);
    expect(order()).toEqual([a, b, c]);
    wl.moveList(a, a, true);
    wl.moveList(a, "missing", true);
    expect(order()).toEqual([a, b, c]);
  });

  it("imports a flat list as one IMPORTED section, dedupes section names", () => {
    wl.importList("Flat", [], [row("A"), row("B")]);
    expect(items()).toEqual([S("IMPORTED"), "A", "B"]);
    wl.importList("Dup", [{ name: "X", rows: [] }, { name: "X", rows: [row("A")] }]);
    expect(items()).toEqual([S("X"), S("X 2"), "A"]);
    wl.importList("", []);
    expect(wl.active()!.name).toMatch(/^Imported list/);
  });

  it("ignores switching to an unknown list", () => {
    const before = wl.activeId();
    wl.setActive("nope");
    expect(wl.activeId()).toBe(before);
  });

  it("list alerts", () => {
    wl.setAlert("x", 3);
    expect(wl.alertFor("x")).toBe(3);
    wl.clearAlert("x");
    expect(wl.alertFor("x")).toBeUndefined();
  });

  it("list alerts: creation time kept on edit, pause and restart", () => {
    wl.setAlert("y", 3);
    const created = wl.alertMetaFor("y").createdAt;
    expect(created).toBeGreaterThan(0);
    expect(wl.alertActive("y")).toBe(true);
    wl.setAlertPaused("y", true);
    expect(wl.alertActive("y")).toBe(false);
    wl.setAlert("y", 4);
    expect(wl.alertActive("y")).toBe(true);
    expect(wl.alertMetaFor("y").createdAt).toBe(created);
    wl.setAlertPaused("nope", true);
    expect(wl.alertActive("nope")).toBe(false);
    wl.clearAlert("y");
    expect(wl.alertMetaFor("y").createdAt).toBe(0);
  });
});

describe("watchlistStore: sections", () => {
  it("adds SECTION 1, 2, … at the end", () => {
    fresh(["A", "B"]);
    expect(wl.addSection(null)).toBe("SECTION 1");
    expect(wl.addSection(null)).toBe("SECTION 2");
    expect(items()).toEqual(["A", "B", S("SECTION 1"), S("SECTION 2")]);
  });

  it("a section added before a row takes that row and the rows under it", () => {
    fresh(["A", "B", "#S1", "C", "D"]);
    expect(wl.addSection("B")).toBe("SECTION 1");
    expect(items()).toEqual(["A", S("SECTION 1"), "B", S("S1"), "C", "D"]);
    wl.addSection("D");
    expect(items()).toEqual(["A", S("SECTION 1"), "B", S("S1"), "C", S("SECTION 2"), "D"]);
  });

  it("a section added before a header is an empty section in front of it", () => {
    fresh(["A", "#S1", "B"]);
    wl.addSection(S("S1"));
    expect(items()).toEqual(["A", S("SECTION 1"), S("S1"), "B"]);
  });

  it("renames sections: upper-cased, unique, collapsed state kept", () => {
    fresh(["#S1", "A", "#S2", "B"]);
    wl.setSectionsCollapsed(["S1"], true);
    expect(wl.renameSection("S1", "  tech ")).toBe("TECH");
    expect(wl.active()!.collapsed).toEqual(["TECH"]);
    expect(wl.renameSection("S2", "tech")).toBe("TECH 2");
    expect(wl.renameSection("TECH", "   ")).toBe("TECH");
    expect(wl.renameSection("NOPE", "X")).toBe("NOPE");
    expect(items()).toEqual([S("TECH"), "A", S("TECH 2"), "B"]);
  });

  it("collapses and expands sections; a removed section leaves the collapsed ones", () => {
    fresh(["#S1", "A", "#S2", "B"]);
    wl.setSectionsCollapsed(["S1", "S2"], true);
    expect(wl.active()!.collapsed).toEqual(["S1", "S2"]);
    wl.setSectionsCollapsed(["S1"], false);
    expect(wl.active()!.collapsed).toEqual(["S2"]);
    wl.removeItems([S("S2")]);
    expect(wl.active()!.collapsed).toEqual([]);
  });

  it("a collapsed section opens when rows are added to it", () => {
    fresh(["#S1", "A"]);
    wl.setSectionsCollapsed(["S1"], true);
    wl.addSymbols([row("B")], null);
    expect(wl.active()!.collapsed).toEqual([]);
  });
});

describe("watchlistStore: symbols", () => {
  it("appends to the last section, or to the ungrouped rows of a list with none", () => {
    fresh(["A"]);
    expect(wl.addSymbols([row("B")], null)).toEqual(["B"]);
    expect(items()).toEqual(["A", "B"]);
    fresh(["A", "#S1", "B", "#S2"]);
    wl.addSymbols([row("C")], null);
    expect(items()).toEqual(["A", S("S1"), "B", S("S2"), "C"]);
  });

  it("skips rows already in the list (full or short name) and duplicates in the batch", () => {
    fresh(["AAPL", "#S1", "NASDAQ:MSFT"]);
    expect(wl.addSymbols([row("NASDAQ:AAPL"), row("NASDAQ:MSFT"), row("X:T"), row("X:T")], null)).toEqual(["X:T"]);
    expect(wl.addSymbols([row("X:T")], null)).toEqual([]);
  });

  it("inserts at a section's top, after a row, or after an ungrouped row", () => {
    fresh(["A", "#S1", "B", "C"]);
    wl.addSymbols([row("X")], { section: "S1" });
    expect(items()).toEqual(["A", S("S1"), "X", "B", "C"]);
    wl.addSymbols([row("Y")], { section: "S1", after: "B" });
    expect(items()).toEqual(["A", S("S1"), "X", "B", "Y", "C"]);
    wl.addSymbols([row("Z")], { section: null, after: "A" });
    expect(items()).toEqual(["A", "Z", S("S1"), "X", "B", "Y", "C"]);
    // A missing anchor falls back to the end of the list.
    wl.addSymbols([row("W")], { section: "NOPE", after: "Q" });
    expect(items()[items().length - 1]).toBe("W");
  });

  it("a ###NAME item starts a section at the anchor; the rows after it join it (#434)", () => {
    fresh(["A", "#S1", "B"]);
    expect(wl.addSymbols([row(S("NEW")), row("X:N"), row("X:Z")], null)).toEqual([S("NEW"), "X:N", "X:Z"]);
    expect(items()).toEqual(["A", S("S1"), "B", S("NEW"), "X:N", "X:Z"]);
    // After a row: the section's later rows move under the new header, as in the reference.
    fresh(["A", "#S1", "B", "C"]);
    wl.addSymbols([row(S("MID")), row("X:M")], { section: "S1", after: "B" });
    expect(items()).toEqual(["A", S("S1"), "B", S("MID"), "X:M", "C"]);
    // A section already in the list and an empty name are skipped; its symbols still go in at the anchor.
    wl.addSymbols([row(S("S1")), row(S("")), row("X:Q")], { section: "S1" });
    expect(items()).toEqual(["A", S("S1"), "X:Q", "B", S("MID"), "X:M", "C"]);
    // In a list with no section: the ungrouped rows stay before it.
    fresh(["A"]);
    wl.addSymbols([row(S("TECH")), row("X:T")], null);
    expect(items()).toEqual(["A", S("TECH"), "X:T"]);
  });

  it("removed symbols go to Deleted symbols (newest last, no duplicates, no flags)", () => {
    fresh(["X:A1", "X:A2", "#S1", "X:A3"]);
    wl.removeSymbol("X:A1");
    expect(items()).toEqual(["X:A2", S("S1"), "X:A3"]);
    wl.removeItems(["X:A3"]);
    wl.clearActive();
    expect(items()).toEqual([]);
    const del = wl.lists().find((l) => l.id === DELETED_LIST_ID)!;
    expect(del.name).toBe("Deleted symbols");
    const tickers = del.extras.map((r) => r.ticker);
    expect(tickers.slice(-3)).toEqual(["X:A1", "X:A3", "X:A2"]);
    expect(new Set(tickers).size).toBe(tickers.length);
    // It cannot be removed or renamed.
    wl.deleteList(DELETED_LIST_ID);
    wl.renameList(DELETED_LIST_ID, "Mine");
    expect(wl.lists().find((l) => l.id === DELETED_LIST_ID)!.name).toBe("Deleted symbols");
  });

  it("Deleted symbols keeps the 100 most recent", () => {
    fresh(Array.from({ length: 120 }, (_, i) => `Y:${i}`));
    wl.clearActive();
    const del = wl.lists().find((l) => l.id === DELETED_LIST_ID)!;
    expect(del.extras).toHaveLength(100);
    expect(del.extras[del.extras.length - 1].ticker).toBe("Y:119");
  });

  it("a removed header leaves its rows to the section above", () => {
    fresh(["A", "#S1", "B", "#S2", "C"]);
    wl.removeItems([S("S2")]);
    expect(items()).toEqual(["A", S("S1"), "B", "C"]);
    wl.removeItems([S("S1"), "A"]);
    expect(items()).toEqual(["B", "C"]);
  });
});

describe("watchlistStore: moving items", () => {
  it("moves rows before / after a target", () => {
    fresh(["A", "B", "C", "D"]);
    wl.moveItems(["A"], "C", true, new Set());
    expect(items()).toEqual(["B", "C", "A", "D"]);
    wl.moveItems(["D", "B"], "C", false, new Set());
    expect(items()).toEqual(["B", "D", "C", "A"]); // in their order on screen
  });

  it("a moved header changes the rows' sections", () => {
    fresh(["A", "B", "#S1", "C"]);
    wl.moveItems([S("S1")], "A", true, new Set());
    expect(items()).toEqual(["A", S("S1"), "B", "C"]);
    expect(wl.active()!.groups[0].rows.map((r) => r.ticker)).toEqual(["B", "C"]);
    expect(wl.active()!.extras.map((r) => r.ticker)).toEqual(["A"]);
  });

  it("a collapsed section moves with its rows", () => {
    fresh(["#S1", "A", "#S2", "B", "C"]);
    wl.moveItems([S("S2")], S("S1"), false, new Set(["S2"]));
    expect(items()).toEqual([S("S2"), "B", "C", S("S1"), "A"]);
  });

  it("ignores a move onto a picked or unknown target", () => {
    fresh(["A", "B"]);
    wl.moveItems(["A"], "A", true, new Set());
    wl.moveItems(["A"], "Z", true, new Set());
    wl.moveItems(["Z"], "A", true, new Set());
    expect(items()).toEqual(["A", "B"]);
  });
});

describe("watchlistStore: sorting", () => {
  const byTickerDesc = (rows: Row[]) => [...rows].sort((a, b) => b.ticker.localeCompare(a.ticker));

  it("sorts each section once and restores the list's own order", () => {
    fresh(["B", "A", "#S1", "D", "F", "E"]);
    wl.applySort("symbol-desc", byTickerDesc);
    expect(wl.active()!.sort).toBe("symbol-desc");
    expect(items()).toEqual(["B", "A", S("S1"), "F", "E", "D"]);
    // A second sort keeps the order from before the first one.
    wl.applySort("symbol-asc", (rows) => [...rows].sort((a, b) => a.ticker.localeCompare(b.ticker)));
    wl.resetSort();
    expect(wl.active()!.sort).toBe("default");
    expect(items()).toEqual(["B", "A", S("S1"), "D", "F", "E"]);
  });

  it("a change of the content ends the sort; the new order stays", () => {
    fresh(["A", "C", "B"]);
    wl.applySort("symbol-desc", byTickerDesc);
    wl.addSymbols([row("D")], null);
    expect(wl.active()!.sort).toBe("default");
    wl.resetSort();
    expect(items()).toEqual(["C", "B", "A", "D"]);
  });

  it("rows added after the sort keep their place after the known ones on reset", () => {
    fresh(["#S1", "B", "A"]);
    wl.applySort("symbol-desc", byTickerDesc);
    wl.setSectionsCollapsed(["S1"], true); // keeps the sort
    expect(wl.active()!.sort).toBe("symbol-desc");
    wl.resetSort();
    expect(items()).toEqual([S("S1"), "B", "A"]);
  });
});

describe("watchlistStore: other lists", () => {
  it("addRowTo / listHas / removeRowFrom", () => {
    const target = wl.createList("Target");
    fresh(["A"]);
    expect(wl.addRowTo(target, row("NASDAQ:AAPL"))).toBe(true);
    expect(wl.addRowTo(target, row("NASDAQ:AAPL"))).toBe(false);
    expect(wl.addRowTo("nope", row("X"))).toBe(false);
    expect(wl.listHas(target, "NASDAQ:AAPL")).toBe(true);
    expect(wl.listHas(target, "NYSE:AAPL")).toBe(false);
    expect(wl.listHas("nope", "NASDAQ:AAPL")).toBe(false);
    wl.removeRowFrom(target, "NASDAQ:AAPL");
    expect(wl.listHas(target, "NASDAQ:AAPL")).toBe(false);
  });

  it("listHas matches a row stored under the short name, and section ids", () => {
    const id = fresh(["AAPL", "#TECH"]);
    expect(wl.listHas(id, "NASDAQ:AAPL")).toBe(true);
    expect(wl.listHas(id, S("TECH"))).toBe(true);
    expect(wl.listHas(id, S("NOPE"))).toBe(false);
  });

  it("addSectionTo / removeSectionFrom", () => {
    const id = fresh(["A", "#S1", "B", "#S2", "C"]);
    expect(wl.addSectionTo(id, "S3")).toBe(true);
    expect(wl.addSectionTo(id, "S3")).toBe(false);
    expect(wl.addSectionTo(DELETED_LIST_ID, "S3")).toBe(false);
    expect(items()).toEqual(["A", S("S1"), "B", S("S2"), "C", S("S3")]);
    wl.removeSectionFrom(id, "S1");
    expect(items()).toEqual(["A", "B", S("S2"), "C", S("S3")]);
    wl.removeSectionFrom(id, "S2");
    expect(items()).toEqual(["A", "B", "C", S("S3")]);
  });

  it("createListWith: strings are section headers, the active list stays", () => {
    const active = wl.activeId();
    const name = wl.createListWith([row("A"), "S1", row("B"), "S1", row("C")], "Picked");
    expect(wl.activeId()).toBe(active);
    const l = wl.lists().find((x) => x.name === name)!;
    expect(listItems(l)).toEqual(["A", S("S1"), "B", "C"]);
    const one = wl.createListWith(row("Z"));
    expect(listItems(wl.lists().find((x) => x.name === one)!)).toEqual(["Z"]);
  });

  it("adding to a colour list flags the symbol, removing unflags it", () => {
    expect(wl.addRowTo("color-green", row("NYSE:GRN"))).toBe(true);
    expect(flagOf("NYSE:GRN")).toBe("green");
    wl.removeRowFrom("color-green", "NYSE:GRN");
    expect(flagOf("NYSE:GRN")).toBeNull();
  });

  // The autosave, recently-used and flags -> colour-list syncs are createEffect()s: under node, solid-js resolves
  // to its server build where effects never run, so they are not covered here.
  it("adding to a colour list flags the symbol in the last colour order kept by symbol-flags", () => {
    wl.addRowTo("color-pink", row("NYSE:PNK"));
    expect(kv.store.get("ot:symbol-flag-last-color")).toBe("pink");
  });
});

describe("watchlistStore: at most 1,000 symbols and sections per list (#358)", () => {
  const warned: ListFullKind[] = [];
  onListFull((kind) => warned.push(kind));
  const many = (n: number, prefix = "T") => Array.from({ length: n }, (_, i) => row(`NASDAQ:${prefix}${i}`));
  /** A fresh active list of `n` symbols with no section. */
  const filled = (n: number, prefix = "T") => {
    const id = wl.createList("Full");
    expect(wl.addSymbols(many(n, prefix), null)).toHaveLength(n);
    return id;
  };
  const count = (id: string) => listItemCount(wl.lists().find((l) => l.id === id)!);

  it("Add symbol: fills the list up to the limit, then refuses with the warning", () => {
    const id = filled(MAX_LIST_ITEMS - 1);
    warned.length = 0;
    expect(wl.addSymbols([row("NASDAQ:LAST")], null)).toEqual(["NASDAQ:LAST"]);
    expect(count(id)).toBe(MAX_LIST_ITEMS);
    expect(wl.addSymbols([row("NASDAQ:MORE")], null)).toBeNull();
    expect(count(id)).toBe(MAX_LIST_ITEMS);
    expect(warned).toEqual(["list"]);
    // A symbol already in the full list is no addition: no warning.
    expect(wl.addSymbols([row("NASDAQ:LAST")], null)).toEqual([]);
    expect(warned).toEqual(["list"]);
  });

  it("several symbols that would pass the limit: none is added", () => {
    const id = filled(MAX_LIST_ITEMS - 2);
    warned.length = 0;
    expect(wl.addSymbols(many(3, "X"), null)).toBeNull();
    expect(count(id)).toBe(MAX_LIST_ITEMS - 2);
    expect(wl.addSymbols(many(2, "X"), null)).toHaveLength(2);
    expect(warned).toEqual(["list"]);
  });

  it("section headers count: no new section in a full list", () => {
    const id = filled(MAX_LIST_ITEMS - 1);
    warned.length = 0;
    expect(wl.addSection(null)).toBe("SECTION 1");
    expect(count(id)).toBe(MAX_LIST_ITEMS);
    expect(wl.addSection(null)).toBe("");
    expect(wl.addSectionTo(id, "MORE")).toBe(false);
    expect(wl.lists().find((l) => l.id === id)!.groups.map((g) => g.name)).toEqual(["SECTION 1"]);
    expect(warned).toEqual(["list", "list"]);
  });

  it("Add to another list: one row, or a selection all or none", () => {
    const target = filled(MAX_LIST_ITEMS - 1);
    fresh(["A"]);
    warned.length = 0;
    expect(wl.addItemsTo(target, [row("NASDAQ:N1"), "NEW", row("NASDAQ:N2")])).toBe(false);
    expect(count(target)).toBe(MAX_LIST_ITEMS - 1);
    // Rows the list already holds take no room.
    expect(wl.addItemsTo(target, [row("NASDAQ:T0"), row("NASDAQ:N1")])).toBe(true);
    expect(count(target)).toBe(MAX_LIST_ITEMS);
    expect(wl.addRowTo(target, row("NASDAQ:N3"))).toBe(false);
    expect(wl.listHas(target, "NASDAQ:N3")).toBe(false);
    expect(warned).toEqual(["list", "list"]);
  });

  it("a new, imported or copied list over the limit is not made", () => {
    const lists = wl.lists().length;
    warned.length = 0;
    expect(wl.createListWith(many(MAX_LIST_ITEMS + 1), "Too big")).toBeNull();
    expect(wl.createListWith([...many(MAX_LIST_ITEMS - 1), "ONE"], "Just")).not.toBeNull();
    const before = wl.lists().length;
    expect(before).toBe(lists + 1);
    expect(wl.importList("Too big", [{ name: "S", rows: many(MAX_LIST_ITEMS) }])).toBeNull();
    // A plugin's list (cut to the limit when it arrives) is the only way to an older, longer list here.
    const big = wl.setPluginList({ plugin: "p", list: "big" }, "Big", [], many(MAX_LIST_ITEMS + 5));
    expect(wl.copyList(big, "Big copy")).toBeUndefined();
    expect(wl.lists().length).toBe(before + 1);
    expect(warned).toEqual(["list", "list", "list"]);
  });

  it("flags: a colour list holds at most 1,000 symbols too", () => {
    warned.length = 0;
    const syms = many(MAX_LIST_ITEMS, "F").map((r) => r.ticker);
    expect(flagSymbols(syms.slice(0, MAX_LIST_ITEMS - 1), "purple")).toBe(true);
    expect(flagSymbols([syms[0], syms[MAX_LIST_ITEMS - 1], "NASDAQ:ONEMORE"], "purple")).toBe(false);
    expect(flagOf("NASDAQ:ONEMORE")).toBeNull();
    expect(flagSymbols([syms[0], syms[MAX_LIST_ITEMS - 1]], "purple")).toBe(true);
    expect(flagOf(syms[MAX_LIST_ITEMS - 1])).toBe("purple");
    expect(wl.setRowsFlag(["NASDAQ:ONEMORE"], "purple")).toBe(false);
    // Unflagging and another colour are always taken.
    expect(wl.setRowsFlag([syms[0]], null)).toBe(true);
    expect(flagOf(syms[0])).toBeNull();
    expect(wl.setRowsFlag(["NASDAQ:ONEMORE"], "cyan")).toBe(true);
    expect(warned).toEqual(["flags", "flags"]);
    wl.setRowsFlag(syms, null);
  });
});

describe("watchlistStore: subsections", () => {
  const levels = () => wl.active()!.groups.map((g) => `${g.level === 2 ? "  " : ""}${g.name}`);

  it("a subsection belongs to the section above it; the first section cannot be one", () => {
    fresh(["##A", "X", "#P", "Y", "##S1", "Z", "##S2"]);
    expect(levels()).toEqual(["A", "P", "  S1", "  S2"]);
    expect([...sectionParents(wl.active()!.groups)]).toEqual([["S1", "P"], ["S2", "P"]]);
  });

  it("a collapsed section hides its subsections and their rows", () => {
    fresh(["#P", "A", "##S", "B", "#Q", "C"]);
    expect(shownItems(wl.active()!, new Set(["P"]))).toEqual([S("P"), S("Q"), "C"]);
    expect(shownItems(wl.active()!, new Set(["S"]))).toEqual([S("P"), "A", S("S"), S("Q"), "C"]);
  });

  it("a removed section's subsections become sections", () => {
    fresh(["#P", "A", "##S", "B", "#Q", "C", "##T"]);
    wl.removeItems([S("P")]);
    expect(levels()).toEqual(["S", "Q", "  T"]);
    expect(items()).toEqual(["A", S("S"), "B", S("Q"), "C", S("T")]);
    wl.removeSectionFrom(wl.activeId(), "Q");
    expect(levels()).toEqual(["S", "T"]);
  });

  it("a collapsed section moves with its subsections and their rows", () => {
    fresh(["#P", "A", "##S", "B", "#Q", "C"]);
    wl.setSectionsCollapsed(["P"], true);
    wl.moveItems([S("P")], "C", true, new Set(["P"]));
    expect(items()).toEqual([S("Q"), "C", S("P"), "A", S("S"), "B"]);
    expect(levels()).toEqual(["Q", "P", "  S"]);
  });

  it("a ####NAME item makes a subsection; a row added to it opens its section", () => {
    fresh(["#P", "A"]);
    wl.addSymbols([row("####S"), row("B")], null);
    expect(levels()).toEqual(["P", "  S"]);
    expect(items()).toEqual([S("P"), "A", S("S"), "B"]);
    wl.setSectionsCollapsed(["P", "S"], true);
    wl.addSymbols([row("C")], { section: "S", after: "B" });
    expect(wl.active()!.collapsed).toEqual([]);
  });

  it("a section added in a subsection is a subsection", () => {
    fresh(["#P", "A", "##S", "B", "C"]);
    const name = wl.addSection("C");
    expect(levels()).toEqual(["P", "  S", `  ${name}`]);
  });

  it("createListWith keeps the subsections named", () => {
    const before = wl.activeId();
    const nm = wl.createListWith(["P", row("A"), "S", row("B")], "Nested", new Set(["S"]))!;
    wl.setActive(wl.lists().find((l) => l.name === nm)!.id);
    expect(levels()).toEqual(["P", "  S"]);
    wl.setActive(before);
  });
});

describe("watchlistStore: moving whole sections, naming rows", () => {
  it("a section moved with its rows and subsections keeps them", () => {
    fresh(["#P", "A", "##S", "B", "#Q", "C"]);
    wl.moveItems([S("P"), "A", S("S"), "B"], "C", true, new Set());
    expect(items()).toEqual([S("Q"), "C", S("P"), "A", S("S"), "B"]);
    expect(wl.active()!.groups.map((g) => g.level ?? 1)).toEqual([1, 1, 2]);
  });

  it("names a row and takes the name back", () => {
    fresh(["#P", "NVDA*2+AAPL*3"]);
    wl.setRowName("NVDA*2+AAPL*3", "  BigCap ");
    expect(wl.active()!.groups[0].rows[0].name).toBe("BigCap");
    wl.setRowName("NVDA*2+AAPL*3", "");
    expect("name" in wl.active()!.groups[0].rows[0]).toBe(false);
  });
});

describe("watchlistStore: nesting a section by dragging it onto another", () => {
  const levels = () => wl.active()!.groups.map((g) => `${g.level === 2 ? "  " : ""}${g.name}`);

  it("canNestItems: sections only, into a section that is not a subsection nor dragged", () => {
    const groups: Group[] = [{ name: "P", rows: [] }, { name: "S", rows: [], level: 2 }, { name: "Q", rows: [] }];
    expect(canNestItems(groups, [S("Q"), "A"], S("P"))).toBe(true);
    expect(canNestItems(groups, ["A"], S("P"))).toBe(false);
    expect(canNestItems(groups, [S("Q")], S("S"))).toBe(false);
    expect(canNestItems(groups, [S("P")], S("P"))).toBe(false);
    expect(canNestItems(groups, [S("P")], "A")).toBe(false);
  });

  it("goes in at the end of the section, after its rows and subsections, with its rows", () => {
    fresh(["#P", "A", "##S", "B", "#Q", "C", "#R", "D"]);
    wl.moveItems([S("R"), "D"], S("P"), true, new Set(), "into");
    expect(items()).toEqual([S("P"), "A", S("S"), "B", S("R"), "D", S("Q"), "C"]);
    expect(levels()).toEqual(["P", "  S", "  R", "Q"]);
  });

  it("a section's own subsections come along as siblings; a collapsed target opens", () => {
    fresh(["#P", "A", "#Q", "B", "##T", "C"]);
    wl.setSectionsCollapsed(["P"], true);
    wl.moveItems([S("Q"), "B", S("T"), "C"], S("P"), true, new Set(["P"]), "into");
    expect(items()).toEqual([S("P"), "A", S("Q"), "B", S("T"), "C"]);
    expect(levels()).toEqual(["P", "  Q", "  T"]);
    expect(wl.active()!.collapsed).toEqual([]);
  });

  it("dragged out of its section (to the start edge), a subsection is a section right after it", () => {
    fresh(["#P", "A", "##S", "B", "##T", "C", "#Q", "D"]);
    wl.moveItems([S("S"), "B"], S("P"), true, new Set(), "out");
    expect(levels()).toEqual(["P", "  T", "S", "Q"]);
    expect(items()).toEqual([S("P"), "A", S("T"), "C", S("S"), "B", S("Q"), "D"]);
    wl.moveItems([S("T"), "C"], S("Q"), true, new Set(), "out");
    expect(levels()).toEqual(["P", "S", "Q", "T"]);
  });

  it("canUnnestItems: subsections only, out of a section that is not among them", () => {
    const groups: Group[] = [{ name: "P", rows: [] }, { name: "S", rows: [], level: 2 }, { name: "Q", rows: [] }];
    expect(canUnnestItems(groups, [S("S"), "A"], S("P"))).toBe(true);
    expect(canUnnestItems(groups, [S("Q")], S("P"))).toBe(false);
    expect(canUnnestItems(groups, ["A"], S("P"))).toBe(false);
    expect(canUnnestItems(groups, [S("S")], S("S"))).toBe(false);
  });

  it("a subsection moved among another section's subsections stays one", () => {
    fresh(["#P", "##S", "A", "#Q", "##T", "B", "#R"]);
    wl.moveItems([S("S"), "A"], S("T"), false, new Set());
    expect(levels()).toEqual(["P", "Q", "  S", "  T", "R"]);
  });

  it("refuses a nest into a subsection", () => {
    fresh(["#P", "##S", "A", "#Q", "B"]);
    wl.moveItems([S("Q"), "B"], S("S"), true, new Set(), "into");
    expect(levels()).toEqual(["P", "  S", "Q"]);
  });
});
