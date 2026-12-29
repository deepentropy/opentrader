/*
 * The status of a study that failed, as the legend shows it. Both a calculation and a drawing can fail, so the
 * status is made here for the two.
 */

/** A study that failed, shown with it in the legend: another symbol it reads cannot be loaded (`invalidSymbol`), or
 *  its calculation stopped on an error (`error`). `title`: the status tooltip and the panel title; `message`: the
 *  panel text. */
export type StudyError = { kind: 'invalidSymbol' | 'error'; title: string; message: string };

export const INVALID_SYMBOL: StudyError = { kind: 'invalidSymbol', title: 'Invalid symbol', message: "This symbol doesn't exist, please pick another one." };

/** The legend status of an error thrown by a study. */
export function studyErrorOf(err: unknown): StudyError {
  const message = err instanceof Error ? err.message : String(err);
  if (/^Invalid symbol\b/.test(message)) return INVALID_SYMBOL;
  // A study without the data it reads (e.g. volume on a series without volume): its own status title.
  const title = (err as { studyTitle?: unknown } | null)?.studyTitle;
  if (typeof title === 'string') return { kind: 'error', title, message };
  return { kind: 'error', title: 'Runtime error', message };
}
