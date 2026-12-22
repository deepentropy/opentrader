/*
 * A working order's quantity in its two counts. The window shows and edits what is left to fill; the broker's
 * (`orders[].qty`, and `qty` of `broker.modify`) is the whole order, its filled part included
 * (plugins/PROTOCOL.md, "Modifying a partly filled order").
 */

/** Without the noise of adding decimals (0.1 + 0.2). */
const tidy = (n: number) => Number(n.toFixed(10));

/** What an order has left to fill. */
export const leftOf = (whole: number, filled: number): number => Math.max(0, tidy(whole - filled));

/** The whole quantity of an order of which `left` is to be filled once `filled` is. `filled` is what was filled when
 *  `left` was read: a fill since then takes from `left`, it is not one more. */
export const wholeOf = (left: number, filled: number): number => tidy(left + filled);
