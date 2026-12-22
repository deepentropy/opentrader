/*
 * oakscript-store — kv-backed persistence for user OakScript indicators.
 *
 * Layout mirrors the other kv stores: an index of {id, name} under one key,
 * each script body under its own `ot:oakscript:script:<id>` key so saving one
 * script never rewrites the others. Scripts follow the
 * lightweight-charts-indicators file convention (metadata / inputConfig /
 * plotConfig / defaultInputs / calculate) so a saved script can be fed to the
 * existing indicator pipeline unchanged (phase 6).
 *
 * A data plugin's script (`plugin:<plugin>:<id>`, plugin-scripts.ts) loads here too, so every reader runs it as it
 * runs a stored one; it is read-only (saving, renaming and deleting skip it) and not listed with the user's scripts.
 */
import * as kv from "./kv";
import { isPluginScriptId, pluginScript, pluginScriptMeta, setPluginScriptMeta } from "./plugin-scripts";

export type OakScript = {
  id: string;
  name: string;
  source: string;
  createdAt: number;
  updatedAt: number;
  /** Declarative surface captured at the last successful compile
   *  (OakCompiledMeta shape) — lets a chart build the indicator entry
   *  synchronously at startup, before the worker has compiled anything. */
  meta?: import("../window/oakscript/engine-types").OakCompiledMeta;
  /** The Community post the script's code is in (data/community/post-scripts.ts). */
  post?: ScriptPost;
};

/** A script tied to a code block of a Community post: shared from it by its author (`own`), or opened from it by a
 *  reader, told when the post's code changes. */
export type ScriptPost = {
  id: string;
  /** The script's author shared it there: the post can be updated with the script's code. */
  own: boolean;
  /** The code block of the post's text (codeBlocks order). */
  block: number;
  /** The block's code as last taken from the post or put in it. */
  code: string;
  /** The post's version then (its edit time, else its time; epoch seconds). */
  version: number;
  /** A newer version the reader chose not to take (epoch seconds). */
  skipped?: number;
};

export type OakScriptMeta = { id: string; name: string };

const INDEX_KEY = "ot:oakscript:scripts";
const CURRENT_KEY = "ot:oakscript:currentScript";
const SCRIPT_PREFIX = "ot:oakscript:script:";

/** New-script template — the PineScript-style script API, used as implicit
 *  globals (no import; the worker injects them). An explicit
 *  `import … from "oakscriptjs/script"` still works, and the
 *  lightweight-charts-indicators convention (export calculate() + configs)
 *  also works: any indicator source from that repo is valid starting
 *  content. */
export const DEFAULT_SCRIPT_NAME = "Untitled script";
const DEFAULT_TEMPLATE = `// OakScript indicator.
// The API (indicator, plot, ta, close, …) is available globally, no import.

indicator("My SMA", { shorttitle: "SMA", overlay: true });

const length = input.int(20, "Length", { minval: 1 });
const src = input.source("close", "Source");
const sma = ta.sma(src, length);

plot(sma, "SMA", { color: "#2962FF" });

// Marker where price crosses above the average.
plotshape(ta.crossover(close, sma), "Cross Up", {
  style: "triangleup",
  location: "belowbar",
  color: "#26A69A",
  size: "small",
});

// Tint the chart background by trend.
bgcolor(color.when(close.gt(sma), "rgba(38,166,154,0.08)", "rgba(239,83,80,0.08)"));
`;

function readIndex(): OakScriptMeta[] {
  try {
    const parsed = JSON.parse(kv.getItem(INDEX_KEY) ?? "[]");
    if (Array.isArray(parsed)) {
      return parsed.filter(
        (m): m is OakScriptMeta => !!m && typeof m.id === "string" && typeof m.name === "string",
      );
    }
  } catch {
    /* corrupt index — rebuild empty */
  }
  return [];
}

function writeIndex(index: OakScriptMeta[]): void {
  kv.setItem(INDEX_KEY, JSON.stringify(index));
}

export function listScripts(): OakScriptMeta[] {
  return readIndex();
}

