/*
 * What account sync carries: the user's settings and work, not what belongs to one computer (window sizes, panel
 * places, the shown tab, sign-in tokens, webhook addresses, imported files, plugins, sounds, trading switches).
 *
 * A key is carried as it is saved, except where part of it belongs to the computer: `out` takes that part off before
 * it is sent, `in` puts this computer's part back into the account's value. Both work on the parsed value.
 */
import { MAX_LIST_ITEMS } from "../watchlist-limit";

type Json = unknown;
type Rule = {
  /** The part of the saved value that is carried. */
  out?: (local: Json) => Json;
  /** The account's value with this computer's part of `local` (null: the key is not saved here). */
  in?: (cloud: Json, local: Json | null) => Json;
  /** The value when both sides changed it apart, from their carried parts (without it: `combine`). */
  both?: (local: Json, cloud: Json) => Json;
};

/** Registry of the computers that sync the account: id → name and when it last synced (epoch ms). */
export const DEVICES_KEY = "ot:sync:devices";

const isObject = (v: Json): v is Record<string, Json> => !!v && typeof v === "object" && !Array.isArray(v);

/** Settings > Downloads' folder is a path of this computer. */
const appSettings: Rule = {
  out: (v) => {
    if (!isObject(v)) return v;
    const { downloadFolder: _folder, ...rest } = v;
    return rest;
  },
  in: (cloud, local) => (isObject(cloud) ? { ...cloud, downloadFolder: isObject(local) && typeof local.downloadFolder === "string" ? local.downloadFolder : "" } : cloud),
};

/** Watchlists: the user's lists. A data plugin's lists come from that plugin on each computer; the shown list is the
 *  window's; a list's alert runs where it was made. */
type ListsShape = { lists: { id: string; source?: unknown }[]; activeId?: string; alerts?: Json; alertMeta?: Json };
type RowShape = { ticker: string };
type GroupShape = { name: string; rows: RowShape[] };
type ListShape = { id: string; groups: GroupShape[]; extras: RowShape[] };
const isRow = (v: Json): v is RowShape => isObject(v) && typeof v.ticker === "string";
const isGroup = (v: Json): v is GroupShape => isObject(v) && typeof v.name === "string" && Array.isArray(v.rows) && v.rows.every(isRow);
const isList = (v: Json): v is ListShape =>
  isObject(v) && typeof v.id === "string" && Array.isArray(v.groups) && v.groups.every(isGroup) && Array.isArray(v.extras) && v.extras.every(isRow);

/** The same list on both sides (every computer starts with the same first list): the account's, then the symbols and
 *  sections only this computer has, up to the size limit of a list. A symbol counts as there under its full or its
 *  short name. */
function combineList(mine: ListShape, theirs: ListShape): ListShape {
  const groups = theirs.groups.map((g) => ({ ...g, rows: [...g.rows] }));
  const extras = [...theirs.extras];
  const short = (t: string) => t.slice(t.indexOf(":") + 1);
  const full = new Set<string>();
  const bare = new Set<string>();
  const note = (t: string) => {
    full.add(t);
    bare.add(short(t));
  };
  for (const r of [...extras, ...groups.flatMap((g) => g.rows)]) note(r.ticker);
  let room = MAX_LIST_ITEMS - extras.length - groups.reduce((n, g) => n + 1 + g.rows.length, 0);
  const added = (rows: RowShape[]) =>
    rows.filter((r) => {
      const t = r.ticker;
      if (room <= 0 || full.has(t) || (t.includes(":") ? full.has(short(t)) : bare.has(t))) return false;
      note(t);
      room--;
      return true;
    });
  extras.push(...added(mine.extras));
  for (const g of mine.groups) {
    const same = groups.find((x) => x.name === g.name);
    if (same) {
      same.rows.push(...added(g.rows));
      continue;
    }
    if (room <= 0) break;
    room--;
    const rows = added(g.rows);
    // A section whose symbols the account's list all has elsewhere was renamed or emptied there.
    if (rows.length || !g.rows.length) groups.push({ ...g, rows });
    else room++;
  }
  return { ...theirs, groups, extras };
}

