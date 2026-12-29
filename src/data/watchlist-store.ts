/*
 * Multi-list watchlist store — holds several named lists (each with its own
 * sections + ungrouped "extras"), tracks the active one, and persists the whole
 * thing to kv. Seeded from WATCHLIST_TABS + GROUPS: the active
 * list gets the seed sections; the others start empty.
 *
 * This backs the watchlist-menu actions (Create / Make a copy / Rename / Add
 * section / Clear list / Upload) and the quick-switch toolbar. It is a process
 * singleton — a createRoot autosave effect mirrors every change to storage.
 */
import { createRoot, createEffect, createSignal, on, untrack } from "solid-js";
import { createStore, produce, unwrap } from "solid-js/store";
import {
  GROUPS,
  WATCHLIST_TABS,
  levelOf,
  sectionToken,
  type FlagColor,
  type Group,
  type Row,
  type SortKey,
} from "./watchlist";
import * as symbolFlags from "./symbol-flags";
import * as kv from "./kv";
import { MAX_LIST_ITEMS, listFull, listItemCount } from "./watchlist-limit";
import { isFullSymbol, shownTicker, toFullSymbol } from "./datafeed";
import { isTauri } from "./runtime";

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

/** Per-list price-move alert: notify when any symbol's |change%| ≥ threshold.
 *  Keyed by list id; absent = no alert. A local list alert. */
type AlertMap = Record<string, number>;
/** When a list alert was made and whether it is paused (the Alerts panel's
 *  date-created sort, Pause / Restart). Keyed by list id like the thresholds. */
export type ListAlertMeta = { createdAt: number; paused?: boolean };
type AlertMetaMap = Record<string, ListAlertMeta>;

type StoreShape = { lists: WatchList[]; activeId: string; alerts: AlertMap; alertMeta: AlertMetaMap; v?: number };

/** Saved shape version. 2: the rows with no section come before the first
 *  section (they came after the last one). */
const SHAPE_VERSION = 2;

const STORAGE_KEY = "ot:watchlist:lists:v1";

function slug(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "list";
}

function cloneGroups(gs: Group[]): Group[] {
  return gs.map((g) => ({ ...g, rows: g.rows.map((r) => ({ ...r })) }));
}

/** A subsection belongs to the section above it: the first section of a list cannot be one. Other levels than 2 are
 *  not kept (a section). */
function normalizeLevels(groups: Group[]): Group[] {
  return groups.map((g, i) => {
    if (g.level === 2 && i > 0) return g;
    if (!("level" in g)) return g;
    const { level: _, ...rest } = g;
    return rest;
  });
}

/** Section names are unique in a list: a name already in use takes " 2",
 *  " 3", … (lists saved before the rule, imported files). */
function dedupeSections(groups: Group[]): Group[] {
  const used = new Set<string>();
  return groups.map((g) => {
    let name = g.name;
    for (let n = 2; used.has(name); n++) name = `${g.name} ${n}`;
    used.add(name);
    return name === g.name ? g : { ...g, name };
  });
}

function seed(): StoreShape {
  const lists: WatchList[] = WATCHLIST_TABS.map((t) => ({
    id: slug(t.name),
    name: t.name,
    flag: t.flag,
    emoji: t.emoji,
    // Only the seeded (active) list carries section data; the rest are empty
    // until the user adds symbols.
    groups: t.active ? cloneGroups(GROUPS) : [],
    extras: [],
    favorite: false,
    sort: "default",
  }));
  const active = WATCHLIST_TABS.find((t) => t.active) ?? WATCHLIST_TABS[0];
  return { lists, activeId: slug(active.name), alerts: {}, alertMeta: {}, v: SHAPE_VERSION };
}

function isValid(s: unknown): s is StoreShape {
  return (
    !!s &&
    typeof s === "object" &&
    Array.isArray((s as StoreShape).lists) &&
    (s as StoreShape).lists.length > 0 &&
    typeof (s as StoreShape).activeId === "string"
  );
}

function load(): StoreShape {
  try {
    const raw = kv.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (isValid(parsed)) {
        // Normalise fields added in later versions so older saves still load.
        parsed.lists = parsed.lists.map((l) => ({
          ...l,
          groups: normalizeLevels(dedupeSections(l.groups ?? [])),
          extras: l.extras ?? [],
          collapsed: (l.collapsed ?? []).filter((n) => (l.groups ?? []).some((g) => g.name === n)),
          favorite: l.favorite ?? false,
          sort: "default" as SortKey,
        }));
        parsed.alerts ??= {};
        parsed.alertMeta ??= {};
        // Older saves drew the rows with no section after the last section:
        // they join it, so every row stays where it was on screen.
        if ((parsed.v ?? 1) < SHAPE_VERSION) {
          for (const l of parsed.lists) {
            if (!l.groups.length || !l.extras.length) continue;
            const last = l.groups[l.groups.length - 1];
            last.rows = [...last.rows, ...l.extras];
            l.extras = [];
          }
          parsed.v = SHAPE_VERSION;
        }
        // Repair a dangling activeId (e.g. the active list was removed).
        if (!parsed.lists.some((l) => l.id === parsed.activeId)) {
          parsed.activeId = parsed.lists[0].id;
        }
        return parsed;
      }
    }
  } catch {
    /* malformed / unavailable — fall back to the seed */
  }
  return seed();
}

const [state, setState] = createStore<StoreShape>(load());

// Flags moved to one flag per symbol (symbol-flags.ts): the first run takes
// the row flags of every list (first colour found wins).
if (symbolFlags.needsMigration()) {
  const pairs: [string, FlagColor][] = [];
  for (const l of state.lists) {
    for (const g of l.groups) for (const r of g.rows) if (r.flag) pairs.push([r.ticker, r.flag]);
    for (const r of l.extras) if (r.flag) pairs.push([r.ticker, r.flag]);
  }
  symbolFlags.seedFlags(pairs);
}

/** The shown list another window saved, while this one shows `mine` (#387): written back as read, so the two
 *  windows don't save their own lists over each other's in turn. Dropped when this window shows another list. */
let external: { mine: string; theirs: string } | null = null;

// Autosave: a root-scoped effect serialises the store on every change.
createRoot(() => {
  createEffect(() => {
    const shown = state.activeId;
    if (external && external.mine !== shown) external = null;
    try {
      kv.setItem(
        STORAGE_KEY,
        JSON.stringify({
          lists: state.lists.map((l) => ({ ...l, sort: "default" })),
          activeId: external?.theirs ?? shown,
          alerts: state.alerts,
          alertMeta: state.alertMeta,
          v: SHAPE_VERSION,
        }),
      );
    } catch {
      /* best-effort */
    }
  });
});

