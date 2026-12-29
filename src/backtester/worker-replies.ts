/*
 * What the backtest worker and the script worker write the same way in a reply.
 */
import type { MissingSymbolDataError } from 'oakscriptjs/script';
import type { BacktestError } from './worker-types';

/** The other symbols' series a run read and was not given, as an error lists them: the host loads them and runs again. */
export function missingOf(err: MissingSymbolDataError): NonNullable<BacktestError['missing']> {
  return err.requests.map((r) => ({ symbol: r.symbol, timeframe: r.timeframe, ...(r.events ? { events: true } : {}) }));
}

/** The reply to live request `id` whose bars the worker no longer has: the host sends them all again. */
export function resendReply(id: number): { id: number; ok: false; resend: true; error: BacktestError } {
  return { id, ok: false, resend: true, error: { message: 'The worker no longer has the bars of this run.' } };
}
