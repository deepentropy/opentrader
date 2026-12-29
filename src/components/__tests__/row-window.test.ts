import { describe, expect, it } from "vitest";
import { revealTop, rowIndices, rowRange } from "../row-window";

/*
 * The sums as the lists wrote them, kept here as the reference: rowRange must make the same rows for each list's
 * row height, overscan and header.
 */

/** Themes companies, screener table (with a header) and script screener: a last row, included. */
function lastIncluded(n: number, scrollTop: number, viewH: number, rowH: number, overscan: number, headH: number): number[] {
  const first = Math.max(0, Math.floor(scrollTop / rowH) - overscan);
  const last = Math.min(n - 1, Math.ceil((scrollTop + viewH - headH) / rowH) + overscan);
  const out: number[] = [];
  for (let i = first; i <= last; i++) out.push(i);
  return out;
}

/** Trade journal, Strategy Tester trades and the order log: an end, not included, given to slice. */
function endExcluded(n: number, scrollTop: number, viewH: number, rowH: number, overscan: number): number[] {
  const first = Math.max(0, Math.floor(scrollTop / rowH) - overscan);
  const last = Math.min(n, Math.ceil((scrollTop + viewH) / rowH) + overscan);
  return Array.from({ length: n }, (_, i) => i).slice(first, last);
}

/** Screener charts: one line above the view, the line the view ends in under it. */
function chartLines(lines: number, scrollTop: number, viewH: number, cellH: number): number[] {
  const first = Math.max(0, Math.floor(scrollTop / cellH) - 1);
  const last = Math.min(lines - 1, Math.ceil((scrollTop + viewH) / cellH));
  const out: number[] = [];
  for (let i = first; i <= last; i++) out.push(i);
  return out;
}

const COUNTS = [0, 1, 7, 40, 1000];
const VIEWS = [0, 31, 300, 400, 600, 617];
/** Scroll positions for a list `n` rows of `rowH`: the top, inside rows, on row edges, the end and past it. */
const scrolls = (n: number, rowH: number) => [0, 1, rowH - 1, rowH, rowH * 9 + 5, rowH * 20, n * rowH - 300, n * rowH, n * rowH + 500].filter((s) => s >= 0);

