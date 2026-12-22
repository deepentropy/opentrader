/*
 * Changes sent to a broker plugin and not yet in its `broker.state`: an order's prices, a position's take profit /
 * stop loss. The commands always carry every value, and the state follows the answer by up to half a second: a command
 * filled in from the state alone puts back the value the one before it just changed.
 *
 * Per order or position: one command at a time; what the user changes meanwhile waits as one more command. Each holds
 * only the values the user changed, and is filled in when it is sent, from what the broker has then:
 *   - accepted: its values stand in for the state's until a state shows them, or shows something else (a price put on
 *     the tick, a change made at the broker), at most GRACE_MS (a broker that said yes and did not do it);
 *   - refused, timed out: its values are dropped, so neither the screen nor the next command has a price the broker
 *     does not;
 *   - connection lost (`clear`), or the position closed or turned over (`forget`): all is dropped, and what was not
 *     sent yet is refused.
 */

/** How long a state may still show the values from before an accepted change. */
export const GRACE_MS = 3000;

type Item<T> = {
  changes: Partial<T>;
  /** The values when the user made the change: used when the broker's state no longer has the order. */
  basis: T;
  /** Sends the whole; the refusal's message, null once accepted. */
  run: (values: T) => Promise<string | null>;
  fail: (message: string) => void;
};
type Accepted = { value: unknown; /** What a state from before the change shows. */ old: unknown[]; until: number };
type Entry<T> = { accepted: Map<keyof T, Accepted>; flight: Item<T> | null; next: Item<T> | null; dead: boolean };

/** Two values of a field; exit levels by their quantities and prices (the broker gives them new ids). */
export function sameValue(a: unknown, b: unknown): boolean {
  const key = (v: unknown) => JSON.stringify(v ?? null, (k, x: unknown) => (k === "id" ? undefined : x));
  return key(a) === key(b);
}

/** The fields of `target` that differ from `now`. */
export function changesOf<T extends object>(now: T, target: T): Partial<T> {
  const out: Partial<T> = {};
  for (const k of Object.keys(target) as (keyof T)[]) if (!sameValue(now[k], target[k])) out[k] = target[k];
  return out;
}

/** `current`: an order's or a position's values in the broker's last state, null when it is not there. `changed`: what
 *  `view` gives changed. */
export function createPendingChanges<T extends object>(opts: { current: (id: string) => T | null; changed: () => void }) {
  const entries = new Map<string, Entry<T>>();

  const accepted = (e: Entry<T>, raw: T): T => {
    const out = { ...raw };
    for (const [k, a] of e.accepted) out[k] = a.value as T[keyof T];
    return out;
  };

  /** Drop the accepted values the state has caught up with. */
  const check = (id: string, e: Entry<T>) => {
    const raw = opts.current(id);
    for (const [k, a] of [...e.accepted]) {
      const late = Date.now() >= a.until;
      const before = raw !== null && a.old.some((v) => sameValue(v, raw[k]));
      if (raw === null || late || !before) e.accepted.delete(k);
    }
    if (!e.accepted.size && !e.flight && !e.next) entries.delete(id);
  };

  const dispatch = (id: string, e: Entry<T>, item: Item<T>) => {
    const from = opts.current(id) ?? item.basis;
    e.flight = item;
    item
      .run({ ...accepted(e, from), ...item.changes })
      .catch((err: unknown) => String(err))
      .then((error) => {
        if (error !== null) item.fail(error);
        if (e.dead) return;
        e.flight = null;
        const waiting = e.next;
        e.next = null;
        let send = waiting;
        if (error === null) {
          const now = opts.current(id);
          for (const k of Object.keys(item.changes) as (keyof T)[]) {
            const value = item.changes[k];
            const was = e.accepted.get(k);
            const old: unknown[] = [...(was ? [...was.old, was.value] : []), from[k]];
            if (now && !sameValue(now[k], value)) old.push(now[k]);
            e.accepted.set(k, { value, old, until: Date.now() + GRACE_MS });
          }
          setTimeout(() => {
            if (e.dead) return;
            check(id, e);
            opts.changed();
          }, GRACE_MS + 1);
        } else if (waiting && (Object.keys(waiting.changes) as (keyof T)[]).some((k) => k in item.changes && Array.isArray(waiting.changes[k]))) {
          // A list (exit levels) made from the refused one: it holds what the broker refused.
          waiting.fail(error);
          send = null;
        }
        if (send) dispatch(id, e, send);
        else check(id, e);
        opts.changed();
      });
  };

  return {
    /** `raw` with the changes on their way. */
    view(id: string, raw: T): T {
      const e = entries.get(id);
      return e ? { ...accepted(e, raw), ...e.flight?.changes, ...e.next?.changes } : raw;
    },
    /** Send `changes` of `id`, now or once the command under way is answered. */
    send(id: string, changes: Partial<T>, basis: T, run: Item<T>["run"], fail: Item<T>["fail"]) {
      const e: Entry<T> = entries.get(id) ?? { accepted: new Map(), flight: null, next: null, dead: false };
      entries.set(id, e);
      if (e.flight) e.next = { changes: { ...e.next?.changes, ...changes }, basis, run, fail };
      else dispatch(id, e, { changes, basis, run, fail });
      opts.changed();
    },
    /** Forget what was not sent yet (the order is cancelled, the position closed). */
    dropUnsent(id: string) {
      const e = entries.get(id);
      if (!e?.next) return;
      e.next = null;
      opts.changed();
    },
    /** What `id` names is another one now, or gone: nothing sent before counts, what waited is refused. */
    forget(id: string, message: string) {
      const e = entries.get(id);
      if (!e) return;
      e.dead = true;
      entries.delete(id);
      e.next?.fail(message);
    },
    /** A new state came. */
    seen() {
      for (const [id, e] of [...entries]) check(id, e);
    },
    /** The broker or its account is another one, or gone: nothing sent before counts, what waited is refused. */
    clear(message: string) {
      for (const id of [...entries.keys()]) this.forget(id, message);
    },
  };
}
