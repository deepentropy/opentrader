/*
 * Account sync: while signed in, the settings, watchlists, layouts, drawings, scripts, alerts, journal and private
 * ideas (keys.ts) are kept on the account, so every computer and browser signed in to it has the same ones.
 *
 * One window syncs (boot.ts `isSyncWindow`): it sends what changes in any window a few seconds later, and reads the
 * account's changes when the account's revision moves (it comes with the unread count asked every minute). The
 * values it puts in place reach the other windows like any change. In the web version one tab of the browser syncs,
 * the others follow its saved values (kv `followOtherTabs`). Nothing leaves a computer before the user said so: its
 * first sync asks (`firstSyncAsk`), and what it already has is combined with the account's, replaced by it or sent
 * in its place (engine.ts `firstSync`); every window then reloads with the result.
 *
 * Alerts run on one computer each (device.ts, alert-store `device`): the computer they were made on, until the user
 * moves one.
 */
import { createEffect, createRoot, createSignal, on } from "solid-js";
import * as kv from "../kv";
import { api, COMMUNITY_ENABLED, CommunityError } from "../community/api";
import { initSession, me, ready } from "../community/session";
import { onSyncRevision, startNotifications } from "../community/notifications";
import { compareWithCloud, firstSync, readCloud, SyncWiped, type CloudCopy, type FirstSyncMode, type SyncEngine } from "./engine";
import { isSynced } from "./keys";
import { registerDevice, setAccountReader, thisDevice } from "./device";
import { alertStore } from "../alert-store";
import {
  engineFor, holdSyncTab, isSyncWindow, readSyncState, reloadAllWindows, saveSyncState, sessionMark, setSharedEngine, setSyncEnabledFlag, syncEnabled,
  syncStore, syncTransport, waitSyncTab,
} from "./boot";

export type SyncStatus =
  | { kind: "off" }
  | { kind: "signed-out" }
  | { kind: "starting" }
  | { kind: "choosing" }
  | { kind: "syncing"; at: number | null }
  | { kind: "ok"; at: number }
  | { kind: "error"; message: string; at: number | null };

const [status, setStatus] = createSignal<SyncStatus>({ kind: "signed-out" });
const [enabled, setEnabledSignal] = createSignal(syncEnabled());
/** The question of a first sync: how many keys the account holds, how many of this computer's differ, and whether
 *  the app was just installed here. */
export type FirstSyncAsk = { cloudKeys: number; differing: number; fresh: boolean };
const [firstAsk, setFirstAsk] = createSignal<FirstSyncAsk | null>(null);
/** This window runs the sync (null: not known yet); the others show its result. */
const [syncWindow, setSyncWindow] = createSignal<boolean | null>(null);
export { syncWindow };
/** Keys too large to sync (a symbol's drawings, a script…), by key. */
const [tooLarge, setTooLarge] = createSignal<string[]>([]);
export { status as syncStatus, enabled as syncOn, firstAsk as firstSyncAsk, tooLarge as syncTooLarge };

// ── Running ─────────────────────────────────────────────────────────────────

let engine: SyncEngine | null = null;
let pending: { cloud: CloudCopy; user: string } | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
let firstChangeAt = 0;
let running = false;
let again = false;
/** Changes are sent this long after the last one, and no later than MAX_WAIT after the first. */
const SEND_DELAY = 3_000;
const MAX_WAIT = 15_000;

function lastAt(): number | null {
  const s = status();
  return s.kind === "ok" ? s.at : s.kind === "syncing" || s.kind === "error" ? s.at : null;
}

function errorMessage(e: unknown): string {
  if (e instanceof CommunityError) return e.message;
  return "The account could not be reached. Sync tries again in a minute.";
}

async function runCycle(): Promise<void> {
  if (!engine) return;
  if (running) {
    again = true;
    return;
  }
  running = true;
  timer = null;
  firstChangeAt = 0;
  const at = lastAt();
  setStatus({ kind: "syncing", at });
  try {
    await engine.sync();
    setTooLarge([...engine.tooLarge]);
    setStatus({ kind: "ok", at: Date.now() });
  } catch (e) {
    if (e instanceof SyncWiped) stopWiped();
    else setStatus({ kind: "error", message: errorMessage(e), at });
  } finally {
    running = false;
    if (again && engine) {
      again = false;
      schedule(0);
    }
  }
}

function schedule(delay: number): void {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => void runCycle(), delay);
}

function changed(key: string): void {
  if (!engine || !isSynced(key)) return;
  engine.markDirty(key);
  const t = Date.now();
  if (!firstChangeAt) firstChangeAt = t;
  schedule(Math.max(0, Math.min(SEND_DELAY, firstChangeAt + MAX_WAIT - t)));
}

function stop(next: SyncStatus): void {
  engine = null;
  setAccountReader(null);
  // Starting: the engine made at start (boot.ts), when it is this account's, goes on.
  if (next.kind !== "starting") setSharedEngine(null);
  if (timer) clearTimeout(timer);
  timer = null;
  pending = null;
  setFirstAsk(null);
  setStatus(next);
}

