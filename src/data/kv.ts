/*
 * kv — a synchronous, localStorage-shaped facade over durable persistence.
 *
 * Why: the app seeds module-level Solid signals/stores from storage at import
 * time (synchronously), but tauri-plugin-store is async. kv bridges the two:
 * hydrateKv() loads the whole store into an in-memory Map once at boot — before
 * App and its module graph import — then getItem/setItem/removeItem run
 * synchronously against that Map while writes flush to the file store in the
 * background (autoSave debounce). This keeps every caller's existing synchronous
 * signal/store init unchanged.
 *
 * Outside the Tauri shell (vite dev / the headless verify harness) there is no
 * store, so the facade delegates straight to window.localStorage — behaviour is
 * identical to the pre-migration code, keeping tests unaffected.
 *
 * Values are JSON strings, exactly like localStorage: callers keep doing their
 * own JSON.parse/stringify and their schema validation/migration is untouched.
 *
 * Out of scope (still on raw localStorage): the per-window-label coordination
 * keys (ot:tabs:*, ot:active-tab:*, ot:detach:*) which rely on synchronous,
 * shared-origin cross-window semantics an async file store would race on — see
 * window-bridge.ts / tabs.ts — and the reopen-closed stack (ot:closed-stack),
 * written synchronously by a closing window and followed by the others through
 * the `storage` event (see window/shell/closed-stack.ts).
 */

/** Backing file under the app's config dir (e.g. %APPDATA%\<id>\opentrader.json). */
const STORE_FILE = "opentrader.json";
/** Set once the first localStorage→store import has run, so it never repeats. */
const MIGRATED_SENTINEL = "ot:_migrated:v1";
/** Keys that intentionally stay on raw localStorage (window coordination). */
const SKIP_PREFIXES = ["ot:tabs:", "ot:active-tab:", "ot:detach:", "ot:closed-stack"];
const PREFIX = "ot:";

/** Minimal structural view of the tauri-plugin-store Store we depend on. */
type StoreLike = {
  entries(): Promise<[string, unknown][]>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<boolean>;
};

/** App-global Tauri event carrying one key change to every window. We use our
 *  own channel rather than the plugin's `Store.onChange`, which filters by the
 *  emitting Store's `resourceId` and therefore only fires in the SAME window —
 *  no use for cross-window sync. `emit`/`listen` are genuinely app-wide. */
const CHANGE_EVENT = "kv://change";
/** `quiet`: an account value kept for the next start; the windows save it without their owners re-reading it. `from`,
 *  `write`: the window that sent it, and the number of its write of the key (see writeCount). */
type ChangePayload = { key: string; value: string | null; quiet?: boolean; from: string; write?: number };
/** This window, for as long as its page lives. */
const WINDOW_ID = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

/** External-change subscribers. On any window's write, the writer broadcasts a
 *  CHANGE_EVENT; every window applies it to `mem` and notifies the owner of that
 *  key here, so the owning signal/store re-seeds itself. `raw` is the new JSON
 *  string, or null when the key was removed. */
type ChangeCb = (raw: string | null) => void;
type PrefixCb = (key: string, raw: string | null) => void;
const keySubs = new Map<string, Set<ChangeCb>>();
const prefixSubs = new Map<string, Set<PrefixCb>>();

/** Subscribe to external changes of one exact key. Returns an unsubscribe fn. */
export function onExternalChange(key: string, cb: ChangeCb): () => void {
  let s = keySubs.get(key);
  if (!s) keySubs.set(key, (s = new Set()));
  s.add(cb);
  return () => s!.delete(cb);
}

/** Subscribe to external changes of any key under `prefix` (e.g. per-symbol
 *  drawings, `ot:drawings:`). The callback gets the full key + fresh value. */
export function onExternalChangePrefix(prefix: string, cb: PrefixCb): () => void {
  let s = prefixSubs.get(prefix);
  if (!s) prefixSubs.set(prefix, (s = new Set()));
  s.add(cb);
  return () => s!.delete(cb);
}

