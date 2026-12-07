/*
 * Script Lab's workers for its batch runs (#445: symbol lists, optimisation, repaint checks): a few script and
 * backtest workers of their own, so a batch neither waits for the charts' runs nor holds them up. A job takes a free
 * slot (its workers start on its first run); dispose() stops them all, the runs in flight failing.
 */
import { BacktestClient } from "../../backtester/client";
import { OakEngine } from "../oakscript/engine";
import type { RunEngines } from "../chart/indicators/strategy-entries";

/** Slots of a pool: the cores left after the window and the charts' workers, 4 at most. */
export function poolSize(cores = typeof navigator === "undefined" ? 4 : navigator.hardwareConcurrency || 4): number {
  return Math.max(1, Math.min(4, cores - 2));
}

export class LabPool {
  private free: RunEngines[] = [];
  private all: RunEngines[] = [];
  private waiting: { resolve: (slot: RunEngines) => void; reject: (err: Error) => void }[] = [];
  private disposed = false;

  constructor(readonly size = poolSize()) {}

  /** Run `job` on a free slot (waits for one). */
  async use<T>(job: (engines: RunEngines) => Promise<T>): Promise<T> {
    const slot = await this.take();
    try {
      return await job(slot);
    } finally {
      this.release(slot);
    }
  }

  private take(): Promise<RunEngines> {
    if (this.disposed) return Promise.reject(new Error("The runs were stopped."));
    const slot = this.free.pop();
    if (slot) return Promise.resolve(slot);
    if (this.all.length < this.size) {
      const made = { oak: new OakEngine(1), backtest: new BacktestClient() };
      this.all.push(made);
      return Promise.resolve(made);
    }
    return new Promise((resolve, reject) => this.waiting.push({ resolve, reject }));
  }

  private release(slot: RunEngines): void {
    if (this.disposed) return;
    const next = this.waiting.shift();
    if (next) next.resolve(slot);
    else this.free.push(slot);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const s of this.all) {
      s.oak.dispose();
      s.backtest.dispose();
    }
    for (const w of this.waiting) w.reject(new Error("The runs were stopped."));
    this.all = [];
    this.free = [];
    this.waiting = [];
  }
}
