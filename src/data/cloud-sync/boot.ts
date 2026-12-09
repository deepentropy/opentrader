/*
 * Account sync at start, before the app's modules read their saved values: the account's changes since the last
 * run are read (for a short while at most) and put in place, so the app opens with them. The engine made here is
 * the one the sync then keeps using (./index.ts). Only the window that syncs (the main window, a browser tab of the
 * web version, not an embedded chart) does it.
 */
import * as kv from "../kv";
import { api, setApiToken } from "../community/api";
import { SyncEngine, type SyncState, type SyncStore, type SyncTransport } from "./engine";
import { isSynced } from "./keys";

const STATE_KEY = "ot:sync:state";
const ENABLED_KEY = "ot:sync:enabled";
/** Every window reloads after a first sync put the account's values in place. */
const RELOAD_EVENT = "cloud-sync://reload";
const WEB = import.meta.env.MODE === "web" || import.meta.env.MODE === "community";
const isTauri = (): boolean => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export const syncStore: SyncStore = { keys: kv.keys, get: kv.getItem, put: kv.applyFromSync };
export const syncTransport: SyncTransport = { read: (since) => api.syncRead(since), write: (body) => api.syncWrite(body) };

/** Sync is on for this computer (the default once signed in). */
export const syncEnabled = (): boolean => kv.getItem(ENABLED_KEY) !== "0";
export function setSyncEnabledFlag(on: boolean): void {
  kv.setItem(ENABLED_KEY, on ? "1" : "0");
}

export function readSyncState(): SyncState | null {
  try {
    const s = JSON.parse(kv.getItem(STATE_KEY) ?? "null");
    return s && typeof s.user === "string" && typeof s.rev === "number" && typeof s.epoch === "number" && s.base && typeof s.base === "object" ? s : null;
  } catch {
    return null;
  }
}

export function saveSyncState(s: SyncState | null): void {
  if (s) kv.setItem(STATE_KEY, JSON.stringify(s));
  else kv.removeItem(STATE_KEY);
}

let shared: SyncEngine | null = null;
/** The engine of the account in `state` (the one made at start when it is that account's). */
export function engineFor(state: SyncState): SyncEngine {
  if (!shared || shared.state.user !== state.user) shared = new SyncEngine(syncStore, syncTransport, state, saveSyncState);
  return shared;
}
export function setSharedEngine(engine: SyncEngine | null): void {
  shared = engine;
}

/** This window syncs: the desktop app's main window, or the web version's page (not an embed, not a tool window). */
export async function isSyncWindow(): Promise<boolean> {
  if (new URLSearchParams(location.search).get("view")) return false;
  const { embedConfig } = await import("../../embed/config");
  if (embedConfig()) return false;
  if (!isTauri()) return true;
  const { getCurrentWebviewWindow } = await import("@tauri-apps/api/webviewWindow");
  return getCurrentWebviewWindow().label === "main";
}

async function sessionToken(): Promise<string | null> {
  if (WEB) return kv.getItem("ot:community:token");
  const { commands } = await import("../../bindings");
  return commands.communityTokenGet().catch(() => null);
}

/** Reads the account's changes before the app starts, for `waitMs` at most (the rest arrives while it runs). */
export async function prepullCloudSync(waitMs = 1500): Promise<void> {
  try {
    const state = readSyncState();
    if (!state || !syncEnabled() || !(await isSyncWindow())) return;
    const token = await sessionToken();
    if (!token) return;
    setApiToken(token);
    const pulled = engineFor(state).pull().catch(() => 0);
    await Promise.race([pulled, new Promise((r) => setTimeout(r, waitMs))]);
  } catch (e) {
    console.warn("[sync] start", e);
  }
}

/** Reloads every window of the app (after a first sync), the changes saved first. */
export async function reloadAllWindows(): Promise<void> {
  await kv.flushKv();
  if (isTauri()) {
    const { emit } = await import("@tauri-apps/api/event");
    await emit(RELOAD_EVENT);
  }
  location.reload();
}

/** Each window of the desktop app follows `reloadAllWindows`; each tab of the web version follows the synced keys
 *  the other tabs change. */
export function followSyncReload(): void {
  if (!isTauri()) return void kv.followOtherTabs((key) => isSynced(key) || key === "ot:community:token");
  void import("@tauri-apps/api/event").then(({ listen }) => listen(RELOAD_EVENT, () => location.reload()));
}
