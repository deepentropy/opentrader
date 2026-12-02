/*
 * Adding many items to an array in place. `arr.push(...items)` and `arr.unshift(...items)` pass every item as an
 * argument, and past about a hundred thousand of them the call throws "Maximum call stack size exceeded" (years of
 * minute bars loaded during a replay, a long page of ticks).
 */

/** Appends `items` to `arr`. */
export function pushAll<T>(arr: T[], items: readonly T[]): void {
  for (const x of items) arr.push(x);
}

/** Puts `items` in front of `arr`, in their order. */
export function prependAll<T>(arr: T[], items: readonly T[]): void {
  const n = items.length;
  if (n === 0) return;
  const old = arr.length;
  arr.length = old + n;
  arr.copyWithin(n, 0, old);
  for (let i = 0; i < n; i++) arr[i] = items[i];
}
