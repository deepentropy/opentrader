/*
 * Recently used symbols, most recent first. Two separate lists:
 *   search  : symbols picked in the symbol search (its empty-query list,
 *             All tab, shows them first);
 *   compare : compared symbols ("RECENT SYMBOLS" of the Compare dialog,
 *             ten kept: the reference list showed ten).
 * Each symbol keeps the source that served it when picked (a data plugin, or
 * the app's own). One its source no longer serves (the plugin turned off,
 * removed, or its exchange gone to another plugin) is left out of the lists,
 * not deleted: it comes back with its plugin (#428).
 */
import { createSignal } from "solid-js";
import * as kv from "./kv";
import { exchangeOwners, servedAsBefore, sourceOf } from "./plugin-exchanges";
import { isSpreadSymbol, spreadLegs } from "./spread-symbol";

export type RecentList = "search" | "compare";

const KEYS: Record<RecentList, string> = { search: "ot:recent-symbols:search", compare: "ot:recent-symbols" };
const SOURCE_KEYS: Record<RecentList, string> = { search: "ot:recent-symbols:search:sources", compare: "ot:recent-symbols:sources" };
// The reference search list showed about 30 picked symbols before the
// popular ones; its cap is not known, 50 are kept here.
const MAX: Record<RecentList, number> = { search: 50, compare: 10 };

function load(list: RecentList): string[] {
  try {
    const v: unknown = JSON.parse(kv.getItem(KEYS[list]) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, MAX[list]) : [];
  } catch {
    return [];
  }
}

function loadSources(list: RecentList): Record<string, string> {
  try {
    const v: unknown = JSON.parse(kv.getItem(SOURCE_KEYS[list]) ?? "{}");
    if (!v || typeof v !== "object" || Array.isArray(v)) return {};
    return Object.fromEntries(Object.entries(v).filter((e): e is [string, string] => typeof e[1] === "string"));
  } catch {
    return {};
  }
}

const signals = {
  search: createSignal<string[]>(load("search")),
  compare: createSignal<string[]>(load("compare")),
};
const sources = { search: loadSources("search"), compare: loadSources("compare") };
// Another window, or the account's sync, changed a list.
for (const list of ["search", "compare"] as const) {
  kv.onExternalChange(KEYS[list], () => signals[list][1](load(list)));
  kv.onExternalChange(SOURCE_KEYS[list], () => {
    sources[list] = loadSources(list);
    signals[list][1](load(list));
  });
}

/** Whether `symbol` is still served as when it was picked (a formula: each of its legs). */
function served(list: RecentList, symbol: string): boolean {
  const owners = exchangeOwners();
  if (!owners) return true;
  if (isSpreadSymbol(symbol)) return spreadLegs(symbol).every((leg) => servedAsBefore(owners, leg, undefined));
  return servedAsBefore(owners, symbol, sources[list][symbol]);
}

/** Full names "EXCHANGE:TICKER" of a list, most recent first: those still served as when they were picked. */
export function recentSymbols(list: RecentList): string[] {
  return signals[list][0]().filter((s) => served(list, s));
}

/** Move `symbol` to the top of a list. */
export function recordRecentSymbol(list: RecentList, symbol: string): void {
  const s = symbol.toUpperCase();
  const [get, set] = signals[list];
  const next = [s, ...get().filter((x) => x !== s)].slice(0, MAX[list]);
  const owners = exchangeOwners();
  const kept: Record<string, string> = {};
  for (const x of next) if (x !== s && x in sources[list]) kept[x] = sources[list][x];
  // Not known yet (the plugins not read): it stays without one, as a symbol saved before sources were kept.
  if (owners && !isSpreadSymbol(s)) kept[s] = sourceOf(owners, s);
  sources[list] = kept;
  kv.setItem(SOURCE_KEYS[list], JSON.stringify(kept));
  set(next);
  kv.setItem(KEYS[list], JSON.stringify(next));
}