/** The account's copy was deleted from another computer: sync stops here. */
function stopWiped(): void {
  saveSyncState(null);
  setSyncEnabledFlag(false);
  setEnabledSignal(false);
  stop({ kind: "off" });
  wipedNotice();
}
let wipedNotice: () => void = () => {};
/** The UI's message when another computer deleted the account's copy. */
export function onSyncWiped(fn: () => void): void {
  wipedNotice = fn;
}

async function begin(next: SyncEngine): Promise<void> {
  engine = next;
  setSharedEngine(next);
  // The sign-in this state goes with: the read at the next start is made with it only (boot.ts prepullCloudSync).
  const session = (await sessionMark()) ?? undefined;
  if (engine !== next) return;
  if (next.state.session !== session) {
    next.state.session = session;
    saveSyncState(next.state);
  }
  // An alert about to fire here first reads whether another computer took it over.
  setAccountReader(() => next.pull());
  // The alerts made before sync run on this computer, not on every computer of the account.
  alertStore.claimUnowned(thisDevice().id);
  await runCycle();
  // After the account's registry was read: this computer's line is added to it, not set against it.
  if (engine === next) registerDevice();
}

/** Signed in, sync on: the engine of the account, or its first sync. */
async function reconcile(): Promise<void> {
  if (!enabled()) return stop({ kind: "off" });
  if (!ready()) return;
  const user = me();
  if (!user) return stop({ kind: "signed-out" });
  // An older server does not say which account it is: nothing syncs.
  const id = user.user.id;
  if (!id) return stop({ kind: "off" });
  if (engine?.state.user === id || pending?.user === id) return;
  stop({ kind: "starting" });
  const state = readSyncState();
  if (state?.user === id) return void begin(engineFor(state));
  // Another account's state: forgotten, so nothing of this account is read before the user answers.
  if (state) saveSyncState(null);
  try {
    const cloud = await readCloud(syncTransport);
    if (me()?.user.id !== id || !enabled()) return;
    pending = { cloud, user: id };
    setFirstAsk({ ...compareWithCloud(syncStore, cloud), fresh: kv.startedEmpty() });
    setStatus({ kind: "choosing" });
  } catch (e) {
    setStatus({ kind: "error", message: errorMessage(e), at: null });
  }
}

/** What a first sync does when there is nothing to choose: the account is empty (this computer's is sent), or this
 *  computer has nothing else or was just installed (the account's is put in place). Null: the user chooses. */
export function plainFirstSync(ask: FirstSyncAsk): FirstSyncMode | null {
  if (!ask.cloudKeys) return "local";
  return !ask.differing || ask.fresh ? "combine" : null;
}

/** The user's answer to the first sync's question; "off": this computer does not sync. */
export async function finishFirstSync(mode: FirstSyncMode | "off"): Promise<void> {
  setFirstAsk(null);
  const p = pending;
  if (!p) return;
  if (mode === "off") {
    pending = null;
    return setSyncEnabled(false);
  }
  setStatus({ kind: "syncing", at: null });
  const { engine: next, applied } = firstSync(syncStore, syncTransport, p.user, p.cloud, mode, saveSyncState);
  pending = null;
  await begin(next);
  // What the account put in place is read by every window from the start.
  if (applied) await reloadAllWindows();
}

/** Sync on or off for this computer. Off forgets where it was: turned on again, it asks again what to do. */
export function setSyncEnabled(on: boolean): void {
  setSyncEnabledFlag(on);
  setEnabledSignal(on);
  if (!on) saveSyncState(null);
}

/** Reads and sends now. */
export function syncNow(): void {
  if (engine) void runCycle();
  else void reconcile();
}

/** Deletes the account's copy; sync turns off here (the other computers turn off when they see it). */
export async function deleteAccountCopy(): Promise<void> {
  await api.syncWipe();
  setSyncEnabled(false);
}

/** Web version: one tab of the browser syncs; the next one takes over when it closes. */
async function whenSyncTab(start: () => void): Promise<void> {
  if (await holdSyncTab()) return start();
  setSyncWindow(false);
  waitSyncTab(start);
}

/** Starts the sync in the window that syncs (once); the other windows only learn that they don't. */
export async function startCloudSync(): Promise<void> {
  if (started) return;
  started = true;
  // No account server in this build: nothing syncs.
  if (!COMMUNITY_ENABLED) return;
  if (!(await isSyncWindow())) return void setSyncWindow(false);
  void whenSyncTab(() => {
    setSyncWindow(true);
    run();
  });
}

let started = false;
function run(): void {
  void initSession().then(startNotifications);
  kv.onWrite((key) => changed(key));
  onSyncRevision((rev, epoch) => {
    if (!engine) {
      if (status().kind === "error") void reconcile();
      return;
    }
    if (epoch !== engine.state.epoch) stopWiped();
    else if (rev > engine.state.rev || engine.hasChanges()) schedule(0);
  });
  createRoot(() => createEffect(on([ready, () => me()?.user.id, enabled], () => void reconcile())));
}
