/*
 * What the Themes heatmap shows for the group picked, one level down at a time: with none, the categories and their
 * tags; a category, its tags and their micro-tags; a tag, its micro-tags and their companies; a micro-tag, its
 * companies. The price themes: every theme, then a theme's companies.
 *
 * A tile's size is the market value the group holds: each company's value times its share of the business in the
 * group (its whole value in a price theme). Its colour is the day's change of that value: the changes of the
 * companies weighted by the value each puts in. Pure: ThemesHeatmap draws what this returns.
 */
import { liquid, members, type StockFilter, type ThemeGroup, type Themes, type ThemeStock } from "../../data/themes";
import type { ThemeQuote } from "./theme-quotes";

export type HeatTile = {
  /** A group's id, or a company's ticker. */
  id: string;
  kind: "group" | "stock";
  name: string;
  /** Market value held, dollars. */
  weight: number;
  /** Weighted change of the day, percent; null: no change known. */
  change: number | null;
  /** Companies in a group's tile. */
  count: number;
};

/** The tiles under one group (a block with its title), or under none (the level's only block, untitled). */
export type HeatBlock = { group: ThemeGroup | null; tiles: HeatTile[]; weight: number };

type Quote = (ticker: string) => ThemeQuote | undefined;

/** A company's market value: today's, else the themes' last close times its float (a floor: float is not every share). */
export function valueOf(stock: ThemeStock, quoteOf: Quote): number {
  const cap = quoteOf(stock.ticker)?.cap;
  if (cap != null && cap > 0) return cap;
  return stock.price != null && stock.float != null ? stock.price * stock.float * 1e6 : 0;
}

class Sum {
  weight = 0;
  moved = 0;
  changed = 0;
  count = 0;
  add(weight: number, change: number | null | undefined) {
    this.count++;
    if (!(weight > 0)) return;
    this.weight += weight;
    if (change != null && Number.isFinite(change)) {
      this.moved += weight * change;
      this.changed += weight;
    }
  }
  tile(group: ThemeGroup): HeatTile {
    return { id: group.id, kind: "group", name: group.name, weight: this.weight, change: this.changed > 0 ? this.moved / this.changed : null, count: this.count };
  }
}

/** The tiles of `groups` (all of one kind), from one pass over the companies. */
function groupTiles(themes: Themes, groups: ThemeGroup[], filter: StockFilter, quoteOf: Quote): Map<string, HeatTile> {
  const sums = new Map(groups.map((g) => [g.id, new Sum()]));
  const kind = groups[0]?.kind;
  for (const stock of themes.stocks) {
    if (!liquid(stock, filter)) continue;
    const value = valueOf(stock, quoteOf);
    const change = quoteOf(stock.ticker)?.change;
    if (kind === "price") {
      if (stock.priceTheme) sums.get(stock.priceTheme)?.add(value, change);
      continue;
    }
    const list = kind === "category" ? stock.categories : kind === "tag" ? stock.tags : stock.micros;
    for (const [id, share] of list) {
      if (share > 0 && share >= filter.minPurity) sums.get(id)?.add(value * share, change);
    }
  }
  const out = new Map<string, HeatTile>();
  for (const g of groups) out.set(g.id, sums.get(g.id)!.tile(g));
  return out;
}

function stockTiles(themes: Themes, group: ThemeGroup, filter: StockFilter, quoteOf: Quote): HeatTile[] {
  return members(themes, group, filter).map(({ stock, purity }) => {
    const weight = valueOf(stock, quoteOf) * (group.kind === "price" ? 1 : purity);
    return { id: stock.ticker, kind: "stock", name: stock.name, weight, change: quoteOf(stock.ticker)?.change ?? null, count: 1 };
  });
}

const block = (group: ThemeGroup | null, tiles: HeatTile[]): HeatBlock => {
  const kept = tiles.filter((t) => t.weight > 0);
  return { group, tiles: kept, weight: kept.reduce((s, t) => s + t.weight, 0) };
};

/** The blocks shown for `group` in the list `view`; blocks without a tile are left out. */
export function heatLevel(themes: Themes, view: "tags" | "price", group: ThemeGroup | undefined, filter: StockFilter, quoteOf: Quote): HeatBlock[] {
  const kids = (g: ThemeGroup) => themes.children.get(g.id) ?? [];
  let blocks: HeatBlock[];
  if (!group && view === "price") {
    const tiles = groupTiles(themes, themes.priceThemes, filter, quoteOf);
    blocks = [block(null, [...tiles.values()])];
  } else if (!group) {
    const tiles = groupTiles(themes, themes.tags, filter, quoteOf);
    blocks = themes.categories.map((c) => block(c, kids(c).flatMap((t) => tiles.get(t.id) ?? [])));
  } else if (group.kind === "category") {
    const tags = kids(group);
    const tiles = groupTiles(themes, tags.flatMap(kids), filter, quoteOf);
    blocks = tags.map((t) => block(t, kids(t).flatMap((m) => tiles.get(m.id) ?? [])));
  } else if (group.kind === "tag") {
    blocks = kids(group).map((m) => block(m, stockTiles(themes, m, filter, quoteOf)));
  } else {
    blocks = [block(null, stockTiles(themes, group, filter, quoteOf))];
  }
  return blocks.filter((b) => b.tiles.length > 0);
}

/** The companies whose quotes the heatmap of `group` needs. */
export function heatTickers(themes: Themes, view: "tags" | "price", group: ThemeGroup | undefined, filter: StockFilter): string[] {
  if (group) return members(themes, group, filter).map((m) => m.stock.ticker);
  return themes.stocks.filter((s) => liquid(s, filter) && (view === "price" ? s.priceTheme : s.tags.length)).map((s) => s.ticker);
}

/** The way back up from `group`: the category, the tag, the micro-tag (or the price theme), each a step. */
export function heatPath(themes: Themes, group: ThemeGroup | undefined): ThemeGroup[] {
  const path: ThemeGroup[] = [];
  for (let g = group; g; g = g.parent ? themes.groups.get(g.parent) : undefined) path.unshift(g);
  return path;
}
