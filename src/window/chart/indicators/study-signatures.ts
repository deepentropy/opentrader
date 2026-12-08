/*
 * Change detectors of a study's calculation: its bars, the values it reads, and the version of a result that the
 * calculation of another study reads (study on study, #448).
 */
import type { Bar } from 'oakscriptjs';

/** The last signature of a list of bars, kept while its length and its first and last bar objects are the same (a
 *  live update replaces the last bar, a history load the list): every study calculating on a tick read it again. */
const barsSignatures = new WeakMap<object, { n: number; first: unknown; last: unknown; sig: string }>();

/** Change detector of bars: more history, a live update of the last bar, prices adjusted again (a checksum over
 *  every bar). */
export function barsSignature(bars: ArrayLike<Bar>): string {
  const first = bars[0];
  const last = bars[bars.length - 1];
  const kept = barsSignatures.get(bars);
  if (kept && kept.n === bars.length && kept.first === first && kept.last === last) return kept.sig;
  let sum = 0;
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    sum += ((i % 13) + 1) * (b.open + 2 * b.high + 3 * b.low + 5 * b.close) + ((i % 7) + 1) * (b.volume ?? 0);
  }
  const sig = `${bars.length}:${first?.time}:${last?.time}:${last?.open}:${last?.high}:${last?.low}:${last?.close}:${last?.volume}:${sum}`;
  barsSignatures.set(bars, { n: bars.length, first, last, sig });
  return sig;
}

/** Checksum of values (NaN counted apart). */
export function valuesSignature(list: ArrayLike<unknown>): string {
  let sum = 0;
  let na = 0;
  for (let i = 0; i < list.length; i++) {
    const v = list[i] as number;
    if (Number.isFinite(v)) sum += ((i % 13) + 1) * v;
    else na += i + 1;
  }
  return `${list.length}:${sum}:${na}`;
}

const resultIds = new WeakMap<object, number>();
const resultChanges = new WeakMap<object, number>();
let resultSeq = 0;

/** A result object took changes in place (a worker's delta applied to it): its version moves. */
export function resultChanged(result: unknown): void {
  if (result === null || typeof result !== 'object') return;
  resultChanges.set(result, (resultChanges.get(result) ?? 0) + 1);
}

/** Version of a result: another object, or the same one changed in place (resultChanged), is another version. */
export function resultVersion(result: unknown): string {
  if (result === null || typeof result !== 'object') return String(result);
  let id = resultIds.get(result);
  if (id === undefined) resultIds.set(result, (id = ++resultSeq));
  return `${id}.${resultChanges.get(result) ?? 0}`;
}
