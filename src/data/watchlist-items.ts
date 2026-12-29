/*
 * Watchlist items — the shape of a list and the operations on lists, sections
 * and items that need no store: the ids of the colour lists and of "Deleted
 * symbols", a list read as one sequence of items (rows and section headers),
 * what a drag may do, section levels and names. ./watchlist-store holds the
 * lists and re-exports what the rest of the app reads.
 */
import { levelOf, type FlagColor, type Group, type Row, type SortKey } from "./watchlist";
import { shownTicker } from "./datafeed";

export type WatchList = {
  id: string;
  name: string;
  /** Left-edge / toolbar marker — a colour flag, an emoji, or neither. */
  flag: FlagColor | null;
  emoji: string | null;
  groups: Group[];
  /** Symbols with no section, shown before the first section. */
  extras: Row[];
  /** Names of the collapsed sections. */
  collapsed?: string[];
  /** Flagged/favourited — drives the "Flagged lists" section of the list
   *  manager (favourite-watchlist star). */
  favorite: boolean;
  /** The sort last applied to the list (table-header / "Sort by" menu), or
   *  "default". A sort re-orders the rows once and the new order is the
   *  list's order; this field only marks which column it was, for the header
   *  arrow and the back-to-own-order button. Not saved: any change of the
   *  list's content, a list switch or a restart sets it back to "default". */
  sort: SortKey;
  /** A data plugin's list (#381): the plugin's id and its id of the list. The
   *  plugin keeps it up to date, so it takes no change by hand. */
  source?: PluginListSource;
  /** A plugin's list the plugin's last set left out (#423): kept as it was,
   *  with the user's favourite, sections and alert, until the plugin sends it
   *  again (a plugin still waiting for its login may send none), or the user
   *  deletes it, or the plugin is removed. */
  unsent?: boolean;
};

export type PluginListSource = { plugin: string; list: string };

export function slug(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "list";
}

export function cloneGroups(gs: Group[]): Group[] {
  return gs.map((g) => ({ ...g, rows: g.rows.map((r) => ({ ...r })) }));
}

/** A subsection belongs to the section above it: the first section of a list cannot be one. Other levels than 2 are
 *  not kept (a section). */
export function normalizeLevels(groups: Group[]): Group[] {
  return groups.map((g, i) => {
    if (g.level === 2 && i > 0) return g;
    if (!("level" in g)) return g;
    const { level: _, ...rest } = g;
    return rest;
  });
}

/** Section names are unique in a list: a name already in use takes " 2",
 *  " 3", … (lists saved before the rule, imported files). */
export function dedupeSections(groups: Group[]): Group[] {
  const used = new Set<string>();
  return groups.map((g) => {
    let name = g.name;
    for (let n = 2; used.has(name); n++) name = `${g.name} ${n}`;
    used.add(name);
    return name === g.name ? g : { ...g, name };
  });
}

/** Gives the rows of `l` holding a bare ticker its full name (`names`: bare → full); a row whose symbol the list
 *  already holds under that name goes: it is the same symbol twice. */
export function giveFullNames(l: WatchList, names: ReadonlyMap<string, string>): void {
  const held = new Set([...l.extras, ...l.groups.flatMap((g) => g.rows)].map((r) => r.ticker));
  for (const rows of [l.extras, ...l.groups.map((g) => g.rows)]) {
    for (let i = 0; i < rows.length; i++) {
      const full = names.get(rows[i].ticker);
      if (!full) continue;
      if (held.has(full)) rows.splice(i--, 1);
      else rows[i] = { ...rows[i], ticker: full, short: shownTicker(full) };
      held.add(full);
    }
  }
}

// ── The special lists: colour lists, "Deleted symbols", a plugin's ───────────
// What the store does with each is told in ./watchlist-store.

export const COLOR_LIST_TITLES: Partial<Record<FlagColor, string>> = {
  red: "Red list",
  blue: "Blue list",
  green: "Green list",
  orange: "Orange list",
  purple: "Purple list",
  cyan: "Cyan list",
  pink: "Pink list",
};
export const COLOR_ORDER: FlagColor[] = ["red", "blue", "green", "orange", "purple", "cyan", "pink"];
export const colorListId = (c: FlagColor) => `color-${c}`;
/** One of the colour lists (a user's list named "Color picks" has the id "color-picks"). */
export const isColorListId = (id: string): boolean => COLOR_ORDER.some((c) => colorListId(c) === id);
export const colorOfList = (l: WatchList): FlagColor | null => (isColorListId(l.id) ? l.flag : null);
export const rowsOf = (l: WatchList) => [...l.extras, ...l.groups.flatMap((g) => g.rows)];
/** Where a row appended to a list goes: its last section, or the rows with
 *  no section when it has no section. */