const watchlists: Rule = {
  out: (v) => {
    if (!isObject(v) || !Array.isArray(v.lists)) return v;
    const { activeId: _shown, alerts: _alerts, alertMeta: _meta, ...rest } = v as ListsShape;
    return { ...rest, lists: (v as ListsShape).lists.filter((l) => !l?.source) };
  },
  in: (cloud, local) => {
    if (!isObject(cloud) || !Array.isArray(cloud.lists)) return cloud;
    const mine = isObject(local) && Array.isArray(local.lists) ? (local as ListsShape) : null;
    const lists = [...(cloud as ListsShape).lists, ...(mine?.lists.filter((l) => l?.source) ?? [])];
    const shown = mine?.activeId && lists.some((l) => l.id === mine.activeId) ? mine.activeId : lists[0]?.id;
    return { ...cloud, lists, activeId: shown ?? "", alerts: mine?.alerts ?? {}, alertMeta: mine?.alertMeta ?? {} };
  },
  both: (local, cloud) => {
    const out = combine(local, cloud);
    if (!isObject(out) || !Array.isArray(out.lists) || !isObject(local) || !Array.isArray(local.lists)) return out;
    const mine = new Map(local.lists.filter(isList).map((l) => [l.id, l]));
    // `combine` kept the account's list where both have it: this computer's symbols join it.
    const lists = out.lists.map((l: Json) => {
      const here = isList(l) ? mine.get(l.id) : undefined;
      return here && here !== l && isList(l) ? combineList(here, l) : l;
    });
    return { ...out, lists };
  },
};

const EXACT: Record<string, Rule> = {
  // Settings.
  "ot:app-settings": appSettings,
  "ot:theme": {},
  "ot:language": {},
  "ot:timezone": {},
  "ot:custom-colors": {},
  "ot:export-time-format": {},
  "ot:adjust-dividends": {},
  "ot:tab-title-parts": {},
  "ot:layout-autosave": {},
  "ot:create-layout-new-tab": {},
  "ot:sync-crosshair": {},
  "ot:emoji:recently-used": {},
  // Drawing tool modes.
  "ot:magnet-on": {},
  "ot:magnet-mode": {},
  "ot:stay-in-drawing-mode": {},
  "ot:magnet-snap-indicators": {},
  "ot:lock-mode": {},
  "ot:hide-mode": {},
  "ot:drawing-sync": {},
  "ot:delete-locked-drawings": {},
  "ot:delete-locked-no-confirm": {},
  // Recent symbols (a plugin's symbol stays hidden on a computer without it).
  "ot:recent-symbols": {},
  "ot:recent-symbols:sources": {},
  "ot:recent-symbols:search": {},
  "ot:recent-symbols:search:sources": {},
  // Bar Replay and journal preferences.
  "ot:replay-mode": {},
  "ot:replay-delay": {},
  "ot:replay-timing-mode": {},
  "ot:replay-save-session": {},
  "ot:replay-trading:defaults": {},
  "ot:journal:prefs": {},
  // Chart and study defaults, templates and favourites.
  "ot:chart-settings-defaults": {},
  "ot:chart-settings-templates": {},
  "ot:indicator-defaults": {},
  "ot:indicator-templates": {},
  "ot:favorite-indicators": {},
  "ot:favorite-chart-types": {},
  "ot:favorite-intervals": {},
  "ot:custom-intervals": {},
  "ot:compare-style-default": {},
  "ot:drawing-templates-by-tool": {},
  "ot:drawing-kind-defaults": {},
  "ot:favorite-tools": {},
  "ot:oakscript:editorSettings": {},
  "ot:oakscript:recents": {},
  // Watchlists, flags and notes.
  "ot:watchlist:lists:v1": watchlists,
  "ot:watchlist:settings": {},
  "ot:watchlist:detail-prefs:v1": {},
  "ot:watchlist:recents": {},
  "ot:symbol-flags": {},
  "ot:symbol-flag-last-color": {},
  "ot:notes:v1": {},
  // Screens.
  "ot:screener:screens:v1": {},
  "ot:screener:settings:v1": {},
  "ot:screener:script:saved:v1": {},
  // Layouts, scripts, alerts, journal, private ideas.
  "ot:layouts": {},
  "ot:oakscript:scripts": {},
  "ot:alerts:v1": {},
  "ot:journal:lists": {},
  "ot:community:private-ideas": {},
  [DEVICES_KEY]: {},
};

