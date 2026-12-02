import { describe, expect, it } from 'vitest';
import type { Bar } from 'oakscriptjs';
import { studyJobKey } from '../indicator-layer';
import { chartContextKey } from '../symbol-requests';

const bars = [
  { time: 1, open: 1, high: 2, low: 0.5, close: 1.5, volume: 10 },
  { time: 2, open: 1.5, high: 2.5, low: 1, close: 2, volume: 20 },
] as unknown as Bar[];

describe('studyJobKey', () => {
  it('stays the same when only the clock moved: a result drawn does not ask for another calculation (#249)', () => {
    const a = studyJobKey(bars, '{}', { timeframe: '1', now: 1_000 });
    const b = studyJobKey(bars, '{}', { timeframe: '1', now: 2_000 });
    expect(a).toBe(b);
  });

  it('chartContextKey (the user scripts\' and strategies\' run keys) leaves the clock out too', () => {
    expect(chartContextKey({ timeframe: '1', now: 1_000 })).toBe(chartContextKey({ timeframe: '1', now: 2_000 }));
    expect(chartContextKey({ timeframe: '1' })).not.toBe(chartContextKey({ timeframe: '5' }));
  });

  it('changes with the chart context, the inputs and the bars', () => {
    const key = studyJobKey(bars, '{}', { timeframe: '1' });
    expect(studyJobKey(bars, '{}', { timeframe: '5' })).not.toBe(key);
    expect(studyJobKey(bars, '{"length":9}', { timeframe: '1' })).not.toBe(key);
    expect(studyJobKey([bars[0], { ...bars[1], close: 2.1 }] as Bar[], '{}', { timeframe: '1' })).not.toBe(key);
  });
});