export const endOf = (l: WatchList): Row[] => (l.groups.length ? l.groups[l.groups.length - 1].rows : l.extras);
export const newRow = (ticker: string): Row => ({ ticker, short: shownTicker(ticker), last: "—", changePercent: "0.00%", prePostChange: "0.00%", flag: null });

/** Not a value `slug` can give, so no list made by the user takes it. */
export const DELETED_LIST_ID = "deleted_symbols";
export const isDeletedList = (id: string | undefined): boolean => id === DELETED_LIST_ID;

/** A data plugin's list: read-only, the plugin keeps it up to date. */
export const isPluginList = (l: WatchList | undefined): boolean => !!l?.source;

// ── List items ─────────────────────────────────────────────────────────────
// A list read as one sequence, the way it is drawn: the rows with no section,
// then each section header followed by its rows. An item is named by its id:
// the ticker of a row, `###NAME` for a section header. Selection and drags
// work on these ids.

const SECTION_ID_PREFIX = "###";
export const sectionId = (name: string): string => SECTION_ID_PREFIX + name;
export const isSectionId = (id: string): boolean => id.startsWith(SECTION_ID_PREFIX);
export const sectionNameOf = (id: string): string => id.slice(SECTION_ID_PREFIX.length);

/** The section each subsection belongs to (by name): the last section above it. */
export function sectionParents(groups: readonly Group[]): Map<string, string> {
  const out = new Map<string, string>();
  let parent: string | null = null;
  for (const g of groups) {
    if (levelOf(g) === 1) parent = g.name;
    else if (parent != null) out.set(g.name, parent);
  }
  return out;
}

/** Sections as they are left after the headers `gone` are removed: a removed section's subsections become sections. */
export function promoteOrphans(groups: readonly Group[], gone: ReadonlySet<string>): Map<string, 1 | 2> {
  const levels = new Map<string, 1 | 2>();
  let orphan = false;
  for (const g of groups) {
    if (levelOf(g) === 1) orphan = gone.has(g.name);
    levels.set(g.name, levelOf(g) === 2 && orphan ? 1 : levelOf(g));
  }
  return levels;
}

export const withLevel = (g: Group, level: 1 | 2 | undefined): Group => {
  const { level: _, ...rest } = g;
  return level === 2 ? { ...rest, level: 2 } : rest;
};

type ListRows = Pick<WatchList, "groups" | "extras">;

/** A list's sections and rows with no section from its items in order (ids as in `listItems`): each section header
 *  takes the rows after it up to the next one. `levels`: the level of each section (absent: a section). */
export function fromItems(order: readonly string[], rowOf: ReadonlyMap<string, Row>, levels: ReadonlyMap<string, 1 | 2>): Pick<WatchList, "groups" | "extras"> {
  const extras: Row[] = [];
  const groups: Group[] = [];
  let into = extras;
  for (const id of order) {
    if (isSectionId(id)) {
      const name = sectionNameOf(id);
      const g: Group = levels.get(name) === 2 ? { name, rows: [], level: 2 } : { name, rows: [] };
      groups.push(g);
      into = g.rows;
    } else {
      const r = rowOf.get(id);
      if (r) into.push(r);
    }
  }
  return { groups: normalizeLevels(groups), extras };
}

export const levelsOf = (groups: readonly Group[]): Map<string, 1 | 2> => new Map(groups.map((g) => [g.name, levelOf(g)]));

/** Every item of a list, in order. */
export function listItems(l: ListRows): string[] {
  return [...l.extras.map((r) => r.ticker), ...l.groups.flatMap((g) => [sectionId(g.name), ...g.rows.map((r) => r.ticker)])];
}

/** The items on screen: the rows of a collapsed section are left out, and so are the subsections of a collapsed
 *  section. */
export function shownItems(l: ListRows, collapsed: ReadonlySet<string>): string[] {
  const out = l.extras.map((r) => r.ticker);
  let parentClosed = false;
  for (const g of l.groups) {
    if (levelOf(g) === 1) parentClosed = collapsed.has(g.name);
    else if (parentClosed) continue;
    out.push(sectionId(g.name));
    if (!collapsed.has(g.name)) for (const r of g.rows) out.push(r.ticker);
  }
  return out;
}

