/** The parts of a reply the backtest worker and the script worker share. */
import { describe, expect, it } from 'vitest';
import { MissingSymbolDataError } from 'oakscriptjs/script';
import { missingOf, resendReply } from '../worker-replies';

describe('worker replies', () => {
  it('lists the series a run was not given, with `events` only for the ones that asked for them', () => {
    const err = new MissingSymbolDataError([
      { symbol: 'AAPL', timeframe: '1D' },
      { symbol: 'MSFT', timeframe: '60', events: true },
      { symbol: 'SPY', timeframe: '5', events: false },
    ]);
    expect(missingOf(err)).toEqual([
      { symbol: 'AAPL', timeframe: '1D' },
      { symbol: 'MSFT', timeframe: '60', events: true },
      { symbol: 'SPY', timeframe: '5' },
    ]);
    expect(missingOf(err).map((m) => 'events' in m)).toEqual([false, true, false]);
  });

  it('asks for all the bars of a live request again', () => {
    expect(resendReply(7)).toEqual({ id: 7, ok: false, resend: true, error: { message: 'The worker no longer has the bars of this run.' } });
  });
});