describe("rowRange", () => {
  it("makes the rows in view and the overscan around them", () => {
    // 600 px of rows of 32 px from row 31 (scrolled 1,000 px): rows 31 to 49 in view, 8 more each side.
    expect(rowRange({ count: 1000, rowHeight: 32, scrollTop: 1000, viewHeight: 600, overscan: 8 })).toEqual({ first: 23, end: 58 });
    // At the top, nothing above; at the end, nothing under.
    expect(rowRange({ count: 1000, rowHeight: 32, scrollTop: 0, viewHeight: 600, overscan: 8 })).toEqual({ first: 0, end: 27 });
    expect(rowRange({ count: 40, rowHeight: 32, scrollTop: 680, viewHeight: 600, overscan: 8 })).toEqual({ first: 13, end: 40 });
  });

  it("leaves the header's height out of the view and takes another overscan under it", () => {
    expect(rowRange({ count: 1000, rowHeight: 32, scrollTop: 1000, viewHeight: 600, overscan: 8, headHeight: 32 })).toEqual({ first: 23, end: 57 });
    expect(rowRange({ count: 1000, rowHeight: 32, scrollTop: 1000, viewHeight: 600, overscan: 8, overscanAfter: 9 })).toEqual({ first: 23, end: 59 });
  });

  it("makes nothing for an empty list or one scrolled past its end", () => {
    expect(rowRange({ count: 0, rowHeight: 32, scrollTop: 0, viewHeight: 600, overscan: 8 })).toEqual({ first: 0, end: 0 });
    expect(rowIndices(rowRange({ count: 5, rowHeight: 32, scrollTop: 3200, viewHeight: 600, overscan: 8 }))).toEqual([]);
  });

  it("makes the rows the tables with a last row included made", () => {
    // [row height, overscan, header]: themes companies, screener table, script screener.
    for (const [rowH, overscan, headH] of [[32, 8, 32], [41, 8, 50], [41, 8, 0]]) {
      for (const n of COUNTS) for (const viewH of VIEWS) for (const scrollTop of scrolls(n, rowH)) {
        const r = rowRange({ count: n, rowHeight: rowH, scrollTop, viewHeight: viewH, overscan, overscanAfter: overscan + 1, headHeight: headH });
        expect(rowIndices(r), `${rowH}/${headH} n=${n} view=${viewH} top=${scrollTop}`).toEqual(lastIncluded(n, scrollTop, viewH, rowH, overscan, headH));
        // The screener tables size their spacers and ask for rows from `first` and `last`.
        const first = Math.max(0, Math.floor(scrollTop / rowH) - overscan);
        const last = Math.max(first - 1, Math.min(n - 1, Math.ceil((scrollTop + viewH - headH) / rowH) + overscan));
        expect({ first: r.first, last: r.end - 1 }).toEqual({ first, last });
      }
    }
  });

  it("makes the rows the lists with an end excluded made", () => {
    // [row height, overscan]: trade journal, Strategy Tester trades, order log.
    for (const [rowH, overscan] of [[32, 10], [98, 6], [28, 10]]) {
      for (const n of COUNTS) for (const viewH of VIEWS) for (const scrollTop of scrolls(n, rowH)) {
        const r = rowRange({ count: n, rowHeight: rowH, scrollTop, viewHeight: viewH, overscan });
        expect(rowIndices(r), `${rowH} n=${n} view=${viewH} top=${scrollTop}`).toEqual(endExcluded(n, scrollTop, viewH, rowH, overscan));
        // Each row is placed from the range's first row.
        expect(r.first).toBe(Math.max(0, Math.floor(scrollTop / rowH) - overscan));
      }
    }
  });

  it("makes the lines the grid of charts made", () => {
    for (const cellH of [160, 203, 311]) {
      for (const lines of COUNTS) for (const viewH of VIEWS) for (const scrollTop of scrolls(lines, cellH)) {
        const r = rowRange({ count: lines, rowHeight: cellH, scrollTop, viewHeight: viewH, overscan: 1 });
        expect(rowIndices(r), `${cellH} lines=${lines} view=${viewH} top=${scrollTop}`).toEqual(chartLines(lines, scrollTop, viewH, cellH));
      }
    }
  });
});

describe("revealTop", () => {
  it("moves the least: a row above the view to its top, one under it to its bottom, none in view", () => {
    const at = (index: number, scrollTop: number) => revealTop({ index, rowHeight: 32, scrollTop, viewHeight: 332, headHeight: 32 });
    // 300 px of rows under the header: rows 10 to 18 whole in view when scrolled 320 px.
    expect(at(3, 320)).toBe(96);
    expect(at(10, 320)).toBeUndefined();
    expect(at(18, 320)).toBeUndefined();
    expect(at(19, 320)).toBe(340);
    expect(at(40, 320)).toBe(1012);
  });

  it("gives the scroll positions the two lists set", () => {
    // [row height, header]: themes companies, trade journal.
    for (const [rowH, headH] of [[32, 32], [32, 40]]) {
      for (const clientHeight of [0, 200, 300, 617]) for (const scrollTop of [0, 5, 320, 900]) for (let index = 0; index < 60; index++) {
        // As the lists wrote it: the scroller's scroll position after the key.
        let expected = scrollTop;
        const top = index * rowH;
        if (top < scrollTop) expected = top;
        else if (top + rowH > scrollTop + clientHeight - headH) expected = top + rowH - clientHeight + headH;
        const to = revealTop({ index, rowHeight: rowH, scrollTop, viewHeight: clientHeight, headHeight: headH });
        expect(to ?? scrollTop, `row ${index} view=${clientHeight} top=${scrollTop}`).toBe(expected);
      }
    }
  });
});
