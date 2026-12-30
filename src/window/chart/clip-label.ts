/**
 * A menu row's text cut around the name it holds (a symbol, a basket's formula, a study's title), so the name alone
 * can be shown within a width: the text before it, the name, the text after it. Null when the row has no such name.
 */
export function clipLabel(label: string, clip: string | undefined): [before: string, name: string, after: string] | null {
  if (!clip) return null;
  const at = label.indexOf(clip);
  return at < 0 ? null : [label.slice(0, at), clip, label.slice(at + clip.length)];
}