function notifyExternal(key: string, raw: string | null): void {
  const exact = keySubs.get(key);
  if (exact) for (const cb of [...exact]) {
    try { cb(raw); } catch (e) { console.error(`[kv] subscriber error for ${key}`, e); }
  }
  for (const [prefix, set] of prefixSubs) {
    if (!key.startsWith(prefix)) continue;
    for (const cb of [...set]) {
      try { cb(key, raw); } catch (e) { console.error(`[kv] prefix subscriber error for ${key}`, e); }
    }
  }
}

/** True inside the Tauri shell (where the store plugin is wired up). Inlined to
 *  keep this module dependency-free so it can load before anything else. */
function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

// In-memory mirror of the store, kept in sync so reads stay synchronous.
const mem = new Map<string, string>();
let store: StoreLike | null = null;
// When false the facade delegates straight to localStorage (browser / verify).
let useStore = false;
// Broadcasts a key change to all windows; set at hydrate (Tauri only).
let broadcast: ((payload: ChangePayload) => void) | null = null;

/** Apply an inbound key change from another window (or our own echo). Updates
 *  `mem` and notifies the key's owner. Value-equality against `mem` drops the
 *  echo of our own writes (setItem already updated `mem` before broadcasting),
 *  so only genuine remote changes reach subscribers. When we wrote the key again
 *  since, the echo no longer equals `mem`: it is dropped too, the newer write's
 *  own event follows. The echo of our latest write is applied when it differs
 *  (another window's change came in between), so every window ends on the last
 *  event. The shared (by-path) store keeps the on-disk file consistent; this
 *  only propagates the in-memory view. */
function applyRemoteChange(payload: ChangePayload): void {
  const { key, value } = payload;
  if (key === MIGRATED_SENTINEL) return;
  if (payload.from === WINDOW_ID && payload.write !== writeCount.get(key)) return;
  if (value === null) {
    if (!mem.has(key)) return; // already absent → our own delete echo
    mem.delete(key);
  } else {
    if (mem.get(key) === value) return; // unchanged → our own set echo
    mem.set(key, value);
  }
  if (!payload.quiet) notifyExternal(key, value);
  notifyWrite(key, value);
}

// ── Account sync (data/cloud-sync) ──────────────────────────────────────────
// The sync runs in one window: it hears every change the user makes, in that window or another one (through the
// cross-window event above), and puts the account's values in place without hearing them back.
type WriteCb = (key: string, value: string | null) => void;
const writeSubs = new Set<WriteCb>();

/** Calls `cb` on every change of a key made in the app (this window or another one), not on `applyFromSync`'s.
 *  Returns the unsubscribe. */
export function onWrite(cb: WriteCb): () => void {
  writeSubs.add(cb);
  return () => writeSubs.delete(cb);
}

function notifyWrite(key: string, value: string | null): void {
  for (const cb of [...writeSubs]) {
    try { cb(key, value); } catch (e) { console.error(`[kv] write subscriber error for ${key}`, e); }
  }
}

/** Puts a value from the account (null: removes the key): saved and sent to the other windows like a change, and
 *  the key's owner re-reads it, but `onWrite` does not hear it. `atStart`: only saved, for the app's next start (a
 *  panel opened on another computer does not open here). */
export function applyFromSync(key: string, value: string | null, atStart = false): void {
  if (useStore) {
    if (value === null ? !mem.has(key) : mem.get(key) === value) return;
    if (value === null) mem.delete(key);
    else mem.set(key, value);
    if (atStart) quietPending.add(key);
    else quietPending.delete(key);
    queueWrite(key, value);
  } else {
    try {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
    } catch (e) {
      console.error(`[kv] persist failed for ${key}`, e);
      return;
    }
  }
  if (!atStart) notifyExternal(key, value);
}