/** A stored script as the Open script dialog lists it. */
export type OakScriptEntry = OakScriptMeta & { updatedAt: number; strategy: boolean };

/** Every stored script with its last change and kind (a script whose body does not read is left out). */
export function listScriptEntries(): OakScriptEntry[] {
  return readIndex().flatMap((m) => {
    const s = loadScript(m.id);
    return s ? [{ id: m.id, name: m.name, updatedAt: s.updatedAt, strategy: !!s.meta?.strategy }] : [];
  });
}

export function loadScript(id: string): OakScript | null {
  if (isPluginScriptId(id)) {
    const p = pluginScript(id);
    return p ? { id, name: p.name, source: p.source, createdAt: 0, updatedAt: 0, meta: pluginScriptMeta(id) } : null;
  }
  const raw = kv.getItem(SCRIPT_PREFIX + id);
  if (!raw) return null;
  try {
    const s = JSON.parse(raw) as OakScript;
    return typeof s?.id === "string" && typeof s?.source === "string" ? s : null;
  } catch {
    return null;
  }
}

/** A stored script of this id exists (its source may not read). */
export function scriptExists(id: string): boolean {
  return kv.getItem(SCRIPT_PREFIX + id) !== null;
}

export function saveScript(script: OakScript): void {
  if (isPluginScriptId(script.id)) return;
  kv.setItem(SCRIPT_PREFIX + script.id, JSON.stringify(script));
  const index = readIndex();
  const entry = index.find((m) => m.id === script.id);
  if (!entry) index.push({ id: script.id, name: script.name });
  else if (entry.name !== script.name) entry.name = script.name;
  else return; // body saved, index unchanged
  writeIndex(index);
}

/** A new stored script: `name` (default "Untitled script", numbered when taken), `source` (default the template). */
export function createScript(name?: string, source: string = DEFAULT_TEMPLATE): OakScript {
  if (!name) {
    // "Untitled script", "Untitled script 2", ... (new scripts are numbered).
    const taken = new Set(readIndex().map((m) => m.name));
    name = DEFAULT_SCRIPT_NAME;
    for (let n = 2; taken.has(name); n++) name = `${DEFAULT_SCRIPT_NAME} ${n}`;
  }
  const now = Date.now();
  const script: OakScript = {
    id: crypto.randomUUID(),
    name,
    source,
    createdAt: now,
    updatedAt: now,
  };
  saveScript(script);
  return script;
}

export function currentScriptId(): string | null {
  return kv.getItem(CURRENT_KEY);
}

export function setCurrentScriptId(id: string): void {
  kv.setItem(CURRENT_KEY, id);
  markRecent(id);
}

