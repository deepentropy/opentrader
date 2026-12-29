/*
 * The workers of a host that posts requests and waits for their replies (the backtest client, the study workers, the
 * script engine). A worker of the pool starts when a request first needs its place. Every request has a deadline:
 * only ending a worker stops a calculation that does not end, so a request past its deadline ends its worker, as a
 * crash does, and the next request for that place starts a new one. The pool tells each request left without a reply
 * why its worker ended; what becomes of it (an error, another try) is the host's choice.
 */
import { startWorker, type AppWorker } from "./worker-start";

/** One worker per four cores, two to four: a slow calculation does not delay the others. */
export const POOL_SIZE = Math.min(4, Math.max(2, Math.floor((globalThis.navigator?.hardwareConcurrency ?? 8) / 4)));

/** Why a worker ended: a request ran past its deadline, the worker crashed (or never started), the host stopped it. */
export type EndReason = "timeout" | "crash" | "stopped";

/** What a request is told when its worker ended before replying to it. */
export type WorkerEnded = {
  why: EndReason;
  /** This request is the one that ran past its deadline; the others of a `timeout` were on the worker with it. */
  culprit: boolean;
  /** The deadline that request ran past (0 when the worker ended otherwise). */
  limitMs: number;
};

/** A worker of the pool. A host reads `index` and `state`; the rest is the pool's. */
export type PoolSlot<Res, S> = {
  /** Its place in the pool. */
  readonly index: number;
  /** What the host keeps with this worker: made with it, left behind with it. */
  readonly state: S;
  readonly worker: AppWorker;
  readonly pending: Map<number, { onReply: (res: Res) => void; onEnded: (end: WorkerEnded) => void; timer: ReturnType<typeof setTimeout> }>;
};

export class WorkerPool<Req extends { id: number }, Res extends { id: number }, S = undefined> {
  readonly size: number;
  private readonly slots: (PoolSlot<Res, S> | null)[];
  private seq = 0;

  /**
   * `url`, `where`: the workers' script and their name in the error reports (startWorker). `state`: what the host
   * keeps with the worker of a place, made when it starts. `ended`: a worker ended; called before its requests are
   * told, so the host drops what it held for that worker before they react.
   */
  constructor(private readonly options: { url: string; where: string; size: number; state?: (index: number) => S; ended?: (slot: PoolSlot<Res, S>, why: EndReason) => void }) {
    this.size = options.size;
    this.slots = Array.from({ length: options.size }, () => null);
  }

  /** An id for the next request: unique among the requests of the pool. */
  nextId(): number {
    return ++this.seq;
  }

  /** The worker at `index`, when it is started. */
  started(index: number): PoolSlot<Res, S> | undefined {
    return this.slots[index] ?? undefined;
  }

  /** The worker at `index`, started now when it is not. */
  slot(index: number): PoolSlot<Res, S> {
    const started = this.slots[index];
    if (started) return started;
    const slot: PoolSlot<Res, S> = {
      index,
      state: this.options.state?.(index) as S,
      worker: startWorker(this.options.url, this.options.where, {
        message: (e: MessageEvent<Res>) => {
          const p = slot.pending.get(e.data.id);
          if (!p) return;
          slot.pending.delete(e.data.id);
          clearTimeout(p.timer);
          p.onReply(e.data);
        },
        crash: () => this.end(slot, "crash"),
      }),
      pending: new Map(),
    };
    this.slots[index] = slot;
    return slot;
  }

  /** The place with the fewest requests waiting, the first of them; one not started has none. */
  leastPending(): number {
    let index = 0;
    for (let i = 1; i < this.slots.length; i++) if ((this.slots[i]?.pending.size ?? 0) < (this.slots[index]?.pending.size ?? 0)) index = i;
    return index;
  }

  /**
   * Post `msg` to `slot`'s worker. Then one of the two is called, once: `onReply` with the reply that has the
   * message's id, or `onEnded` when the worker ended first. A reply later than `timeoutMs` ends the worker. `slot` is
   * the worker its place has now: one that ended since it was read calls neither.
   */
  request(slot: PoolSlot<Res, S>, msg: Req, timeoutMs: number, onReply: (res: Res) => void, onEnded: (end: WorkerEnded) => void): void {
    const timer = setTimeout(() => this.end(slot, "timeout", msg.id, timeoutMs), timeoutMs);
    slot.pending.set(msg.id, { onReply, onEnded, timer });
    slot.worker.postMessage(msg);
  }

  /** The host no longer waits for request `id`: neither of its functions is called, and its deadline ends nothing. */
  abandon(slot: PoolSlot<Res, S>, id: number): void {
    const p = slot.pending.get(id);
    if (!p) return;
    slot.pending.delete(id);
    clearTimeout(p.timer);
  }

  /** End every worker started; their requests are told `stopped`. */
  stop(): void {
    for (const slot of this.slots) if (slot) this.end(slot, "stopped");
  }

  /** End `slot`'s worker and tell its requests, in the order they were made. `culprit`: the id of the request that
   *  ran past `limitMs`. */
  private end(slot: PoolSlot<Res, S>, why: EndReason, culprit?: number, limitMs = 0): void {
    if (this.slots[slot.index] !== slot) return;
    this.slots[slot.index] = null;
    slot.worker.terminate();
    this.options.ended?.(slot, why);
    const pending = [...slot.pending];
    slot.pending.clear();
    for (const [id, p] of pending) {
      clearTimeout(p.timer);
      p.onEnded({ why, culprit: id === culprit, limitMs });
    }
  }
}
