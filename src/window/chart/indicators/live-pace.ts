/*
 * Pace of a study's live updates (library studies, user scripts and strategies, #448). After a calculation of `ms`,
 * the next live update of the study waits LIVE_PAUSE_FACTOR × ms (at most LIVE_PAUSE_MAX_MS; the newest one is
 * calculated): a study that takes 400 ms recalculates about every 1.6 s and uses a quarter of a worker, instead of
 * calculating without a pause on every tick. A light study is not delayed (its pause is shorter than the time between
 * updates); a change of bars, inputs or symbol calculates at once.
 */

export const LIVE_PAUSE_FACTOR = 3;
export const LIVE_PAUSE_MAX_MS = 3000;

/** The pause after a calculation of `ms`. */
export function livePause(ms: number): number {
  return Math.min(LIVE_PAUSE_MAX_MS, LIVE_PAUSE_FACTOR * Math.max(0, ms));
}

/** What a calculation was asked on, besides the newest bars: its context (series, chart state, inputs), the number of
 *  bars and the time of the first one. */
export type LiveShape = { context: string; n: number; first: unknown };

/** `next` is a live update of `prev`: the same context and first bar, the newest bar updated or one bar more. Not one:
 *  the first calculation, another symbol, interval or inputs, a page of history. */
export function isLiveUpdate(prev: LiveShape | null, next: LiveShape): boolean {
  return prev !== null && prev.context === next.context && prev.first === next.first && (next.n === prev.n || next.n === prev.n + 1);
}

/** A calculation to start: its key (the result it gives is for that key) and whether it is a live update. */
export type PacedJob = { key: string; live: boolean };

/**
 * Runs the calculations of one study one at a time: a request while one runs waits for it (a newer one replaces it),
 * a live update waits for the pause after the calculation before. `start` starts a job; its owner calls `done` when
 * it ends. `current`: the key of the result the study has (a queued job for that key is not run).
 */
export class LivePacer<J extends PacedJob> {
  running = false;
  queued: J | null = null;
  private after = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly start: (job: J) => void,
    private readonly current: () => string | null,
  ) {}

  /** Calculate `job`: now, after the running one, or at the end of the live pause. */
  request(job: J): void {
    if (this.running) {
      this.queued = job;
      return;
    }
    if (job.live && (this.timer || performance.now() < this.after)) {
      this.queued = job;
      this.later();
      return;
    }
    this.cancelTimer();
    this.queued = null;
    this.run(job);
  }

  /** The running job ended after `ms` of calculation. True when the next job started now (false: the study shows the
   *  result that came, a live update waiting for its pause starts later). */
  done(ms: number): boolean {
    this.running = false;
    this.after = performance.now() + livePause(ms);
    const next = this.queued;
    if (!next || next.key === this.current()) {
      this.queued = null;
      return false;
    }
    if (next.live && performance.now() < this.after) {
      this.later();
      return false;
    }
    this.queued = null;
    this.run(next);
    return true;
  }

  /** Nothing runs or waits any more (the study's results were dropped). */
  cancel(): void {
    this.cancelTimer();
    this.queued = null;
  }

  private run(job: J): void {
    this.running = true;
    this.start(job);
  }

  private later(): void {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.running) return;
      const next = this.queued;
      this.queued = null;
      if (next && next.key !== this.current()) this.run(next);
    }, Math.max(0, this.after - performance.now()));
  }

  private cancelTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}
