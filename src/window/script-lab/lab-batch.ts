/*
 * What Script Lab's batch runs share (#445): the bars of any symbol over the Lab's test range, and the bars of the
 * other symbols a script reads (`request.security`), loaded when a run asks for them and given to its next try.
 */
import type { Bar } from "oakscriptjs";
import { getBars, getBarsBefore } from "../../data/datafeed";
import type { SessionId } from "../../data/session/symbol-sessions";
import { Arrivals } from "../../data/script-screener";
import { BacktestFailed } from "../../backtester/client";
import type { BacktestError } from "../../backtester/worker-types";
import type { OtherSymbolData } from "../../backtester/oakscript";
import { OakEngineError } from "../oakscript/engine";
import { OtherSymbolBars, resolutionOf } from "../chart/indicators/other-symbols";
import type { TestRange } from "../shell/tabs";
import { intervalSeconds } from "../../data/interval";

/** Older pages read at most to reach the start of a range on an intraday interval. */
const MAX_PAGES = 12;

/** Bars of `symbol` on `interval` inside `range` (UNIX seconds, both ends included), oldest first. An intraday
 *  interval reads older pages until the range's start. `wanted`: false once the bars are no longer needed. */
export async function rangeBars(symbol: string, interval: string, session: SessionId, range: TestRange, wanted: () => boolean): Promise<Bar[]> {
  const res = await getBars(symbol, interval, session, wanted);
  let rows = res.bars;
  // The daily family is loaded whole; a shorter interval pages back.
  for (let page = 0; !res.daily && page < MAX_PAGES && wanted(); page++) {
    const first = rows[0]?.time as number | undefined;
    if (first === undefined || first <= range.from) break;
    const days = Math.ceil((first - range.from) / 86_400) + 1;
    const older = (await getBarsBefore(symbol, interval, first, session, days)).filter((c) => (c.time as number) < first);
    if (!older.length) break;
    rows = [...older, ...rows];
  }
  const out: Bar[] = [];
  for (const c of rows) {
    const t = c.time as number;
    if (t < range.from || t > range.to || c.open == null || c.high == null || c.low == null || c.close == null) continue;
    out.push({ time: t, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume ?? 0 } as Bar);
  }
  return out;
}

/** The error detail of a failed run. */
export function errorDetail(err: unknown): BacktestError {
  if (err instanceof BacktestFailed || err instanceof OakEngineError) return err.detail;
  return { message: err instanceof Error ? err.message : String(err) };
}

/** The other symbols' bars of a batch: one loader for all its runs (each symbol is loaded once). */
export class BatchSymbols {
  readonly arrivals = new Arrivals();
  readonly bars = new OtherSymbolBars(this.arrivals.notify, "script-lab");

  constructor(
    /** The interval of the runs: a request on the chart's timeframe ("") reads it. */
    readonly interval: string,
    /** First bar time of the runs (UNIX seconds): an intraday series is read back to it. */
    first: number,
  ) {
    this.bars.setChartSpan(first, intervalSeconds(interval) ?? 0, interval);
  }

  /**
   * Run `run` with the other symbols' bars it asks for: a run that ends on missing bars is tried again once they are
   * loaded (a few times). `symbols` starts empty and keeps what was given, for the next runs of the batch.
   */
  async run<T>(symbols: OtherSymbolData, run: (symbols: OtherSymbolData | undefined) => Promise<T>, wanted: () => boolean): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await run(Object.keys(symbols.bars).length || Object.keys(symbols.events ?? {}).length ? symbols : undefined);
      } catch (e) {
        const missing = errorDetail(e).missing;
        if (!missing?.length || attempt >= 4 || !wanted()) throw e;
        for (const m of missing) await this.give(symbols, m, wanted);
      }
    }
  }

  private async give(symbols: OtherSymbolData, m: { symbol: string; timeframe: string; events?: boolean }, wanted: () => boolean): Promise<void> {
    if (m.events) {
      let events = this.bars.scriptEvents(m.symbol);
      for (let i = 0; events === undefined && i < 3 && wanted(); i++) {
        await this.arrivals.wait(15_000);
        events = this.bars.scriptEvents(m.symbol);
      }
      (symbols.events ??= {})[m.symbol] = events ?? {};
      return;
    }
    let bars = this.bars.bars(m.symbol, m.timeframe, this.interval);
    for (let i = 0; bars === undefined && i < 3 && wanted(); i++) {
      await this.arrivals.wait(15_000);
      bars = this.bars.bars(m.symbol, m.timeframe, this.interval);
    }
    symbols.bars[`${m.symbol}|${m.timeframe}`] = bars ?? [];
    const info = this.bars.symbolInfo(m.symbol);
    if (info) symbols.info[m.symbol] = info;
  }

  /**
   * Load the bars on the runs' interval of each symbol a script reads on a higher timeframe (`symbols`, as run() filled
   * it): cut at a bar (OtherSymbolBars.setCutoff), its higher-timeframe bar still forming is made from them.
   */
  async loadChartInterval(symbols: OtherSymbolData, wanted: () => boolean): Promise<void> {
    for (const key of Object.keys(symbols.bars)) {
      const symbol = key.slice(0, key.lastIndexOf("|"));
      const timeframe = key.slice(key.lastIndexOf("|") + 1);
      if (resolutionOf(timeframe, this.interval) === this.interval) continue;
      this.bars.bars(symbol, timeframe, this.interval);
      for (let i = 0; this.bars.bars(symbol, "", this.interval) === undefined && i < 3 && wanted(); i++) await this.arrivals.wait(15_000);
    }
  }

  /** The other symbols' bars of `symbols` as they were at `time` (UNIX seconds, as the scripts read the bars): the bars
   *  opening after it left out, a higher-timeframe bar still forming made from the bars up to it. */
  cutAt(symbols: OtherSymbolData, time: number): OtherSymbolData {
    const bars: OtherSymbolData["bars"] = {};
    this.bars.setCutoff(time);
    try {
      for (const key of Object.keys(symbols.bars)) {
        const at = key.lastIndexOf("|");
        bars[key] = this.bars.bars(key.slice(0, at), key.slice(at + 1), this.interval) ?? [];
      }
    } finally {
      this.bars.setCutoff(null);
    }
    return { ...symbols, bars };
  }

  dispose(): void {
    this.bars.dispose();
  }
}