// Recently used scripts (the editor's script menu): a script goes to the top
// when it is opened, four at most, newest first (the reference editor's
// recently used scripts); a deleted script leaves it.
const RECENTS_KEY = "ot:oakscript:recents";
const RECENTS_MAX = 4;
function readRecents(): string[] {
  try {
    const v = JSON.parse(kv.getItem(RECENTS_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}
function markRecent(id: string): void {
  kv.setItem(RECENTS_KEY, JSON.stringify([id, ...readRecents().filter((x) => x !== id)].slice(0, RECENTS_MAX)));
}

/** Recently opened scripts, newest first (existing scripts only). `other` names the ids that are not stored scripts
 *  (a built-in shown in the editor), undefined = left out. */
export function recentScripts(other?: (id: string) => string | undefined): OakScriptMeta[] {
  const index = readIndex();
  return readRecents()
    .map((id) => index.find((m) => m.id === id) ?? (other?.(id) !== undefined ? { id, name: other(id)! } : undefined))
    .filter((m): m is OakScriptMeta => !!m);
}

/** The script the editor opens on: the persisted current one, else the first
 *  in the index, else a fresh template script. */
export function ensureCurrentScript(): OakScript {
  const id = currentScriptId();
  if (id && !isPluginScriptId(id)) {
    const s = loadScript(id);
    if (s) return s;
  }
  const first = readIndex()[0];
  if (first) {
    const s = loadScript(first.id);
    if (s) {
      setCurrentScriptId(s.id);
      return s;
    }
  }
  const created = createScript();
  setCurrentScriptId(created.id);
  return created;
}

/** Persist the declarative surface of the last successful compile. */
export function saveCompiledMeta(
  id: string,
  meta: NonNullable<OakScript["meta"]>,
): void {
  if (isPluginScriptId(id)) {
    setPluginScriptMeta(id, meta);
    return;
  }
  const script = loadScript(id);
  if (!script) return;
  script.meta = meta;
  saveScript(script);
}

/** Editor autosave path — update one script's body in place. Keyed by id (not
 *  "current") so a debounced save that lands after a script switch can never
 *  write into the wrong script. */
export function saveSource(id: string, source: string): void {
  const script = loadScript(id);
  if (!script || script.source === source) return;
  script.source = source;
  script.updatedAt = Date.now();
  saveScript(script);
}

/** Ties script `id` to a post (or unties it: null). */
export function setScriptPost(id: string, post: ScriptPost | null): void {
  const script = loadScript(id);
  if (!script || isPluginScriptId(id)) return;
  if (post) script.post = post;
  else delete script.post;
  saveScript(script);
}

/** The stored scripts tied to post `postId`. */
export function scriptsOfPost(postId: string): OakScript[] {
  return readIndex()
    .map((m) => loadScript(m.id))
    .filter((s): s is OakScript => !!s && s.post?.id === postId);
}

export function renameScript(id: string, name: string): void {
  const script = loadScript(id);
  const trimmed = name.trim();
  if (!script || !trimmed || script.name === trimmed) return;
  script.name = trimmed;
  script.updatedAt = Date.now();
  saveScript(script);
}

/** A stored copy of script `id`, named `name` (default "<name> copy", the reference app's "Make copy of script"
 *  default). */
export function duplicateScript(id: string, name?: string): OakScript | null {
  const script = loadScript(id);
  if (!script) return null;
  const now = Date.now();
  const copy: OakScript = {
    ...script,
    id: crypto.randomUUID(),
    name: name?.trim() || `${script.name} copy`,
    createdAt: now,
    updatedAt: now,
  };
  // The copy is the user's own: not tied to the post the script came from.
  delete copy.post;
  saveScript(copy);
  return copy;
}

export function deleteScript(id: string): void {
  if (isPluginScriptId(id)) return;
  kv.removeItem(SCRIPT_PREFIX + id);
  writeIndex(readIndex().filter((m) => m.id !== id));
  if (currentScriptId() === id) kv.removeItem(CURRENT_KEY);
  kv.setItem(RECENTS_KEY, JSON.stringify(readRecents().filter((x) => x !== id)));
  notifyDeleted(id);
}

const deletedListeners = new Set<(id: string) => void>();
function notifyDeleted(id: string): void {
  for (const l of [...deletedListeners]) l(id);
}
let followsWindows = false;
const EXTERNAL_SETTLE = 100; // ms

/** A stored script was deleted, in this window or another one. Returns what stops listening. */
export function onScriptDeleted(listener: (id: string) => void): () => void {
  deletedListeners.add(listener);
  if (!followsWindows) {
    followsWindows = true;
    kv.onExternalChangePrefix(SCRIPT_PREFIX, (key, raw) => {
      if (raw !== null) return;
      // The other keys of the deletion (the index, the script opened instead) come as separate events right after.
      setTimeout(() => notifyDeleted(key.slice(SCRIPT_PREFIX.length)), EXTERNAL_SETTLE);
    });
  }
  return () => deletedListeners.delete(listener);
}

/** A stored script was saved in another window or on another computer. Returns what stops listening. */
export function onScriptSavedElsewhere(listener: (id: string) => void): () => void {
  return kv.onExternalChangePrefix(SCRIPT_PREFIX, (key, raw) => {
    if (raw !== null) listener(key.slice(SCRIPT_PREFIX.length));
  });
}