/** The items a shown section header keeps out of sight (its rows when collapsed; for a collapsed section, also its
 *  subsections and their rows), by the header's id. */
export function hiddenUnder(l: ListRows, shown: readonly string[]): Map<string, string[]> {
  const seen = new Set(shown);
  const out = new Map<string, string[]>();
  let at: string | null = null;
  for (const id of listItems(l)) {
    if (seen.has(id)) at = id;
    else if (at != null) out.set(at, [...(out.get(at) ?? []), id]);
  }
  return out;
}

/** The items `ids` with the whole of each section among them (ids as in `listItems`, in list order): a section
 *  header brings its rows, and a section its subsections and their rows. What a drag or a copy of a section takes. */
export function withSectionContent(l: ListRows, ids: readonly string[]): string[] {
  const picked = new Set(ids);
  const out: string[] = [];
  let carry: 0 | 1 | 2 = 0; // the level of the picked section being carried, 0 = none
  for (const id of listItems(l)) {
    if (isSectionId(id)) {
      const g = l.groups.find((x) => x.name === sectionNameOf(id));
      const level = g ? levelOf(g) : 1;
      if (carry && level <= carry) carry = 0;
      if (!carry && picked.has(id)) carry = level;
    }
    if (carry || picked.has(id)) out.push(id);
  }
  return out;
}

/** Whether the dragged items `ids` may land before / after `targetId`
 *  (`shown` = the items on screen, `groups` = the list's sections). Symbols
 *  go anywhere. A section moves with its rows and subsections, so it only
 *  lands on a section boundary: before a header or after the last item; a
 *  section (not a subsection) only before a section, so it takes no other
 *  section's subsections. */
export function canMoveItems(shown: readonly string[], groups: readonly Group[], ids: readonly string[], targetId: string, after: boolean): boolean {
  const headers = ids.filter(isSectionId);
  if (!headers.length) return true;
  const level = (id: string) => {
    const g = groups.find((x) => x.name === sectionNameOf(id));
    return g ? levelOf(g) : 1;
  };
  const top = headers.some((id) => level(id) === 1);
  const at = shown.indexOf(targetId);
  if (at < 0) return false;
  if (after && at === shown.length - 1) return true;
  // The item the dragged ones would go in front of.
  const next = after ? shown[at + 1] : targetId;
  return isSectionId(next) && (!top || level(next) === 1);
}

/** Whether the dragged items `ids` may go into the section `targetId` (a drop on the lower half of its header): they
 *  hold a section, and `targetId` is a section (not a subsection) that is not among them. Their sections become its
 *  subsections, a section's own subsections with it (two levels at most). */
export function canNestItems(groups: readonly Group[], ids: readonly string[], targetId: string): boolean {
  if (!isSectionId(targetId) || ids.includes(targetId) || !ids.some(isSectionId)) return false;
  const g = groups.find((x) => x.name === sectionNameOf(targetId));
  return !!g && levelOf(g) === 1;
}

/** Whether the dragged items `ids` may leave the section `targetId` (a subsection dragged to the start edge): they
 *  hold a subsection and no section, and `targetId` is a section (not a subsection) that is not among them. */
export function canUnnestItems(groups: readonly Group[], ids: readonly string[], targetId: string): boolean {
  const level = (id: string) => {
    const g = groups.find((x) => x.name === sectionNameOf(id));
    return g ? levelOf(g) : 1;
  };
  const headers = ids.filter(isSectionId);
  if (!headers.length || headers.some((id) => level(id) === 1)) return false;
  return isSectionId(targetId) && !ids.includes(targetId) && groups.some((g) => g.name === sectionNameOf(targetId)) && level(targetId) === 1;
}

/** A name not in `used`: `base`, then `base 2`, `base 3`, … (`first` = the
 *  name starts at `base 1`). */
export function freeName(used: readonly string[], base: string, first = false): string {
  const set = new Set(used);
  const one = first ? `${base} 1` : base;
  if (!set.has(one)) return one;
  let n = 2;
  while (set.has(`${base} ${n}`)) n++;
  return `${base} ${n}`;
}

/** Where "Add symbol" inserts:
 *  `{ section }` = right after that section's header (section right-click),
 *  `{ section, after }` = right after that row (row right-click; `section` is
 *  the row's section, null = extras), `{ section: null }` = top of the list,
 *  `null` = end of the list (header button). */
export type AddAnchor = { section: string | null; after?: undefined } | { section: string | null; after: string } | null;
