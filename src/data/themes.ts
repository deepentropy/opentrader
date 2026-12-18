/*
 * The themes: what each listed company sells, as weights on a tree of business groups (category → tag → micro-tag),
 * and the weekly price themes (stocks whose prices moved together). The index holds the tree and one row per company;
 * a company's file adds its business lines, end markets, new products and the companies whose prices move with its
 * own. Both come from the gateway through the backend, which keeps them an hour.
 *
 * The file gives a company's weights per micro-tag only: its weight in a tag or a category is the sum of its
 * micro-tags there. "Purity" is the company's weight in the group looked at.
 */
import { commands, type ThemeCompany, type ThemesIndex } from "../bindings";
import { NEEDS_QUOTES } from "./spread-symbol";

/** An id and a share of the business (0..1). Lists of them are largest first. */
export type Share = readonly [id: string, share: number];

export type GroupKind = "category" | "tag" | "micro" | "price";

export type ThemeGroup = {
  kind: GroupKind;
  id: string;
  name: string;
  definition: string;
  /** A tag's category, a micro-tag's tag. */
  parent?: string;
  /** A price theme: the micro-tags it is made of, the average correlation between its stocks and its return over
   *  63 sessions in percent. */
  micros?: string[];
  avgCorr?: number | null;
  ret63?: number | null;
};

export type ThemeStock = {
  ticker: string;
  name: string;
  industry: string;
  micros: Share[];
  tags: Share[];
  categories: Share[];
  /** Id of its price theme, and whether only its price put it there (none of its micro-tags is in the theme). */
  priceTheme: string | null;
  attached: boolean;
  /** Free float in millions of shares, last close, average traded value over 20 sessions in millions of dollars,
   *  average daily range over 20 sessions in percent. */
  float: number | null;
  price: number | null;
  adv: number | null;
  adr: number | null;
  newProducts: string[];
  /** Name and new products in lower case, for the search. */
  text: string;
};

export type Themes = {
  /** Day of the last prices and week of the price themes, YYYY-MM-DD. */
  asof: string;
  priceThemesAsof: string;
  categories: ThemeGroup[];
  tags: ThemeGroup[];
  micros: ThemeGroup[];
  priceThemes: ThemeGroup[];
  /** Every group by id. */
  groups: Map<string, ThemeGroup>;
  /** Tags of a category and micro-tags of a tag, by name. */
  children: Map<string, ThemeGroup[]>;
  /** End market id → name. */
  markets: Map<string, string>;
  stocks: ThemeStock[];
  byTicker: Map<string, ThemeStock>;
};

const byName = (a: ThemeGroup, b: ThemeGroup) => a.name.localeCompare(b.name, "en", { sensitivity: "base" });