/**
 * Web version: follows the changes the browser's other tabs make to the keys `follow` accepts (they share the page
 * storage), like the desktop app's windows follow each other. Returns what stops it.
 */
export function followOtherTabs(follow: (key: string) => boolean): () => void {
  if (useStore || typeof window === "undefined") return () => {};
  const onStorage = (e: StorageEvent): void => {
    if (e.storageArea !== localStorage || !e.key || !e.key.startsWith(PREFIX) || !follow(e.key)) return;
    notifyExternal(e.key, e.newValue);
    notifyWrite(e.key, e.newValue);
  };
  window.addEventListener("storage", onStorage);
  return () => window.removeEventListener("storage", onStorage);
}

/** Every saved key of the app ("ot:…"). */
export function keys(): string[] {
  if (useStore) return [...mem.keys()].filter((k) => k.startsWith(PREFIX));
  const out: string[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k?.startsWith(PREFIX)) out.push(k);
    }
  } catch {
    /* unavailable */
  }
  return out;
}

// ── Write coalescing ────────────────────────────────────────────────────────
// `mem` updates synchronously (reads stay instant), but the durable store write
// and the cross-window broadcast are coalesced behind a short trailing debounce
// so a high-frequency writer (e.g. a panel-resize drag) can't emit per frame to
// every window. FLUSH_MAX_WAIT bounds staleness during a sustained burst, and
// pending writes are flushed on window close so the last value isn't lost.
const FLUSH_DELAY = 120; // ms trailing debounce
const FLUSH_MAX_WAIT = 600; // ms hard cap measured from the first queued write
const pending = new Map<string, string | null>(); // latest value per key; null = delete
const quietPending = new Set<string>(); // pending keys put by the account sync for the next start
const writeCount = new Map<string, number>(); // this window's writes of each key, to tell its latest one's echo

/** Queue this window's new value of `key` (null: removed) for the store and the other windows. */
function queueWrite(key: string, value: string | null): void {
  pending.set(key, value);
  writeCount.set(key, (writeCount.get(key) ?? 0) + 1);
  scheduleFlush();
}
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let firstQueuedAt = 0;

function scheduleFlush(): void {
  const now = Date.now();
  if (flushTimer === null) firstQueuedAt = now;
  else clearTimeout(flushTimer);
  const wait = Math.min(FLUSH_DELAY, Math.max(0, FLUSH_MAX_WAIT - (now - firstQueuedAt)));
  flushTimer = setTimeout(flushPending, wait);
}

function flushPending(): Promise<void> {
  if (flushTimer !== null) { clearTimeout(flushTimer); flushTimer = null; }
  const writes: Promise<unknown>[] = [];
  for (const [key, value] of pending) {
    broadcast?.({ key, value, from: WINDOW_ID, write: writeCount.get(key), ...(quietPending.has(key) && { quiet: true }) });
    if (value === null) {
      if (store) writes.push(store.delete(key).catch((e) => console.error(`[kv] remove failed for ${key}`, e)));
    } else {
      if (store) writes.push(store.set(key, value).catch((e) => console.error(`[kv] persist failed for ${key}`, e)));
    }
  }
  pending.clear();
  quietPending.clear();
  return Promise.all(writes).then(() => undefined);
}

/** Write every pending change to the store now; resolves once the store has
 *  them (before an update install, see data/app-update.ts). */
export function flushKv(): Promise<void> {
  return flushPending();
}

/**
 * One-time boot hydration. In Tauri: open the store file, mirror it into `mem`,
 * and run the one-time localStorage import. Anywhere else: stay on localStorage.
 * Always resolves (a store failure falls back to localStorage rather than
 * blocking the app from rendering).
 */
