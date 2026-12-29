/*
 * A long list of rows of one height, of which only the rows in view (and a few around them) are made: the
 * screener's tables and charts, the companies of a theme, the lists of trades and of orders. Each list had its
 * own copy of the same sums.
 *
 * The sums are pure (rowRange, revealTop); createRowWindow holds the scroll position and the view's height for a
 * component and gives them to those.
 */
import { createMemo, createSignal, onCleanup, type Accessor } from "solid-js";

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

export type RowWindowOptions = {
  count: () => number;
  /** A function when the rows' height follows the view (a grid of charts). */
  rowHeight: number | (() => number);
  overscan: number;
  overscanAfter?: number;
  headHeight?: number;
} & (
  | {
      /** The height taken for the view until the scroller is measured. */
      firstHeight: number;
      /** After each measure of the scroller. */
      onResize?: () => void;
    }
  | {
      /** The view's height, for a caller that measures its scroller itself (it needs the width too). */
      viewHeight: () => number;
    }
);

export type RowWindow = {
  /** Ref of the scrolling element. */
  ref: (el: HTMLElement) => void;
  range: Accessor<RowRange>;
  /** The scroller's scroll handler. */
  onScroll: () => void;
  /** Scrolls row `index` into view. `head`: the height of the header to stay clear of, when it is not the
   *  `headHeight` the range counts. */
  reveal: (index: number, head?: number) => void;
  /** Back to the first row. */
  toTop: () => void;
};

/** Call while the component is set up. */
export function createRowWindow(opts: RowWindowOptions): RowWindow {
  let el: HTMLElement | undefined;
  const [scrollTop, setScrollTop] = createSignal(0);
  const [measured, setMeasured] = createSignal("firstHeight" in opts ? opts.firstHeight : 0);
  const viewHeight = "viewHeight" in opts ? opts.viewHeight : measured;
  const rowHeight = () => (typeof opts.rowHeight === "function" ? opts.rowHeight() : opts.rowHeight);
  let observer: ResizeObserver | undefined;
  onCleanup(() => observer?.disconnect());

  const range = createMemo(() =>
    rowRange({
      count: opts.count(),
      rowHeight: rowHeight(),
      scrollTop: scrollTop(),
      viewHeight: viewHeight(),
      overscan: opts.overscan,
      overscanAfter: opts.overscanAfter,
      headHeight: opts.headHeight,
    }),
  );

  return {
    ref: (node) => {
      el = node;
      if (!("firstHeight" in opts)) return;
      // A scroller made again (its list hidden, then shown): the one before is no longer watched.
      observer?.disconnect();
      observer = new ResizeObserver(() => {
        setMeasured(node.clientHeight);
        opts.onResize?.();
      });
      observer.observe(node);
    },
    range,
    onScroll: () => {
      if (el) setScrollTop(el.scrollTop);
    },
    reveal: (index, head = opts.headHeight) => {
      if (!el) return;
      const to = revealTop({ index, rowHeight: rowHeight(), scrollTop: el.scrollTop, viewHeight: el.clientHeight, headHeight: head });
      if (to !== undefined) el.scrollTop = to;
    },
    toTop: () => {
      if (el) el.scrollTop = 0;
      setScrollTop(0);
    },
  };
}
