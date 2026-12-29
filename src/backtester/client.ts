/*
 * Main-thread host for the backtest worker. Runs never block the UI
 * (priority 2): a run that overruns its deadline terminates the worker, and a
 * newer request for the same channel supersedes the pending one (its promise
 * resolves with null).
 *
 * Bar magnifier (properties.barMagnifier): the lower-timeframe bars are
 * fetched here (intrabars.ts) and sent to the worker once per version; later
 * runs only name the series the worker keeps.
 *
 * A live run (a strategy on a chart, `opts.live`) keeps its bars in the
 * worker: a request sends the bars that changed since the channel's previous
 * one (live-runs.ts).
 */
import { intrabarsRef } from './intrabars';
import { translateWith } from '../i18n/translator';
import { SentRuns } from './live-runs';
import backtestWorkerUrl from './worker?worker&url';
import type { BacktestError, BacktestOutput, BacktestRequest, BacktestResponse } from './worker-types';
import { WorkerPool, type PoolSlot, type WorkerEnded } from '../data/worker-pool';

export type { BacktestError };

const RUN_TIMEOUT_MS = 20_000;

export class BacktestFailed extends Error {
  constructor(readonly detail: BacktestError) {
    super(detail.message);
  }
}

/** What a run is told when the worker ended under it. */
function endedMessage(end: WorkerEnded): string {
  if (end.why === 'crash') return 'The backtest worker crashed.';
  if (end.why === 'stopped') return 'The backtest was stopped.';
  if (end.culprit) return translateWith('Timed out after {0}s.', RUN_TIMEOUT_MS / 1000);
  return `The backtest did not finish within ${RUN_TIMEOUT_MS / 1000}s and was stopped.`;
}

/** The request a channel waits for: a newer run of the channel takes its place. */
type Running = { slot: PoolSlot<BacktestResponse, undefined>; id: number; resolve: (output: null) => void };

export class BacktestClient {
  /** One worker. What was sent to it is forgotten with it: the next one is sent the series and the bars whole. */
  private readonly pool = new WorkerPool<BacktestRequest, BacktestResponse>({
    url: backtestWorkerUrl,
    where: 'backtest',
    size: 1,
    ended: () => {
      this.sent.clear();
      this.live.clear();
    },
  });
  /** By channel. */
  private running = new Map<string, Running>();
  /** Latest run ticket per channel: a run still fetching magnifier data when a newer one starts resolves null. */
  private tickets = new Map<string, number>();
  private ticket = 0;
  /** Magnifier series version already sent to the current worker, by key. */
  private sent = new Map<string, number>();
  /** Bars and drawn outputs of the live runs, by channel. */
  private live = new SentRuns();

  /**
   * Run a backtest. `channel` identifies the consumer (e.g. a chart id): a
   * newer run on the same channel resolves the older one with null.
   * `magnify`: the effective bar magnifier property (the script's declaration
   * when the properties do not override it). `live`: the worker keeps the
   * channel's run (a strategy on a chart; `req.bars` not changed afterwards).
   */
  async run(channel: string, req: Omit<BacktestRequest, 'id' | 'intrabars' | 'live'>, opts: { magnify?: boolean; live?: boolean } = {}): Promise<BacktestOutput | null> {
    const ticket = ++this.ticket;
    this.tickets.set(channel, ticket);
    const magnify = opts.magnify ?? req.properties?.barMagnifier === true;
    const intrabars = await intrabarsRef(magnify, req.heikinAshi, req.bars, req.chart, this.sent);
    if (this.tickets.get(channel) !== ticket) return null;
    return this.post(channel, { ...req, intrabars }, opts.live === true);
  }

  /** Stop the worker; the runs in flight fail. */
  dispose(): void {
    this.pool.stop();
  }

  private post(channel: string, req: Omit<BacktestRequest, 'id' | 'live'>, live: boolean): Promise<BacktestOutput | null> {
    const older = this.running.get(channel);
    if (older) {
      this.running.delete(channel);
      this.pool.abandon(older.slot, older.id);
      older.resolve(null);
    }
    return new Promise((resolve, reject) => {
      const send = (whole: boolean) => {
        const slot = this.pool.slot(0);
        const id = this.pool.nextId();
        const sent = live ? this.live.request(channel, req.bars, whole) : null;
        this.running.set(channel, { slot, id, resolve });
        this.pool.request(
          slot,
          { id, ...req, ...(sent ? { bars: sent.bars, live: sent.live } : {}) },
          RUN_TIMEOUT_MS,
          (res) => {
            this.running.delete(channel);
            if (res.ok) {
              if (!res.live) resolve({ report: res.report, visuals: res.visuals });
              else resolve({ report: res.report, visuals: this.live.received(channel, res.visuals, res.live), fullRunReason: res.live.fullRunReason });
            } else if ('resend' in res && sent && !whole) {
              // A live request: posted again with all the bars (the worker no longer had the ones it counted on).
              send(true);
            } else {
              this.live.forget(channel);
              reject(new BacktestFailed(res.error));
            }
          },
          (end) => {
            this.running.delete(channel);
            reject(new BacktestFailed({ message: endedMessage(end) }));
          },
        );
        if (req.intrabars?.bars) this.sent.set(req.intrabars.key, req.intrabars.version);
      };
      send(false);
    });
  }
}

let shared: BacktestClient | null = null;
export function getBacktestClient(): BacktestClient {
  return (shared ??= new BacktestClient());
}