export async function hydrateKv(): Promise<void> {
  if (!isTauri()) {
    useStore = false;
    return;
  }
  try {
    const { load } = await import("@tauri-apps/plugin-store");
    // autoSave debounces writes to disk so setItem stays non-blocking.
    store = (await load(STORE_FILE, { defaults: {}, autoSave: 300 })) as unknown as StoreLike;
    for (const [k, v] of await store.entries()) {
      if (typeof v === "string") mem.set(k, v);
    }
    useStore = true;
    await migrateFromLocalStorage();
    startedEmptyFlag = ![...mem.keys()].some((k) => k !== MIGRATED_SENTINEL);
    // Live cross-window sync over an app-global Tauri event (see CHANGE_EVENT).
    const { emit, listen } = await import("@tauri-apps/api/event");
    broadcast = (payload) => void emit(CHANGE_EVENT, payload);
    await listen<ChangePayload>(CHANGE_EVENT, (e) => applyRemoteChange(e.payload));
    // Don't lose a trailing-debounced write if the window closes mid-wait.
    if (typeof window !== "undefined") window.addEventListener("beforeunload", flushPending);
  } catch (e) {
    console.error("[kv] store hydration failed; falling back to localStorage", e);
    useStore = false;
    store = null;
  }
}

/** Copy existing `ot:*` localStorage state into the store exactly once, so
 *  upgrading users keep their drawings/layouts/alerts/watchlists/prefs. The
 *  window-coordination keys are skipped (they stay on localStorage); old
 *  localStorage entries are left in place as a harmless backup. */
async function migrateFromLocalStorage(): Promise<void> {
  if (!store || mem.has(MIGRATED_SENTINEL)) return;
  try {
    if (typeof localStorage !== "undefined") {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (!key || !key.startsWith(PREFIX)) continue;
        if (SKIP_PREFIXES.some((p) => key.startsWith(p))) continue;
        if (mem.has(key)) continue; // store already owns a value — store wins
        const val = localStorage.getItem(key);
        if (val == null) continue;
        mem.set(key, val);
        void store.set(key, val);
      }
    }
    mem.set(MIGRATED_SENTINEL, "1");
    void store.set(MIGRATED_SENTINEL, "1");
  } catch (e) {
    console.error("[kv] localStorage migration failed", e);
  }
}

/** Whether the store held no app state at boot (desktop): a first launch on this computer. */
let startedEmptyFlag = false;
export const startedEmpty = (): boolean => startedEmptyFlag;

/** Synchronous read — mirrors localStorage.getItem. */
export function getItem(key: string): string | null {
  if (useStore) return mem.has(key) ? (mem.get(key) as string) : null;
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** Synchronous write — mirrors localStorage.setItem; flushes durably in Tauri.
 *  Failures are logged, not silently swallowed (the old `catch {}` hid quota
 *  data-loss; the store has no quota, so a failure here is genuinely abnormal). */
export function setItem(key: string, value: string): void {
  if (useStore) {
    if (mem.get(key) === value) return; // idempotent: skip redundant write + broadcast
    mem.set(key, value); // synchronous: reads see it immediately
    quietPending.delete(key);
    queueWrite(key, value); // durable write + broadcast are coalesced (see flushPending)
    notifyWrite(key, value);
    return;
  }
  try {
    if (writeSubs.size && localStorage.getItem(key) === value) return;
    localStorage.setItem(key, value);
    notifyWrite(key, value);
  } catch (e) {
    console.error(`[kv] persist failed for ${key}`, e);
  }
}

/** Synchronous delete — mirrors localStorage.removeItem. */
export function removeItem(key: string): void {
  if (useStore) {
    if (!mem.has(key)) return; // idempotent: nothing to remove
    mem.delete(key);
    quietPending.delete(key);
    queueWrite(key, null); // coalesced delete + broadcast (see flushPending)
    notifyWrite(key, null);
    return;
  }
  try {
    if (writeSubs.size && localStorage.getItem(key) === null) return;
    localStorage.removeItem(key);
    notifyWrite(key, null);
  } catch (e) {
    console.error(`[kv] remove failed for ${key}`, e);
  }
}
