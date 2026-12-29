/*
 * A long list of rows of one height, of which only the rows in view (and a few around them) are made: the
 * screener's tables and charts, the companies of a theme, the lists of trades and of orders. Each list had its
 * own copy of the same sums.
 *
 * The sums are pure (rowRange, revealTop).
 */
/** The rows to make: from `first` up to, not including, `end`. */
export type RowRange = { first: number; end: number };

export type RowRangeInput = {
  /** Rows in the list. */
  count: number;
  rowHeight: number;
  scrollTop: number;
  /** Height of the scroller. */
  viewHeight: number;
  /** Rows made above the view. */
  overscan: number;
  /** Rows made under the view when it is not the same number. */
  overscanAfter?: number;
  /** Height of a header that stays at the top of the scroller, over the rows. */
  headHeight?: number;
};

export function rowRange(o: RowRangeInput): RowRange {
  const first = Math.max(0, Math.floor(o.scrollTop / o.rowHeight) - o.overscan);
  const under = Math.ceil((o.scrollTop + o.viewHeight - (o.headHeight ?? 0)) / o.rowHeight) + (o.overscanAfter ?? o.overscan);
  // A list scrolled past its end (it just lost rows) has nothing to make.
  return { first, end: Math.max(first, Math.min(o.count, under)) };
}

/** The indices of a range, in order. */
export const rowIndices = (r: RowRange): number[] => Array.from({ length: r.end - r.first }, (_, k) => r.first + k);

/**
 * The scroll position that brings row `index` into view, by the shortest move: its top at the view's top, or its
 * bottom at the view's bottom. Nothing when the row is already in view.
 */
export function revealTop(o: { index: number; rowHeight: number; scrollTop: number; viewHeight: number; headHeight?: number }): number | undefined {
  const top = o.index * o.rowHeight;
  const room = o.viewHeight - (o.headHeight ?? 0);
  if (top < o.scrollTop) return top;
  if (top + o.rowHeight > o.scrollTop + room) return top + o.rowHeight - room;
  return undefined;
}
