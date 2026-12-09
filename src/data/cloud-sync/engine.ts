/*
 * Account sync's exchange with the server (deploy/community/src/sync.ts), apart from the app so it can be tested.
 *
 * Each synced key has a base: the account's value this computer last had for it (a hash). A key whose saved value
 * no longer matches its base was changed here and is sent; a key the account changed is put in place when this
 * computer did not change it, and combined with this computer's change when it did (keys.ts `combine`), the result
 * then sent back. A computer that was closed or offline catches up the same way: what it changed meanwhile differs
 * from the base, and the account's changes come from the revision it last read.
 *
 * The first sync of a computer has no base. The user picks what happens to what it already has: combined with the
 * account's, replaced by it, or kept and sent in its place.
 */
import { addsToCloud, combineRaw, fromCloud, isSynced, toCloud } from "./keys";

/** The saved keys, read and written: `put` is the account's value put in place (kv.applyFromSync). */
export type SyncStore = { keys(): string[]; get(key: string): string | null; put(key: string, value: string | null): void };

export type SyncItem = { key: string; rev: number; value: string | null };
export type SyncRead = { rev: number; epoch: number; items: SyncItem[]; more: boolean };
export type SyncWrite = { rev: number; epoch: number; caught_up: boolean };
export type SyncChange = { key: string; value: string | null };

export type SyncTransport = {
  read(since: number): Promise<SyncRead>;
  write(body: { since: number; epoch: number; changes: SyncChange[] }): Promise<SyncWrite>;
};

/** Where this computer is: the account, the epoch of its copy, the revision read up to, the bases; `session`: the
 *  sign-in it was last synced with (boot.ts `sessionMark`). */
export type SyncState = { user: string; epoch: number; rev: number; base: Record<string, string>; session?: string };

/** The first sync of a computer that has its own: combine both, take the account's, or keep this computer's. */
export type FirstSyncMode = "combine" | "cloud" | "local";

/** The account's copy was deleted (from another computer): this one stops. */
export class SyncWiped extends Error {
  constructor() {
    super("The account's copy was deleted.");
  }
}

/** Another computer wrote a key this one sends after it last read: it reads, combines and sends again. */
export class SyncBehind extends Error {
  constructor() {
    super("Another computer changed some of these keys.");
  }
}

/** Server limits a request stays under (sync.ts SYNC_LIMITS): keys, bytes of a value (UTF-8), characters of a request
 *  (the values as the request's JSON writes them). */
export const LIMITS = { batch: 200, value: 2_000_000, requestChars: 6_000_000 };
/** Times a sync reads and sends again when another computer wrote the same keys in between. */
const RETRIES = 3;

const encoder = new TextEncoder();
/** Above the server's limit for a value, counted in UTF-8 bytes as it counts (a character is 3 bytes at most, so a
 *  short text is not encoded to know). */
function tooLargeToSync(value: string): boolean {
  if (value.length > LIMITS.value) return true;
  return value.length * 3 > LIMITS.value && encoder.encode(value).length > LIMITS.value;
}

/** A value's fingerprint: 53-bit hash and length ("-" for no value). */
export function fingerprint(value: string | null): string {
  if (value === null) return "-";
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36) + ":" + value.length.toString(36);
}

/** What the account holds, read whole for a first sync. */
export type CloudCopy = { rev: number; epoch: number; values: Map<string, string> };

export class SyncEngine {
  /** Keys changed here since they were last sent (all of them are looked at on a full scan). */
  private dirty = new Set<string>();
  private fullScan = true;
  private queue: Promise<unknown> = Promise.resolve();
  /** Keys too large to sync (above the server's limit for a value). */
  readonly tooLarge = new Set<string>();

  constructor(
    private store: SyncStore,
    private transport: SyncTransport,
    public state: SyncState,
    private save: (s: SyncState) => void,
  ) {}

  /** A key changed here (kv.onWrite). */
  markDirty(key: string): void {
    if (isSynced(key)) this.dirty.add(key);
  }

  hasChanges(): boolean {
    return this.fullScan || this.dirty.size > 0;
  }

  /** Runs `job` after the ones before it: reads and writes never overlap. */
  private run<T>(job: () => Promise<T>): Promise<T> {
    const next = this.queue.then(job, job);
    this.queue = next.catch(() => undefined);
    return next;
  }

  /** Waits for the work under way. */
  idle(): Promise<void> {
    return this.queue.then(() => undefined);
  }

  /** Reads the account's changes since the last read and puts them in place; the number of keys put. */
  pull(): Promise<number> {
    return this.run(async () => {
      let applied = 0;
      for (;;) {
        const page = await this.transport.read(this.state.rev);
        if (page.epoch !== this.state.epoch) throw new SyncWiped();
        for (const item of page.items) if (this.receive(item.key, item.value)) applied++;
        this.state.rev = page.rev;
        this.save(this.state);
        if (!page.more) return applied;
      }
    });
  }

  /** One key from the account; true when it changed this computer's value. */
  private receive(key: string, value: string | null): boolean {
    if (!isSynced(key)) return false;
    const local = this.store.get(key);
    const mine = toCloud(key, local);
    const theirs = fingerprint(value);
    const base = this.state.base[key];
    const here = fingerprint(mine);
    if (here === theirs) {
      this.state.base[key] = theirs;
      return false;
    }
    // The account's value is the one this computer last had (its own write read back): nothing changed there, what
    // changed here since stays and is sent.
    if (theirs === base) return false;
    if (mine === null || base === here) {
      // Not changed here (or removed here and changed there: the change wins).
      this.store.put(key, fromCloud(key, value, local));
      this.state.base[key] = theirs;
      return true;
    }
    // Changed on both sides: a removal there keeps this computer's value; otherwise both are combined. Either way the
    // result is sent back.
    this.state.base[key] = theirs;
    this.dirty.add(key);
    if (value === null) return false;
    this.store.put(key, fromCloud(key, combineRaw(key, mine, value), local));
    return true;
  }