/** Keys carried by their prefix: a symbol's drawings, a script's source. */
const PREFIXES = ["ot:drawings:", "ot:oakscript:script:"];

/** The key is carried by account sync. */
export function isSynced(key: string): boolean {
  return key in EXACT || PREFIXES.some((p) => key.startsWith(p));
}

const ruleOf = (key: string): Rule => EXACT[key] ?? {};

function parse(raw: string): Json | undefined {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

/** The account's form of a saved value (null: not saved). */
export function toCloud(key: string, local: string | null): string | null {
  const rule = ruleOf(key);
  if (local === null || !rule.out) return local;
  const v = parse(local);
  return v === undefined ? local : JSON.stringify(rule.out(v));
}

/** What to save here for the account's value (null: removed), keeping this computer's part of `local`. */
export function fromCloud(key: string, cloud: string | null, local: string | null): string | null {
  const rule = ruleOf(key);
  if (cloud === null || !rule.in) return cloud;
  const v = parse(cloud);
  if (v === undefined) return cloud;
  const mine = local === null ? null : parse(local) ?? null;
  return JSON.stringify(rule.in(v, mine));
}

// ── Combining two values ─────────────────────────────────────────────────────

const hasIds = (a: Json[]): a is { id: string }[] => a.length > 0 && a.every((x) => isObject(x) && typeof x.id === "string");

/**
 * Both values of a key changed apart (the first sync of a computer that has its own, or a change made here while
 * another computer's arrived): the account's value, with what only this computer has added. Lists of items with an
 * id keep the account's items as they are and add this computer's others; lists of plain values add the missing ones; records
 * add their missing fields and combine the fields both have. Anything else is the account's.
 */
export function combine(local: Json, cloud: Json, depth = 0): Json {
  if (depth > 4) return cloud;
  if (Array.isArray(local) && Array.isArray(cloud)) {
    if (hasIds(cloud) && (hasIds(local) || !local.length)) {
      const known = new Set(cloud.map((x) => x.id));
      return [...cloud, ...(local as { id: string }[]).filter((x) => !known.has(x.id))];
    }
    if (!cloud.length && hasIds(local)) return local;
    if ([...local, ...cloud].every((x) => x === null || typeof x !== "object")) {
      const seen = new Set(cloud);
      return [...cloud, ...local.filter((x) => !seen.has(x))];
    }
    return cloud;
  }
  if (isObject(local) && isObject(cloud)) {
    const out: Record<string, Json> = { ...local, ...cloud };
    for (const k of Object.keys(cloud)) if (k in local) out[k] = combine(local[k], cloud[k], depth + 1);
    return out;
  }
  return cloud;
}

const combined = (key: string, local: Json, cloud: Json): Json => ruleOf(key).both?.(local, cloud) ?? combine(local, cloud);

/** A key's two saved values (in the account's form) combined; a value that does not read is the account's. */
export function combineRaw(key: string, local: string, cloud: string): string {
  const a = parse(local);
  const b = parse(cloud);
  if (a === undefined || b === undefined) return cloud;
  return JSON.stringify(combined(key, a, b));
}

function same(a: Json, b: Json): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => same(x, b[i]));
  if (!isObject(a) || !isObject(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => k in b && same(a[k], b[k]));
}

/** This computer's value of a key holds something the account's lacks: combining them would change the account's. */
export function addsToCloud(key: string, local: string, cloud: string): boolean {
  const a = parse(local);
  const b = parse(cloud);
  if (a === undefined || b === undefined) return false;
  return !same(combined(key, a, b), b);
}
