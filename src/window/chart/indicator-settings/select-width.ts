/*
 * Width of a select of the study Settings dialog, measured from the value it shows.
 */

/** Select width: the SHOWN value + button padding (content 7 left, 6
 *  before the 20 px caret, 2 right), 100 px minimum. The "Close" source
 *  select is 100 px although its list holds "(H + L + C + C)/4", so the
 *  width follows the value, not the longest option. */
let measureCtx: CanvasRenderingContext2D | null = null;
export function selectWidth(labels: string[]): number {
  measureCtx ??= document.createElement("canvas").getContext("2d");
  if (!measureCtx) return 100;
  measureCtx.font = `14px ${getComputedStyle(document.body).fontFamily}`;
  const text = Math.max(0, ...labels.map((l) => measureCtx!.measureText(l).width));
  return Math.max(100, Math.ceil(text + 7 + 6 + 20 + 2 + 2));
}