// Recently used lists (the watchlist menu): a list goes to the top when it is
// opened, five at most, newest first (the reference app's recent symbol
// lists); a deleted list leaves it.
const RECENTS_KEY = "ot:watchlist:recents";
const RECENTS_MAX = 5;
function loadRecents(): string[] {
  try {
    const v = JSON.parse(kv.getItem(RECENTS_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, RECENTS_MAX) : [];
  } catch {
    return [];
  }
}
const [recents, setRecentsRaw] = createSignal<string[]>(loadRecents());
function setRecents(next: string[]): void {
  setRecentsRaw(next);
  kv.setItem(RECENTS_KEY, JSON.stringify(next));
}
kv.onExternalChange(RECENTS_KEY, () => setRecentsRaw(loadRecents()));
createRoot(() => {
  createEffect(
    on(() => state.activeId, (id) => {
      if (id) setRecents([id, ...untrack(recents).filter((x) => x !== id)].slice(0, RECENTS_MAX));
    }, { defer: true }),
  );
});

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

// Rows holding a bare ticker (lists saved before full names, imported files)
// get their primary listing: quotes, sessions and the chart key on the full
// name. Runs again whenever such a row appears. Each name is asked once, a few
// at a time, and the answers are written together, to the rows that hold
// them: asking every bare name again on each answer, and rewriting every list
// for each, froze the window on an uploaded list of a few dozen bare tickers
// (#358). The web server takes about ten calls a second from one visitor: there
// the names are asked one by one, spaced out.
{
  const web = typeof window !== "undefined" && !isTauri();
  const AT_ONCE = web ? 1 : 4;
  const GAP_MS = web ? 120 : 0;
  /** A failed lookup (offline, busy server) is asked again a minute later, twice at most; then on the next start. */
  const RETRY_MS = 60_000;
  const RETRIES = 2;
  const asked = new Set<string>();
  const known = new Map<string, string>();
  const tries = new Map<string, number>();
  const queue: string[] = [];
  let running = 0;
  const found = new Map<string, string>();
  let writing = false;
  const write = () => {
    writing = false;
    if (!found.size) return;
    const names = new Map(found);
    found.clear();
    setState("lists", (l) => [...l.extras, ...l.groups.flatMap((g) => g.rows)].some((r) => names.has(r.ticker)), produce((l: WatchList) => giveFullNames(l, names)));
  };
  const later = (bare: string, full: string) => {
    found.set(bare, full);
    if (!writing) {
      writing = true;
      queueMicrotask(write);
    }
  };
  const pump = () => {
    while (running < AT_ONCE && queue.length) {
      const b = queue.shift()!;
      running++;
      void toFullSymbol(b)
        .then(
          (full) => {
            // A name that resolves to no exchange stays as typed.
            if (!isFullSymbol(full)) return;
            known.set(b, full);
            later(b, full);
          },
          () => {
            const n = (tries.get(b) ?? 0) + 1;
            tries.set(b, n);
            if (n <= RETRIES) {
              setTimeout(() => {
                queue.push(b);
                pump();
              }, RETRY_MS);
            }
          },
        )
        .finally(() => {
          running--;
          setTimeout(pump, GAP_MS);
        });
    }
  };
  createRoot(() => {
    createEffect(() => {
      for (const l of state.lists) {
        for (const r of [...l.groups.flatMap((g) => g.rows), ...l.extras]) {
          const b = r.ticker;
          if (isFullSymbol(b)) continue;
          const full = known.get(b);
          if (full) later(b, full);
          else if (!asked.has(b)) {
            asked.add(b);
            queue.push(b);
          }
        }
      }
      pump();
    });
  });
}

// Live cross-window sync: when another window edits any list, re-load the whole
// shape (setState merges lists/alerts; the autosave effect above then
// re-serialises to an identical string, which kv.setItem dedups to a no-op).
kv.onExternalChange(STORAGE_KEY, () => {
  beforeSort.clear();
  const next = load();
  // The shown list is the tab's (#387): another window showing another list keeps this one's, unless it was deleted.
  const mine = next.lists.some((l) => l.id === state.activeId) ? state.activeId : next.activeId;
  external = { mine, theirs: next.activeId };
  setState({ ...next, activeId: mine });
});

// ── Colour lists ("Red list", "Blue list", …) ────────────────────────────
// The reference app's flagged lists: one list per flag colour holding the
// symbols flagged with it. They are store lists (id `color-<colour>`, `flag`
// = the colour) kept in step with symbol-flags.ts both ways: a flag change
// rebuilds the colour lists' rows; adding / removing a row of a colour list
// (any store mutator) flags / unflags the symbol (`syncColorFlags`). The
// list dialog shows them under "Flagged lists" (Red always, the others when
// they hold symbols).

export const COLOR_LIST_TITLES: Partial<Record<FlagColor, string>> = {
  red: "Red list",
  blue: "Blue list",
  green: "Green list",
  orange: "Orange list",
  purple: "Purple list",
  cyan: "Cyan list",
  pink: "Pink list",
};
const COLOR_ORDER: FlagColor[] = ["red", "blue", "green", "orange", "purple", "cyan", "pink"];
export const colorListId = (c: FlagColor) => `color-${c}`;
/** One of the colour lists (a user's list named "Color picks" has the id "color-picks"). */
export const isColorListId = (id: string): boolean => COLOR_ORDER.some((c) => colorListId(c) === id);
const colorOfList = (l: WatchList): FlagColor | null => (isColorListId(l.id) ? l.flag : null);
const rowsOf = (l: WatchList) => [...l.extras, ...l.groups.flatMap((g) => g.rows)];
/** Where a row appended to a list goes: its last section, or the rows with
 *  no section when it has no section. */
const endOf = (l: WatchList): Row[] => (l.groups.length ? l.groups[l.groups.length - 1].rows : l.extras);
export const newRow = (ticker: string): Row => ({ ticker, short: shownTicker(ticker), last: "—", changePercent: "0.00%", prePostChange: "0.00%", flag: null });

// Every colour list exists (empty ones are hidden by the dialog).
{
  const missing = COLOR_ORDER.filter((c) => !state.lists.some((l) => l.id === colorListId(c)));
  if (missing.length) {
    setState("lists", (ls) => [
      ...ls,
      ...missing.map((c): WatchList => ({ id: colorListId(c), name: COLOR_LIST_TITLES[c] ?? c, flag: c, emoji: null, groups: [], extras: [], favorite: false, sort: "default" })),
    ]);
  }
}

/** Flags → colour lists: each colour list holds exactly the symbols flagged
 *  with its colour (rows kept in place, new ones appended). */
createRoot(() => {
  createEffect(() => {
    const flags = symbolFlags.allFlags();
    const byColor = new Map<FlagColor, string[]>();
    for (const [sym, c] of Object.entries(flags)) {
      if (!c) continue;
      const a = byColor.get(c) ?? [];
      a.push(sym);
      byColor.set(c, a);
    }
    untrack(() => {
      state.lists.forEach((l, i) => {
        const c = colorOfList(l);
        if (!c) return;
        const want = new Set(byColor.get(c) ?? []);
        const have = new Set(rowsOf(l).map((r) => r.ticker));
        const add = [...want].filter((s) => !have.has(s));
        const drop = [...have].some((s) => !want.has(s));
        if (!add.length && !drop) return;
        setState("lists", i, produce((wl: WatchList) => {
          for (const g of wl.groups) g.rows = g.rows.filter((r) => want.has(r.ticker));
          wl.extras = wl.extras.filter((r) => want.has(r.ticker));
          endOf(wl).push(...add.map(newRow));
        }));
      });
    });
  });
});

// ── "Deleted symbols" ───────────────────────────────────────────────────────
// The symbols removed from a list (remove button, Delete key, "Clear list",
// a list row unchecked in an "Add … to" menu) go to one list named "Deleted
// symbols", made on the first removal. It keeps the 100 most recent symbols,
// has no section, and a symbol removed from it is gone. It cannot be renamed,
// removed or made a favourite, and no "Add … to" menu offers it.

/** Not a value `slug` can give, so no list made by the user takes it. */
export const DELETED_LIST_ID = "deleted_symbols";
export const isDeletedList = (id: string | undefined): boolean => id === DELETED_LIST_ID;
const DELETED_MAX = 100;

/** A data plugin's list: read-only, the plugin keeps it up to date. */
export const isPluginList = (l: WatchList | undefined): boolean => !!l?.source;
const isPluginListId = (id: string): boolean => isPluginList(state.lists.find((l) => l.id === id));
/** A list whose symbols and sections are not changed by hand: a plugin's. */
export const isLockedList = (id: string | undefined): boolean => id != null && isPluginListId(id);

/** Rows that left the list `fromId` join "Deleted symbols". */
function keepDeleted(fromId: string, rows: readonly Row[]): void {
  if (isDeletedList(fromId) || !rows.length) return;
  const i = state.lists.findIndex((l) => l.id === DELETED_LIST_ID);
  const cur = i >= 0 ? rowsOf(unwrap(state.lists[i])) : [];
  const have = new Set(cur.map((r) => r.ticker));
  const next = [...cur];
  for (const r of rows) {
    if (have.has(r.ticker)) continue;
    have.add(r.ticker);
    next.push({ ...r, flag: null });
  }
  const extras = next.slice(-DELETED_MAX);
  if (i < 0) {
    setState("lists", (ls) => [
      ...ls,
      { id: DELETED_LIST_ID, name: "Deleted symbols", flag: null, emoji: null, groups: [], extras, favorite: false, sort: "default" as SortKey },
    ]);
    return;
  }
  setState("lists", i, produce((wl: WatchList) => {
    wl.groups = [];
    wl.extras = extras;
  }));
  dropSort(DELETED_LIST_ID);
}

/** Colour lists → flags, after a store mutation: a symbol added to a colour
 *  list takes its colour; a symbol of that colour missing from it is
 *  unflagged. */
function syncColorFlags(): void {
  const flags = symbolFlags.allFlags();
  for (const l of state.lists) {
    const c = colorOfList(l);
    if (!c) continue;
    const inList = new Set(rowsOf(l).map((r) => r.ticker));
    for (const s of inList) if (flags[s] !== c) symbolFlags.setFlag(s, c);
    for (const [s, fc] of Object.entries(flags)) if (fc === c && !inList.has(s)) symbolFlags.setFlag(s, null);
  }
}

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
function promoteOrphans(groups: readonly Group[], gone: ReadonlySet<string>): Map<string, 1 | 2> {
  const levels = new Map<string, 1 | 2>();
  let orphan = false;
  for (const g of groups) {
    if (levelOf(g) === 1) orphan = gone.has(g.name);
    levels.set(g.name, levelOf(g) === 2 && orphan ? 1 : levelOf(g));
  }
  return levels;
}

const withLevel = (g: Group, level: 1 | 2 | undefined): Group => {
  const { level: _, ...rest } = g;
  return level === 2 ? { ...rest, level: 2 } : rest;
};

type ListRows = Pick<WatchList, "groups" | "extras">;

/** A list's sections and rows with no section from its items in order (ids as in `listItems`): each section header
 *  takes the rows after it up to the next one. `levels`: the level of each section (absent: a section). */
function fromItems(order: readonly string[], rowOf: ReadonlyMap<string, Row>, levels: ReadonlyMap<string, 1 | 2>): Pick<WatchList, "groups" | "extras"> {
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

const levelsOf = (groups: readonly Group[]): Map<string, 1 | 2> => new Map(groups.map((g) => [g.name, levelOf(g)]));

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
function hiddenUnder(l: ListRows, shown: readonly string[]): Map<string, string[]> {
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

// ── UI request bus ─────────────────────────────────────────────────────────
// Lets a global shortcut (Shift+W) ask the watchlist — which only mounts while
// the rail's "base" tab is open — to pop the "Open list" picker. A consume-once
// flag (not persisted): App sets it, the watchlist's mount-time effect consumes
// it exactly once, so it works whether the panel is already mounted or mounts
// in response, and never re-fires on a later remount or page reload.
const [openListPending, setOpenListPending] = createSignal(false);
/** Ask the (mounted-or-about-to-mount) watchlist to open the "Open list" picker. */
export const requestOpenList = (): void => {
  setOpenListPending(true);
};
/** Reactively true exactly once per request; clears the flag as it reads it. */
export const consumeOpenListRequest = (): boolean => {
  if (!openListPending()) return false;
  setOpenListPending(false);
  return true;
};

// ── List-alert fired dedupe ─────────────────────────────────────────────────
// The fired (list, symbol) entries behind the per-list price-move alert. Lives
// here (not in Watchlist.tsx, whose module-scope evaluator consumes it) so
// deleteList can clear a removed list's entries without an import cycle.
// Persists to kv so a reload doesn't re-fire; saving a new threshold re-arms
// the list (clearFiredForList, from the watchlist's saveAlert).
const FIRED_ALERTS_KEY = "ot:watchlist:list-alert-fired:v1";
function loadFiredAlerts(): Set<string> {
  try {
    const raw = kv.getItem(FIRED_ALERTS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return new Set(parsed.filter((k) => typeof k === "string"));
    }
  } catch {
    /* malformed — start empty */
  }
  return new Set();
}
/** The fired `${listId}:${SYMBOL}` keys — mutate via has/add + saveFiredAlerts. */
export const firedAlerts = loadFiredAlerts();
export function saveFiredAlerts(): void {
  try {
    kv.setItem(FIRED_ALERTS_KEY, JSON.stringify([...firedAlerts]));
  } catch {
    /* best-effort */
  }
}
kv.onExternalChange(FIRED_ALERTS_KEY, () => {
  firedAlerts.clear();
  for (const k of loadFiredAlerts()) firedAlerts.add(k);
});

/** Re-arm a list's alert: forget its fired (list, symbol) entries. */
export function clearFiredForList(listId: string): void {
  let changed = false;
  for (const k of [...firedAlerts]) {
    if (k.startsWith(`${listId}:`)) {
      firedAlerts.delete(k);
      changed = true;
    }
  }
  if (changed) saveFiredAlerts();
}

const activeIndex = () => state.lists.findIndex((l) => l.id === state.activeId);

/** Row order of a list from before its first sort (tickers per section, then
 *  the ungrouped rows), keyed by list id. Held in memory only. */
const beforeSort = new Map<string, { groups: string[][]; extras: string[] }>();

/** Forget a list's sort: its current order is its own order from now on. */
function dropSort(id: string): void {
  beforeSort.delete(id);
  const i = state.lists.findIndex((l) => l.id === id);
  if (i >= 0 && state.lists[i].sort !== "default") setState("lists", i, "sort", "default");
}

/** Mutate the active list in place (via solid-store `produce`). A change of
 *  the list's content ends its sort (`keepSort` for the few that do not
 *  touch the rows). A section that left the list leaves the collapsed ones. */
function mutateActive(fn: (l: WatchList) => void, keepSort = false): void {
  const i = activeIndex();
  // A plugin's list only takes a sort or a collapsed section.
  if (i >= 0 && !keepSort && state.lists[i].source) return;
  if (i >= 0) {
    setState("lists", i, produce((l: WatchList) => {
      fn(l);
      if (l.collapsed?.length) l.collapsed = l.collapsed.filter((n) => l.groups.some((g) => g.name === n));
    }));
    if (!keepSort) dropSort(state.lists[i].id);
  }
  syncColorFlags();
}

/** Run a change that adds or removes items of the list at index `i`: a
 *  collapsed section that holds more rows after it opens. */
function openGrown(i: number, run: () => void): void {
  const before = new Map((state.lists[i]?.groups ?? []).map((g) => [g.name, g.rows.length]));
  run();
  const l = state.lists[i];
  if (!l?.collapsed?.length) return;
  const grown = new Set(l.groups.filter((g) => g.rows.length > (before.get(g.name) ?? 0)).map((g) => g.name));
  // A subsection that grew opens its section too.
  for (const [sub, parent] of sectionParents(l.groups)) if (grown.has(sub)) grown.add(parent);
  if (l.collapsed.some((n) => grown.has(n))) setState("lists", i, "collapsed", (c) => (c ?? []).filter((n) => !grown.has(n)));
}

/** A name not in `used`: `base`, then `base 2`, `base 3`, … (`first` = the
 *  name starts at `base 1`). */
function freeName(used: readonly string[], base: string, first = false): string {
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

const shortOf = (name: string) => shownTicker(name);

function uniqueName(base: string): string {
  let name = base;
  for (let n = 2; state.lists.some((l) => l.name === name); n++) name = `${base} ${n}`;
  return name;
}
function uniqueId(base: string): string {
  const root = slug(base);
  let id = root;
  for (let n = 2; state.lists.some((l) => l.id === id); n++) id = `${root}-${n}`;
  return id;
}
/** Reactive accessors + mutators. Reading `.groups`/`.extras` off `active()`
 *  is fine-grained reactive through the store proxy. */
export const watchlistStore = {
  lists: () => state.lists,
  /** Lists shown in pickers and menus: the colour lists only when they hold
   *  symbols (the Red list always) or are open. */
  shownLists: (): WatchList[] =>
    state.lists.filter((l) => !isColorListId(l.id) || l.flag === "red" || l.id === state.activeId || rowsOf(l).length > 0),
  activeId: () => state.activeId,
  /** Recently opened lists, newest first (existing lists only). */
  recentLists: (): WatchList[] =>
    recents().map((id) => state.lists.find((l) => l.id === id)).filter((l): l is WatchList => !!l),
  active: (): WatchList | undefined => state.lists.find((l) => l.id === state.activeId),

  setActive(id: string): void {
    if (!state.lists.some((l) => l.id === id)) return;
    // The list left behind keeps its sorted order, not its sort state.
    if (id !== state.activeId) dropSort(state.activeId);
    setState("activeId", id);
  },

  /** Create a new empty list and switch to it; returns its id. */
  createList(name = "New list"): string {
    const nm = uniqueName(name);
    const id = uniqueId(nm);
    setState("lists", (ls) => [...ls, { id, name: nm, flag: null, emoji: null, groups: [], extras: [], favorite: false, sort: "default" }]);
    setState("activeId", id);
    return id;
  },

  /** Duplicate the active list (sections + extras) as `name` and switch to the copy. */
  copyActive(name?: string): string {
    const a = state.lists[activeIndex()];
    if (!a) return state.activeId;
    if (listItemCount(a) > MAX_LIST_ITEMS) {
      listFull();
      return state.activeId;
    }
    const nm = uniqueName(name ?? `${a.name} copy`);
    const id = uniqueId(nm);
    setState("lists", (ls) => [
      ...ls,
      { id, name: nm, flag: null, emoji: null, groups: cloneGroups(a.groups), extras: a.extras.map((r) => ({ ...r })), collapsed: [...(a.collapsed ?? [])], favorite: false, sort: "default" },
    ]);
    setState("activeId", id);
    return id;
  },

  /** Duplicate any list by id (sections + extras); does NOT switch active.
   *  Returns the copy's id. */
  copyList(id: string, name?: string): string | undefined {
    const src = state.lists.find((l) => l.id === id);
    if (!src) return undefined;
    if (listItemCount(src) > MAX_LIST_ITEMS) {
      listFull();
      return undefined;
    }
    const nm = uniqueName(name ?? `${src.name} copy`);
    const cid = uniqueId(nm);
    setState("lists", (ls) => [
      ...ls,
      { id: cid, name: nm, flag: null, emoji: null, groups: cloneGroups(src.groups), extras: src.extras.map((r) => ({ ...r })), collapsed: [...(src.collapsed ?? [])], favorite: false, sort: "default" },
    ]);
    return cid;
  },

  /** Delete a list by id. No-op on the last remaining list; if the active list
   *  is removed, the first surviving list becomes active. Also drops the list's
   *  alert threshold + fired-dedupe entries — a recreated list with the same
   *  name re-slugs to the same id and must not inherit them. */
  deleteList(id: string): void {
    // Colour lists cannot be deleted (they are the flagged symbols), nor
    // can "Deleted symbols".
    if (state.lists.length <= 1 || isColorListId(id) || isDeletedList(id)) return;
    const wasActive = state.activeId === id;
    setState("lists", (ls) => ls.filter((l) => l.id !== id));
    if (wasActive) setState("activeId", state.lists[0]?.id ?? "");
    if (id in state.alerts) {
      setState("alerts", produce((a: AlertMap) => {
        delete a[id];
      }));
    }
    if (id in state.alertMeta) {
      setState("alertMeta", produce((m: AlertMetaMap) => {
        delete m[id];
      }));
    }
    clearFiredForList(id);
    if (recents().includes(id)) setRecents(recents().filter((x) => x !== id));
  },

  /** Rename a list by id. */
  renameList(id: string, name: string): void {
    const i = state.lists.findIndex((l) => l.id === id);
    if (i >= 0 && !isDeletedList(id) && !state.lists[i].source) setState("lists", i, "name", (cur) => name.trim() || cur);
  },

  /** Set the emoji shown before a list's name (the list manager's name field); "" removes it. */
  setListEmoji(id: string, emoji: string): void {
    const i = state.lists.findIndex((l) => l.id === id);
    if (i >= 0 && !isDeletedList(id)) setState("lists", i, "emoji", emoji || null);
  },

  /** Move a list just before (or after) another one: the list manager's drag and drop. The order of the lists is
   *  the order of the list manager's sections and of the favourites bar. */
  moveList(id: string, targetId: string, after: boolean): void {
    if (id === targetId) return;
    const moving = state.lists.find((l) => l.id === id);
    if (!moving || !state.lists.some((l) => l.id === targetId)) return;
    const rest = state.lists.filter((l) => l.id !== id);
    const at = rest.findIndex((l) => l.id === targetId) + (after ? 1 : 0);
    setState("lists", [...rest.slice(0, at), moving, ...rest.slice(at)]);
  },

  /** Toggle a list's flagged/favourite state (the list-manager star). */
  toggleFavorite(id: string): void {
    const i = state.lists.findIndex((l) => l.id === id);
    if (i >= 0 && !isDeletedList(id)) setState("lists", i, "favorite", (f) => !f);
  },

  /** Create a list from imported sections (and any ungrouped symbols). A flat
   *  symbol list (no `###` headers) lands as a single "IMPORTED" section so it
   *  renders under a header like the rest. Returns its id, null when it
   *  would hold more than MAX_LIST_ITEMS items (no list is made). */
  importList(name: string, groups: Group[], extras: Row[] = []): string | null {
    let finalGroups = normalizeLevels(dedupeSections(groups));
    let finalExtras = extras;
    if (!groups.length && extras.length) {
      finalGroups = [{ name: "IMPORTED", rows: extras }];
      finalExtras = [];
    }
    if (listItemCount({ groups: finalGroups, extras: finalExtras }) > MAX_LIST_ITEMS) {
      listFull();
      return null;
    }
    const nm = uniqueName(name || "Imported list");
    const id = uniqueId(nm);
    setState("lists", (ls) => [...ls, { id, name: nm, flag: null, emoji: null, groups: finalGroups, extras: finalExtras, favorite: false, sort: "default" }]);
    setState("activeId", id);
    return id;
  },

  /** Sort the active list: `sorter` re-orders the rows of each section and of
   *  the ungrouped rows, once, and that order becomes the list's order. The
   *  order from before the first sort is kept for `resetSort`. */
  applySort(key: Exclude<SortKey, "default">, sorter: (rows: Row[]) => Row[]): void {
    mutateActive((l) => {
      if (l.sort === "default") {
        beforeSort.set(l.id, {
          groups: l.groups.map((g) => g.rows.map((r) => r.ticker)),
          extras: l.extras.map((r) => r.ticker),
        });
      }
      for (const g of l.groups) g.rows = sorter(g.rows);
      l.extras = sorter(l.extras);
      l.sort = key;
    }, true);
  },
  /** Back to the order from before the sort. */
  resetSort(): void {
    mutateActive((l) => {
      const snap = beforeSort.get(l.id);
      if (snap) {
        // Rows not in the snapshot keep their place after the known ones.
        const restore = (rows: Row[], order: string[] | undefined): Row[] => {
          const at = new Map((order ??= []).map((t, i) => [t, i]));
          const pos = (r: Row) => at.get(r.ticker) ?? order.length;
          return [...rows].sort((a, b) => pos(a) - pos(b));
        };
        l.groups.forEach((g, i) => {
          g.rows = restore(g.rows, snap.groups[i]);
        });
        l.extras = restore(l.extras, snap.extras);
      }
      l.sort = "default";
    }, true);
    beforeSort.delete(state.activeId);
  },

  renameActive(name: string): void {
    if (isDeletedList(state.activeId) || isPluginListId(state.activeId)) return;
    mutateActive((l) => {
      l.name = name.trim() || l.name;
    }, true);
  },
  /** Remove every row and section of the active list. */
  clearActive(): void {
    const cur = state.lists[activeIndex()];
    if (!cur || cur.source) return;
    const gone = rowsOf(unwrap(cur));
    mutateActive((l) => {
      l.groups = [];
      l.extras = [];
    });
    keepDeleted(cur.id, gone);
  },
  /** Add a section named "SECTION 1", "SECTION 2", … Its header goes before
   *  the row `before`, so the section starts at that row and takes the rows
   *  under it up to the next header; with no such row it goes to the end of
   *  the list. It takes the level of the section it starts in, or of the
   *  header `before` (a subsection in a subsection). Returns its name ("" when
   *  none was added). */
  addSection(before: string | null): string {
    let name = "";
    const cur = state.lists[activeIndex()];
    if (!cur || isDeletedList(cur.id) || cur.source) return name;
    if (listItemCount(cur) + 1 > MAX_LIST_ITEMS) {
      listFull();
      return name;
    }
    mutateActive((l) => {
      name = freeName(l.groups.map((g) => g.name), "SECTION", true);
      const g: Group = { name, rows: [] };
      // Before a section header: an empty section in front of it.
      const gi = before != null && isSectionId(before) ? l.groups.findIndex((x) => x.name === sectionNameOf(before)) : -1;
      if (gi >= 0) {
        if (gi > 0 && l.groups[gi].level === 2) g.level = 2;
        l.groups.splice(gi, 0, g);
        return;
      }
      const at =before == null ? -1 : l.extras.findIndex((r) => r.ticker === before);
      if (at >= 0) {
        g.rows = l.extras.splice(at);
        l.groups.unshift(g);
        return;
      }
      for (let i = 0; before != null && i < l.groups.length; i++) {
        const j = l.groups[i].rows.findIndex((r) => r.ticker === before);
        if (j < 0) continue;
        g.rows = l.groups[i].rows.splice(j);
        if (l.groups[i].level === 2) g.level = 2;
        l.groups.splice(i + 1, 0, g);
        return;
      }
      l.groups.push(g);
    });
    return name;
  },
  /** Rename a section: the name is trimmed and upper-cased, an empty one is
   *  ignored, and a name another section holds takes " 2", " 3", … A
   *  collapsed section stays collapsed. Returns the section's name after it. */
  renameSection(oldName: string, newName: string): string {
    const wanted = newName.trim().toUpperCase();
    const cur = state.lists[activeIndex()];
    if (!wanted || wanted === oldName || !cur?.groups.some((g) => g.name === oldName)) return oldName;
    const name = freeName(cur.groups.map((g) => g.name), wanted);
    mutateActive((l) => {
      const g = l.groups.find((g) => g.name === oldName);
      if (g) g.name = name;
      if (l.collapsed) l.collapsed = l.collapsed.map((n) => (n === oldName ? name : n));
    });
    return name;
  },
  /** Collapse / expand sections of the active list. */
  setSectionsCollapsed(names: readonly string[], value: boolean): void {
    mutateActive((l) => {
      const set = new Set(l.collapsed ?? []);
      for (const n of names) value ? set.add(n) : set.delete(n);
      l.collapsed = [...set];
    }, true);
  },
  /** Insert rows into the active list at `anchor`.
   *  Rows already in the list are skipped: same full name, or a row stored
   *  under the new row's short name (both are checked). A missing anchor falls
   *  back to the end of the list, so an appended symbol joins the last
   *  section. Returns the added tickers; null when they would take the list
   *  past MAX_LIST_ITEMS items: then none is added. */
  addSymbols(rows: Row[], anchor: AddAnchor): string[] | null {
    const cur = state.lists[activeIndex()];
    if (!cur || cur.source) return [];
    const raw = unwrap(cur);
    const has = (t: string) =>
      isSectionId(t)
        ? raw.groups.some((g) => g.name === sectionNameOf(t))
        : raw.groups.some((g) => g.rows.some((r) => r.ticker === t || r.ticker === shortOf(t))) ||
          raw.extras.some((r) => r.ticker === t || r.ticker === shortOf(t));
    // `####NAME` makes a subsection.
    const subs = new Set<string>();
    const fresh: Row[] = [];
    for (const given of rows) {
      const tok = sectionToken(given.ticker);
      if (tok && !tok.name) continue;
      const r = tok ? { ...given, ticker: sectionId(tok.name) } : given;
      if (has(r.ticker) || fresh.some((f) => f.ticker === r.ticker)) continue;
      if (tok?.level === 2) subs.add(tok.name);
      fresh.push(r);
    }
    if (!fresh.length) return [];
    if (listItemCount(raw) + fresh.length > MAX_LIST_ITEMS) {
      listFull();
      return null;
    }
    // A `###NAME` item (typed in Add symbol, as in the reference) starts a section: the list is read as one
    // sequence, the items go in after the anchor, and every row after a new header up to the next one joins it.
    if (fresh.some((r) => isSectionId(r.ticker))) {
      const items = listItems(raw);
      // A missing anchor falls back to the end of the list.
      const past = (id: string) => (items.includes(id) ? items.indexOf(id) + 1 : items.length);
      const at = !anchor ? items.length : anchor.after != null ? past(anchor.after) : anchor.section == null ? 0 : past(sectionId(anchor.section));
      items.splice(at, 0, ...fresh.map((r) => r.ticker));
      const levels = levelsOf(raw.groups);
      for (const n of subs) levels.set(n, 2);
      const { groups, extras } = fromItems(items, new Map([...rowsOf(raw), ...fresh].map((r) => [r.ticker, r])), levels);
      openGrown(activeIndex(), () => mutateActive((l) => {
        l.groups = groups;
        l.extras = extras;
      }));
      return fresh.map((r) => r.ticker);
    }
    openGrown(activeIndex(), () => mutateActive((l) => {
      const bucket = (s: string | null) => (s == null ? l.extras : l.groups.find((g) => g.name === s)?.rows);
      if (anchor) {
        const dst = bucket(anchor.section);
        if (dst && anchor.after == null) {
          dst.splice(0, 0, ...fresh);
          return;
        }
        const i = dst ? dst.findIndex((r) => r.ticker === anchor.after) : -1;
        if (dst && i >= 0) {
          dst.splice(i + 1, 0, ...fresh);
          return;
        }
      }
      endOf(l).push(...fresh);
    }));
    return fresh.map((r) => r.ticker);
  },
  /** Show a row of the active list under a name (a basket), or under its symbol again (an empty name). */
  setRowName(ticker: string, name: string): void {
    if (isLockedList(state.activeId)) return;
    const wanted = name.trim();
    mutateActive((l) => {
      for (const r of [...l.extras, ...l.groups.flatMap((g) => g.rows)]) {
        if (r.ticker !== ticker) continue;
        if (wanted) r.name = wanted;
        else delete r.name;
      }
    }, true);
  },
  /** Remove a symbol from the active list wherever it sits (section or extras). */
  removeSymbol(ticker: string): void {
    const cur = state.lists[activeIndex()];
    if (!cur || cur.source) return;
    const gone = rowsOf(unwrap(cur)).filter((r) => r.ticker === ticker);
    mutateActive((l) => {
      for (const g of l.groups) g.rows = g.rows.filter((r) => r.ticker !== ticker);
      l.extras = l.extras.filter((r) => r.ticker !== ticker);
    });
    keepDeleted(cur.id, gone);
  },
  /** Move the items `ids` (rows and section headers, ids as in `listItems`)
   *  before / after the item `targetId`, in their order on screen
   *  (drag-and-drop). `mode` "into": into the section `targetId`, its sections
   *  made subsections of it, at its end (see `canNestItems`); "out": the
   *  subsections leave the section `targetId` and are sections right after it
   *  (see `canUnnestItems`). A section header moves alone, so the rows around it
   *  change section: the rows under its new place join it, the rows it leaves
   *  join the section above; the same for the subsections under a section. A
   *  collapsed section (`collapsed` = their names) keeps its rows and
   *  subsections and moves with them. */
  moveItems(ids: readonly string[], targetId: string, after: boolean, collapsed: ReadonlySet<string>, mode?: "into" | "out"): void {
    const cur = state.lists[activeIndex()];
    if (!cur) return;
    if (mode === "into" && !canNestItems(cur.groups, ids, targetId)) return;
    if (mode === "out" && !canUnnestItems(cur.groups, ids, targetId)) return;
    const shown = shownItems(cur, collapsed);
    const picked = new Set(ids);
    const moved = shown.filter((id) => picked.has(id));
    if (!moved.length || picked.has(targetId) || !shown.includes(targetId)) return;
    const order = shown.filter((id) => !picked.has(id));
    // Raw (unwrapped) rows and sections: a moved row keeps its identity.
    const raw = unwrap(cur);
    let at = order.indexOf(targetId) + (after ? 1 : 0);
    if (mode) {
      // Into a section or out of it: at its end, after its rows and subsections.
      const block = new Set(withSectionContent(raw, [targetId]));
      at = order.indexOf(targetId) + 1;
      while (at < order.length && block.has(order[at])) at++;
    }
    order.splice(at, 0, ...moved);
    const hidden = hiddenUnder(raw, shown);
    const all = order.flatMap((id) => [id, ...(hidden.get(id) ?? [])]);
    const levels = levelsOf(raw.groups);
    if (mode) for (const id of moved) if (isSectionId(id)) levels.set(sectionNameOf(id), mode === "into" ? 2 : 1);
    const { groups, extras } = fromItems(all, new Map(rowsOf(raw).map((r) => [r.ticker, r])), levels);
    mutateActive((l) => {
      l.groups = groups;
      l.extras = extras;
      // The section it went into opens, so it shows where it went.
      if (mode === "into" && l.collapsed) l.collapsed = l.collapsed.filter((n) => n !== sectionNameOf(targetId));
    });
  },
  /** Put the active list's items in the order `order` (ids as in `listItems`): the same items, each once, or nothing
   *  changes (false). A section header takes the rows after it up to the next one. The agent's reorder (#441). */
  arrangeActive(order: readonly string[]): boolean {
    const cur = state.lists[activeIndex()];
    if (!cur || cur.source) return false;
    const raw = unwrap(cur);
    const have = listItems(raw);
    const given = new Set(order);
    if (order.length !== have.length || given.size !== order.length || !have.every((id) => given.has(id))) return false;
    const { groups, extras } = fromItems(order, new Map(rowsOf(raw).map((r) => [r.ticker, r])), levelsOf(raw.groups));
    openGrown(activeIndex(), () => mutateActive((l) => {
      l.groups = groups;
      l.extras = extras;
    }));
    return true;
  },
  /** Remove the items `ids` (rows and section headers, ids as in `listItems`)
   *  from the active list. A removed section header leaves its rows: they
   *  join the section above, or the rows with no section; its subsections
   *  become sections. The removed rows join "Deleted symbols". */
  removeItems(ids: readonly string[]): void {
    const cur = state.lists[activeIndex()];
    if (!cur || cur.source) return;
    const picked = new Set(ids);
    const raw = unwrap(cur);
    const levels = promoteOrphans(raw.groups, new Set(raw.groups.filter((g) => picked.has(sectionId(g.name))).map((g) => g.name)));
    const extras: Row[] = raw.extras.filter((r) => !picked.has(r.ticker));
    const groups: Group[] = [];
    let into = extras;
    for (const g of raw.groups) {
      if (!picked.has(sectionId(g.name))) {
        const kept: Group = levels.get(g.name) === 2 ? { name: g.name, rows: [], level: 2 } : { name: g.name, rows: [] };
        groups.push(kept);
        into = kept.rows;
      }
      for (const r of g.rows) if (!picked.has(r.ticker)) into.push(r);
    }
    const gone = rowsOf(raw).filter((r) => picked.has(r.ticker));
    openGrown(activeIndex(), () => mutateActive((l) => {
      l.groups = normalizeLevels(groups);
      l.extras = extras;
    }));
    keepDeleted(cur.id, gone);
  },
  /** Set (or clear, with `null`) the colour flag of symbols, all or none
   *  (false when the colour's list would pass MAX_LIST_ITEMS symbols). Flags
   *  belong to the symbol (symbol-flags.ts): it shows in every list holding it. */
  setRowsFlag(tickers: readonly string[], flag: FlagColor | null): boolean {
    return symbolFlags.flagSymbols(tickers, flag);
  },
  /** Unflag every symbol, in all lists ("Unflag all symbols"). */
  clearAllFlags(): void {
    symbolFlags.clearAllFlags();
  },
  /** Append a row to ANOTHER list ("Add X to watchlist" submenu).
   *  Deduped by full ticker across the target's sections and extras. Returns
   *  true when the row was added, false when it already existed or the list
   *  is full (a no-op) so the caller can word its toast truthfully. */
  addRowTo(listId: string, row: Row): boolean {
    const i = state.lists.findIndex((l) => l.id === listId);
    if (i < 0 || state.lists[i].source) return false;
    const l = state.lists[i];
    const exists =
      l.groups.some((g) => g.rows.some((r) => r.ticker === row.ticker)) ||
      l.extras.some((r) => r.ticker === row.ticker);
    if (exists) return false;
    if (listItemCount(l) + 1 > MAX_LIST_ITEMS) {
      listFull();
      return false;
    }
    openGrown(i, () => setState("lists", i, produce((wl: WatchList) => {
      endOf(wl).push({ ...row, flag: null });
    })));
    dropSort(state.lists[i].id);
    syncColorFlags();
    return true;
  },
  /** Whether a list holds a symbol, stored under its full or short name
   *  (the same match as addSymbols). */
  listHas(listId: string, ticker: string): boolean {
    const l = state.lists.find((x) => x.id === listId);
    if (!l) return false;
    if (isSectionId(ticker)) return l.groups.some((g) => g.name === sectionNameOf(ticker));
    const m =(r: Row) => r.ticker === ticker || r.ticker === shortOf(ticker);
    return l.groups.some((g) => g.rows.some(m)) || l.extras.some(m);
  },
  /** Remove a symbol (full or short name) from any list (legend "Add X to
   *  watchlist" submenu: a checked list row removes the symbol). */
  removeRowFrom(listId: string, ticker: string): void {
    const i = state.lists.findIndex((l) => l.id === listId);
    if (i < 0 || state.lists[i].source) return;
    const keep = (r: Row) => r.ticker !== ticker && r.ticker !== shortOf(ticker);
    const gone = rowsOf(unwrap(state.lists[i])).filter((r) => !keep(r));
    setState("lists", i, produce((wl: WatchList) => {
      for (const g of wl.groups) g.rows = g.rows.filter(keep);
      wl.extras = wl.extras.filter(keep);
    }));
    dropSort(state.lists[i].id);
    syncColorFlags();
    keepDeleted(listId, gone);
  },
  /** Append a section header to any list (a selection holding a header is
   *  added to a list): an empty section at its end. No-op when the list has
   *  a section of that name. */
  addSectionTo(listId: string, name: string): boolean {
    const i = state.lists.findIndex((l) => l.id === listId);
    if (i < 0 || isDeletedList(listId) || state.lists[i].source || state.lists[i].groups.some((g) => g.name === name)) return false;
    if (listItemCount(state.lists[i]) + 1 > MAX_LIST_ITEMS) {
      listFull();
      return false;
    }
    setState("lists", i, produce((wl: WatchList) => {
      wl.groups.push({ name, rows: [] });
    }));
    dropSort(listId);
    return true;
  },
  /** Append the items a list misses to it, all or none ("Add … to" a list
   *  for a selection): rows (by full ticker, the same match as addRowTo) and
   *  section names (empty sections at its end). Returns false when they would
   *  take it past MAX_LIST_ITEMS items: then none is added. */
  addItemsTo(listId: string, items: readonly (Row | string)[]): boolean {
    const l = state.lists.find((x) => x.id === listId);
    if (!l || l.source) return false;
    const rows = new Set(rowsOf(l).map((r) => r.ticker));
    const sections = new Set(l.groups.map((g) => g.name));
    const missing = items.filter((it) => (typeof it === "string" ? !isDeletedList(listId) && !sections.has(it) : !rows.has(it.ticker)));
    const fresh = new Set(missing.map((it) => (typeof it === "string" ? sectionId(it) : it.ticker)));
    if (listItemCount(l) + fresh.size > MAX_LIST_ITEMS) {
      listFull();
      return false;
    }
    for (const it of missing) {
      if (typeof it === "string") watchlistStore.addSectionTo(listId, it);
      else watchlistStore.addRowTo(listId, it);
    }
    return true;
  },
  /** Remove a section header from any list: its rows stay and join the
   *  section above (the rows with no section for the first one); its
   *  subsections become sections. */
  removeSectionFrom(listId: string, name: string): void {
    const i = state.lists.findIndex((l) => l.id === listId);
    if (i < 0 || state.lists[i].source) return;
    setState("lists", i, produce((wl: WatchList) => {
      const gi = wl.groups.findIndex((g) => g.name === name);
      if (gi < 0) return;
      const levels = promoteOrphans(wl.groups, new Set([name]));
      wl.groups.forEach((x, k) => {
        if (levels.get(x.name) !== levelOf(x)) wl.groups[k] = withLevel(x, levels.get(x.name));
      });
      const [g] = wl.groups.splice(gi, 1);
      (gi > 0 ? wl.groups[gi - 1].rows : wl.extras).push(...g.rows);
      if (gi === 0 && wl.groups[0]?.level === 2) wl.groups[0] = withLevel(wl.groups[0], 1);
      if (wl.collapsed) wl.collapsed = wl.collapsed.filter((n) => n !== name);
    }));
    dropSort(listId);
  },
  /** Create a new list seeded with rows WITHOUT switching the active list
   *  ("Add X to watchlist → Create new list…"). A string among the items is
   *  a section header: the rows after it are its rows; one named in `subs`
   *  is a subsection. Returns the new name, null when it would hold more than
   *  MAX_LIST_ITEMS items (no list is made). */
  createListWith(row: Row | (Row | string)[], name = "New list", subs: ReadonlySet<string> = new Set()): string | null {
    const extras: Row[] = [];
    let groups: Group[] = [];
    for (const it of Array.isArray(row) ? row : [row]) {
      if (typeof it !== "string") (groups.length ? groups[groups.length - 1].rows : extras).push({ ...it, flag: null });
      else if (!groups.some((g) => g.name === it)) groups.push(subs.has(it) ? { name: it, rows: [], level: 2 } : { name: it, rows: [] });
    }
    groups = normalizeLevels(groups);
    if (listItemCount({ groups, extras }) > MAX_LIST_ITEMS) {
      listFull();
      return null;
    }
    const nm = uniqueName(name);
    const id = uniqueId(nm);
    setState("lists", (ls) => [
      ...ls,
      { id, name: nm, flag: null, emoji: null, groups, extras, favorite: false, sort: "default" },
    ]);
    return nm;
  },

  /** The store list of a plugin's list (#381), if it was opened once. */
  pluginList(source: PluginListSource): WatchList | undefined {
    return state.lists.find((l) => l.source?.plugin === source.plugin && l.source.list === source.list);
  },
  /** Make the store list of a plugin's list, or bring it up to date: the
   *  plugin's name, sections and symbols (a collapsed section stays
   *  collapsed). Does not switch lists. Returns its id. */
  setPluginList(source: PluginListSource, name: string, groups: Group[], extras: Row[]): string {
    const i = state.lists.findIndex((l) => l.source?.plugin === source.plugin && l.source.list === source.list);
    const finalGroups = dedupeSections(groups);
    if (i < 0) {
      const nm = uniqueName(name);
      const id = uniqueId(nm);
      setState("lists", (ls) => [...ls, { id, name: nm, flag: null, emoji: null, groups: finalGroups, extras, favorite: false, sort: "default", source: { ...source } }]);
      return id;
    }
    const cur = state.lists[i];
    const same =
      JSON.stringify([cur.groups.map((g) => [g.name, g.rows.map((r) => r.ticker)]), cur.extras.map((r) => r.ticker)]) ===
      JSON.stringify([finalGroups.map((g) => [g.name, g.rows.map((r) => r.ticker)]), extras.map((r) => r.ticker)]);
    const nm = cur.name === name || state.lists.every((l) => l.name !== name) ? name : cur.name;
    if (cur.unsent) setState("lists", i, "unsent", undefined);
    if (same && nm === cur.name) return cur.id;
    // Rows already shown keep their last quote.
    const kept = new Map(rowsOf(unwrap(cur)).map((r) => [r.ticker, r]));
    const keep = (r: Row): Row => kept.get(r.ticker) ?? r;
    setState("lists", i, produce((wl: WatchList) => {
      wl.name = nm;
      if (same) return;
      wl.groups = finalGroups.map((g) => ({ name: g.name, rows: g.rows.map(keep) }));
      wl.extras = extras.map(keep);
      if (wl.collapsed?.length) wl.collapsed = wl.collapsed.filter((n) => wl.groups.some((g) => g.name === n));
    }));
    if (!same) dropSort(cur.id);
    return cur.id;
  },
  /** A plugin's set left this list out: it stays, marked (#423). */
  markPluginListUnsent(id: string): void {
    const i = state.lists.findIndex((l) => l.id === id);
    if (i >= 0 && state.lists[i].source && !state.lists[i].unsent) setState("lists", i, "unsent", true);
  },
  /** A plugin was removed: its lists go with it. */
  deletePluginLists(plugin: string): void {
    for (const l of state.lists.filter((x) => x.source?.plugin === plugin)) watchlistStore.deleteList(l.id);
  },

  // ── List alerts (local price-move alert per list) ──
  alerts: () => state.alerts,
  alertFor: (listId: string): number | undefined => state.alerts[listId],
  /** Creation time and paused state of a list alert (a list alert saved before
   *  they were kept counts as made at time 0, active). */
  alertMetaFor: (listId: string): ListAlertMeta => state.alertMeta[listId] ?? { createdAt: 0 },
  /** An active list alert: set and not paused. */
  alertActive: (listId: string): boolean => state.alerts[listId] != null && !state.alertMeta[listId]?.paused,
  /** Set a list's threshold: a new alert, or an edit that restarts it. */
  setAlert(listId: string, threshold: number): void {
    setState("alerts", listId, threshold);
    setState("alertMeta", listId, { createdAt: state.alertMeta[listId]?.createdAt ?? Date.now(), paused: false });
  },
  setAlertPaused(listId: string, paused: boolean): void {
    if (state.alerts[listId] == null) return;
    setState("alertMeta", listId, { ...watchlistStore.alertMetaFor(listId), paused });
  },
  clearAlert(listId: string): void {
    setState("alerts", produce((a: AlertMap) => {
      delete a[listId];
    }));
    setState("alertMeta", produce((m: AlertMetaMap) => {
      delete m[listId];
    }));
  },
};