  /** Sends what changed here; the number of keys sent. */
  push(): Promise<number> {
    return this.run(async () => {
      const keys = new Set(this.dirty);
      if (this.fullScan) {
        for (const k of this.store.keys()) if (isSynced(k)) keys.add(k);
        for (const k of Object.keys(this.state.base)) keys.add(k);
      }
      this.dirty.clear();
      this.fullScan = false;
      const changes: (SyncChange & { print: string; size: number })[] = [];
      for (const key of keys) {
        const value = toCloud(key, this.store.get(key));
        const print = fingerprint(value);
        const base = this.state.base[key];
        if (base === print || (value === null && base === undefined)) continue;
        if (value !== null && tooLargeToSync(value)) {
          this.tooLarge.add(key);
          continue;
        }
        this.tooLarge.delete(key);
        changes.push({ key, value, print, size: value === null ? 0 : JSON.stringify(value).length });
      }
      let sent = 0;
      try {
        while (sent < changes.length) {
          const batch: typeof changes = [];
          let chars = 0;
          for (let i = sent; i < changes.length && batch.length < LIMITS.batch; i++) {
            if (batch.length && chars + changes[i].size > LIMITS.requestChars) break;
            batch.push(changes[i]);
            chars += changes[i].size;
          }
          const res = await this.transport.write({ since: this.state.rev, epoch: this.state.epoch, changes: batch.map(({ key, value }) => ({ key, value })) });
          for (const c of batch) this.state.base[c.key] = c.print;
          if (res.caught_up) this.state.rev = res.rev;
          this.save(this.state);
          sent += batch.length;
        }
      } catch (e) {
        // What was not sent is sent next time.
        for (const c of changes.slice(sent)) this.dirty.add(c.key);
        throw e;
      }
      return sent;
    });
  }

  /** Reads, then sends; again when another computer wrote the same keys in between (what it wrote is read and
   *  combined first). */
  async sync(): Promise<{ applied: number; sent: number }> {
    let applied = 0;
    for (let attempt = 1; ; attempt++) {
      applied += await this.pull();
      try {
        return { applied, sent: await this.push() };
      } catch (e) {
        if (!(e instanceof SyncBehind) || attempt >= RETRIES) throw e;
      }
    }
  }
}

/** Reads the whole account's copy (before a first sync). */
export async function readCloud(transport: SyncTransport): Promise<CloudCopy> {
  const values = new Map<string, string>();
  let since = 0;
  for (;;) {
    const page = await transport.read(since);
    for (const item of page.items) {
      if (item.value === null) values.delete(item.key);
      else values.set(item.key, item.value);
    }
    since = page.rev;
    if (!page.more) return { rev: page.rev, epoch: page.epoch, values };
  }
}

/** How this computer's synced keys compare with the account's: `differing` counts those that hold something the
 *  account lacks (a key it has not, a list or symbol of this computer only). None: there is nothing to choose, the
 *  account's copy has it all. A plain setting that differs does not count: the account's is the one kept. */
export function compareWithCloud(store: SyncStore, cloud: CloudCopy): { cloudKeys: number; differing: number } {
  let differing = 0;
  for (const key of store.keys()) {
    if (!isSynced(key)) continue;
    const mine = toCloud(key, store.get(key));
    if (mine === null) continue;
    const theirs = cloud.values.get(key);
    if (theirs === undefined || (fingerprint(theirs) !== fingerprint(mine) && addsToCloud(key, mine, theirs))) differing++;
  }
  return { cloudKeys: cloud.values.size, differing };
}

/**
 * The first sync of this computer with the account: what it has and the account's copy, as the user chose. Returns
 * the engine (base, revision and epoch set; what is to be sent is marked) and the number of keys put in place here.
 */
export function firstSync(
  store: SyncStore,
  transport: SyncTransport,
  user: string,
  cloud: CloudCopy,
  mode: FirstSyncMode,
  save: (s: SyncState) => void,
): { engine: SyncEngine; applied: number } {
  const state: SyncState = { user, epoch: cloud.epoch, rev: cloud.rev, base: {} };
  const engine = new SyncEngine(store, transport, state, save);
  let applied = 0;
  for (const [key, value] of cloud.values) {
    if (!isSynced(key)) continue;
    const local = store.get(key);
    const mine = toCloud(key, local);
    state.base[key] = fingerprint(value);
    if (mine !== null && fingerprint(mine) === fingerprint(value)) continue;
    if (mode === "local") continue; // sent in place of the account's (a key this computer lacks is removed there)
    if (mode === "cloud" || mine === null) {
      store.put(key, fromCloud(key, value, local));
      applied++;
      continue;
    }
    store.put(key, fromCloud(key, combineRaw(key, mine, value), local));
    applied++;
  }
  if (mode === "cloud") {
    // What only this computer had goes.
    for (const key of store.keys()) {
      if (isSynced(key) && !cloud.values.has(key) && toCloud(key, store.get(key)) !== null) {
        store.put(key, null);
        applied++;
      }
    }
  }
  save(state);
  return { engine, applied };
}