/** Shares as a list, largest first; a share the file could not write as a number is left out. */
export function shares(weights: Record<string, number | null | undefined> | null | undefined): Share[] {
  const out: Share[] = [];
  for (const [id, w] of Object.entries(weights ?? {})) {
    if (typeof w === "number" && w > 0) out.push([id, w]);
  }
  return out.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

/** `list` summed by the parent of each id. */
function summed(list: readonly Share[], parentOf: (id: string) => string | undefined): Share[] {
  const sums: Record<string, number> = {};
  for (const [id, w] of list) {
    const parent = parentOf(id);
    if (parent) sums[parent] = (sums[parent] ?? 0) + w;
  }
  return shares(sums);
}

export function buildThemes(index: ThemesIndex): Themes {
  const groups = new Map<string, ThemeGroup>();
  const children = new Map<string, ThemeGroup[]>();
  const add = (g: ThemeGroup): ThemeGroup => {
    groups.set(g.id, g);
    if (g.parent) children.set(g.parent, [...(children.get(g.parent) ?? []), g]);
    return g;
  };
  const categories = index.categories.map((c) => add({ kind: "category", id: c.id, name: c.name, definition: c.definition ?? "" }));
  const tags = index.tags.map((t) => add({ kind: "tag", id: t.id, name: t.name, definition: t.definition ?? "", parent: t.category }));
  const micros = index.micros.map((m) => add({ kind: "micro", id: m.id, name: m.name, definition: m.definition ?? "", parent: m.tag }));
  const priceThemes = index.priceThemes.map((p) =>
    add({ kind: "price", id: p.id, name: p.name, definition: "", micros: p.micros, avgCorr: p.avgCorr ?? null, ret63: p.ret63 ?? null }),
  );
  for (const list of children.values()) list.sort(byName);
  const parentOf = (id: string) => groups.get(id)?.parent;
  const stocks = index.companies.map((c): ThemeStock => {
    const own = shares(c.micros).filter(([id]) => groups.has(id));
    const tagShares = summed(own, parentOf);
    const newProducts = c.newProducts ?? [];
    const priceTheme = c.priceTheme && groups.has(c.priceTheme) ? c.priceTheme : null;
    return {
      ticker: c.ticker,
      name: c.name,
      industry: c.industry ?? "",
      micros: own,
      tags: tagShares,
      categories: summed(tagShares, parentOf),
      priceTheme,
      attached: priceTheme !== null && c.how === "attached",
      float: c.float ?? null,
      price: c.price ?? null,
      adv: c.adv ?? null,
      adr: c.adr ?? null,
      newProducts,
      text: [c.name, ...newProducts].join("\n").toLowerCase(),
    };
  });
  return {
    asof: index.asof,
    priceThemesAsof: index.priceThemesAsof,
    categories,
    tags,
    micros,
    priceThemes,
    groups,
    children,
    markets: new Map(index.markets.map((m) => [m.id, m.name])),
    stocks,
    byTicker: new Map(stocks.map((s) => [s.ticker, s])),
  };
}

const shareOf = (list: readonly Share[], id: string): number => list.find(([x]) => x === id)?.[1] ?? 0;

/**
 * The company's weight in `group`: its share of business in a micro-tag, a tag or a category; for a price theme, its
 * business in the micro-tags the theme is made of (nothing for a stock only its price put there). With no group, the
 * weight of its main micro-tag: how much of the company is one business.
 */
export function purity(stock: ThemeStock, group: ThemeGroup | undefined): number {
  if (!group) return stock.micros[0]?.[1] ?? 0;
  if (group.kind === "micro") return shareOf(stock.micros, group.id);
  if (group.kind === "tag") return shareOf(stock.tags, group.id);
  if (group.kind === "category") return shareOf(stock.categories, group.id);
  let sum = 0;
  for (const id of group.micros ?? []) sum += shareOf(stock.micros, id);
  return Math.min(1, sum);
}

/** What keeps a company in the lists: a weight in its group, and optional limits on its float and traded value. */
export type StockFilter = {
  /** Smallest weight in the group (0..1). A price theme's stocks are there by their price: not applied to them. */
  minPurity: number;
  /** Largest free float, millions of shares. */
  maxFloat?: number | null;
  /** Smallest average traded value, millions of dollars. */
  minAdv?: number | null;
};

/** The company passes the filter's limits on float and traded value. */
export const liquid = (s: ThemeStock, f: StockFilter): boolean =>
  (f.maxFloat == null || (s.float !== null && s.float <= f.maxFloat)) && (f.minAdv == null || (s.adv !== null && s.adv >= f.minAdv));

/** The companies of `group` (every company with none) that pass the filter, with their weight in it. */
export function members(themes: Themes, group: ThemeGroup | undefined, filter: StockFilter): { stock: ThemeStock; purity: number }[] {
  const out: { stock: ThemeStock; purity: number }[] = [];
  for (const stock of themes.stocks) {
    if (!liquid(stock, filter)) continue;
    const p = purity(stock, group);
    if (group?.kind === "price" ? stock.priceTheme === group.id : p > 0 && p >= filter.minPurity) out.push({ stock, purity: p });
  }
  return out;
}

/** How many companies each group holds under the filter, by group id. */
export function groupCounts(themes: Themes, filter: StockFilter): Map<string, number> {
  const counts = new Map<string, number>();
  const count = (id: string) => counts.set(id, (counts.get(id) ?? 0) + 1);
  for (const s of themes.stocks) {
    if (!liquid(s, filter)) continue;
    for (const list of [s.micros, s.tags, s.categories]) {
      for (const [id, w] of list) {
        if (w >= filter.minPurity) count(id);
      }
    }
    if (s.priceTheme) count(s.priceTheme);
  }
  return counts;
}

/**
 * The subthemes listed under a theme: those holding a company under the filter (`counts`, see
 * groupCounts), as the group list keeps only the groups that do, and the one picked (`picked`), so it stays in view.
 * One with none would open an empty list of companies.
 */
export function listedMicros(micros: ThemeGroup[], counts: Map<string, number>, picked?: string): ThemeGroup[] {
  return micros.filter((m) => (counts.get(m.id) ?? 0) > 0 || m.id === picked);
}

/** Most companies a basket holds: each is a leg the chart loads and streams. */
export const BASKET_SIZE = 20;

/**
 * The basket of `group` as a formula symbol: an equal-weight index of its purest companies under the filter (the most
 * traded first among equals), each divided by its close of the themes' day, so the index is 100 that day. Null when
 * none of them has a close.
 */
export function basketFormula(themes: Themes, group: ThemeGroup, filter: StockFilter): string | null {
  const legs = members(themes, group, filter)
    .flatMap(({ stock, purity }) => {
      // Six digits are plenty for a divisor; one that would print with an exponent is left out with its company.
      const close = stock.price !== null && stock.price > 0 ? String(Number(stock.price.toPrecision(6))) : "";
      return close && !close.includes("e") ? [{ stock, purity, close }] : [];
    })
    .sort((a, b) => b.purity - a.purity || (b.stock.adv ?? -1) - (a.stock.adv ?? -1) || a.stock.ticker.localeCompare(b.stock.ticker))
    .slice(0, BASKET_SIZE);
  if (!legs.length) return null;
  const terms = legs.map(({ stock, close }) => `${NEEDS_QUOTES.test(stock.ticker) ? `'${stock.ticker}'` : stock.ticker}/${close}`);
  return `(${terms.join("+")})*100/${legs.length}`;
}

export type ThemeSearch = {
  /** Groups whose name holds the text. */
  groups: Set<string>;
  /** Companies whose ticker starts with the text, or whose name or new products hold it. */
  stocks: Set<string>;
  /** The company whose ticker is the text. */
  exact: ThemeStock | null;
};

/** What `query` finds; null for an empty one. */
export function searchThemes(themes: Themes, query: string): ThemeSearch | null {
  const q = query.trim().toLowerCase();
  if (!q) return null;
  const groups = new Set<string>();
  for (const g of themes.groups.values()) {
    if (g.name.toLowerCase().includes(q)) groups.add(g.id);
  }
  const stocks = new Set<string>();
  for (const s of themes.stocks) {
    if (s.ticker.toLowerCase().startsWith(q) || s.text.includes(q)) stocks.add(s.ticker);
  }
  return { groups, stocks, exact: themes.byTicker.get(q.toUpperCase()) ?? null };
}

/** The groups a company is in with at least `minPurity` of its business, and its price theme. */
export function groupsOf(stock: ThemeStock, minPurity: number): Set<string> {
  const out = new Set<string>();
  for (const list of [stock.micros, stock.tags, stock.categories]) {
    for (const [id, w] of list) {
      if (w >= minPurity) out.add(id);
    }
  }
  if (stock.priceTheme) out.add(stock.priceTheme);
  return out;
}

/** The share of both businesses that counts as being in the same group. */
export const SAME_GROUP_SHARE = 0.25;

/** How close two businesses are: a quarter of each in the same micro-tag, else in the same tag, else neither. */
export type Relation = "micro" | "tag" | "other";

export function relation(a: ThemeStock, b: ThemeStock): Relation {
  const shared = (x: readonly Share[], y: readonly Share[]) =>
    x.some(([id, w]) => w >= SAME_GROUP_SHARE && shareOf(y, id) >= SAME_GROUP_SHARE);
  if (shared(a.micros, b.micros)) return "micro";
  return shared(a.tags, b.tags) ? "tag" : "other";
}

export type SortDir = "asc" | "desc";

/** `rows` ordered by a value: numbers by size, texts by alphabet; a row without the value stays last either way. */
export function sortedBy<T>(rows: readonly T[], valueOf: (row: T) => number | string | null | undefined, dir: SortDir): T[] {
  const sign = dir === "asc" ? 1 : -1;
  const keyed = rows.map((row, i) => ({ row, i, v: valueOf(row) }));
  keyed.sort((a, b) => {
    const none = (v: unknown) => v == null || (typeof v === "number" && !Number.isFinite(v));
    if (none(a.v) || none(b.v)) return none(a.v) === none(b.v) ? a.i - b.i : none(a.v) ? 1 : -1;
    const d = typeof a.v === "string" || typeof b.v === "string" ? String(a.v).localeCompare(String(b.v), "en", { sensitivity: "base" }) : (a.v as number) - (b.v as number);
    return d ? sign * d : a.i - b.i;
  });
  return keyed.map((k) => k.row);
}

/** A company whose prices move with another's: the correlation of their returns, the market's and styles' part removed. */
export type Neighbour = { ticker: string; corr: number };

/** The windows the neighbours are measured over, in sessions (six months, two years). */
export type MovesWindow = "126" | "504";

export type ThemeDetail = {
  ticker: string;
  name: string;
  sector: string;
  industry: string;
  description: string;
  /** The report the weights were read from: its period's end and the day it became public (YYYY-MM-DD). */
  report: { periodEnd: string; available: string };
  /** Share of the business per end market id. */
  markets: Share[];
  lines: { label: string; share: number; micro: string; placedBecause: string }[];
  products: { name: string; stage: string; market: string }[];
  /** The weights earlier reports gave, oldest first. */
  history: { available: string; periodEnd: string; micros: Share[] }[];
  /** Its correlation with its price theme, and with the closest other one. */
  priceTheme: { id: string; attached: boolean; corrOwn: number | null; bestOther: string | null; corrBestOther: number | null } | null;
  moves: Record<MovesWindow, Neighbour[]>;
};

const neighbours = (list: readonly (readonly [string, number | null])[] | undefined): Neighbour[] =>
  (list ?? []).flatMap(([ticker, corr]) => (typeof corr === "number" ? [{ ticker, corr }] : []));

export function readDetail(c: ThemeCompany): ThemeDetail {
  const p = c.priceTheme;
  return {
    ticker: c.ticker,
    name: c.name,
    sector: c.sector ?? "",
    industry: c.industry ?? "",
    description: c.description ?? "",
    report: { periodEnd: c.report.periodEnd, available: c.report.available },
    markets: shares(c.markets),
    lines: (c.lines ?? []).map((l) => ({ label: l.label, share: l.share ?? 0, micro: l.micro, placedBecause: l.placedBecause ?? "" })),
    products: (c.products ?? []).map((x) => ({ name: x.name, stage: x.stage, market: x.market ?? "" })),
    history: (c.history ?? []).map((h) => ({ available: h.available, periodEnd: h.periodEnd, micros: shares(h.micros) })),
    priceTheme: p ? { id: p.id, attached: p.how === "attached", corrOwn: p.corrOwn ?? null, bestOther: p.bestOther ?? null, corrBestOther: p.corrBestOther ?? null } : null,
    moves: { "126": neighbours(c.moves?.["126"]), "504": neighbours(c.moves?.["504"]) },
  };
}

// ── Loading ──

/** The backend keeps its answers an hour: so does the window, and asks again after. */
const KEEP_MS = 60 * 60 * 1000;
const DETAILS_MAX = 200;

let index: { at: number; themes: Promise<Themes> } | null = null;
const details = new Map<string, { at: number; detail: Promise<ThemeDetail> }>();

async function unwrap<T>(p: Promise<{ status: "ok"; data: T } | { status: "error"; error: string }>): Promise<T> {
  const r = await p;
  if (r.status === "error") throw new Error(r.error);
  return r.data;
}

/** The themes, built once per answer. A failed load is not kept. */
export function loadThemes(): Promise<Themes> {
  if (index && Date.now() - index.at < KEEP_MS) return index.themes;
  const asked = { at: Date.now(), themes: unwrap(commands.getThemesIndex()).then(buildThemes) };
  index = asked;
  asked.themes.catch(() => {
    if (index === asked) index = null;
  });
  return asked.themes;
}

/** One company in full (`ticker` as the index spells it). */
export function loadThemeDetail(ticker: string): Promise<ThemeDetail> {
  const kept = details.get(ticker);
  if (kept && Date.now() - kept.at < KEEP_MS) return kept.detail;
  const asked = { at: Date.now(), detail: unwrap(commands.getThemeCompany(ticker)).then(readDetail) };
  details.delete(ticker);
  details.set(ticker, asked);
  // The oldest asked leaves first.
  if (details.size > DETAILS_MAX) details.delete(details.keys().next().value as string);
  asked.detail.catch(() => {
    if (details.get(ticker) === asked) details.delete(ticker);
  });
  return asked.detail;
}
