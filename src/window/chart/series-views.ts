/*
 * Custom-series renderers for styles the library cannot draw natively:
 *
 *   • GradientLinePaneView — Line / Line with markers / Step line with the
 *     "Gradient" colour type: one vertical linear gradient over the pane
 *     height, start colour at the top and end colour at the bottom. Markers
 *     (with-markers style) are filled circles of radius lineWidth + 2, drawn
 *     only while 2 · radius < bar spacing.
 *   • RangedLinePaneView — the price line of a TPO chart: a Line whose scale
 *     fits the bars' high and low, so the profiles drawn over it are in view.
 *   • RangePaneView — a Session volume profile chart: nothing is drawn (the
 *     profiles are, view/profile-type.ts); the bars give the scale its range,
 *     the last price its label and the crosshair its price.
 *   • ColumnPaneView — Columns: a column per bar from the value down to the
 *     BOTTOM of the pane (histogram base = pane height), so
 *     the price scale fits the values only (the library histogram would pull
 *     the scale down to its base price).
 */
import type {
  CustomSeriesPricePlotValues,
  ICustomSeriesPaneRenderer,
  ICustomSeriesPaneView,
  PaneRendererCustomData,
  PriceToCoordinateConverter,
  Time,
} from "lightweight-charts";
import { customSeriesDefaultOptions, type CustomSeriesOptions } from "lightweight-charts";
import { dashFor, withMedia, type DrawTarget } from "./canvas-util";
import { visibleBars } from "./custom-series";


export type ValueItem = { time: Time; value: number };

export type GradientLineStyle = {
  start: string;
  end: string;
  width: number;
  style: number;
  step: boolean;
  markers: boolean;
};

export class GradientLinePaneView implements ICustomSeriesPaneView<Time, ValueItem, CustomSeriesOptions> {
  private data: PaneRendererCustomData<Time, ValueItem> | null = null;
  constructor(private st: GradientLineStyle) {}
  priceValueBuilder(item: ValueItem): CustomSeriesPricePlotValues {
    return [item.value];
  }
  isWhitespace(d: ValueItem | { time: Time }): d is { time: Time } {
    return !("value" in d);
  }
  renderer(): ICustomSeriesPaneRenderer {
    return {
      draw: (target: DrawTarget, ptc: PriceToCoordinateConverter) => {
        const data = this.data;
        if (!data || !data.bars.length) return;
        const st = this.st;
        withMedia(target, ({ context: ctx, mediaSize }) => {
          const g = ctx.createLinearGradient(0, 0, 0, mediaSize.height);
          g.addColorStop(0, st.start);
          g.addColorStop(1, st.end);
          const pts: { x: number; y: number }[] = [];
          const vis = visibleBars(data);
          if (!vis) return;
          // A neighbour each side, placed from its index (the library only
          // places the visible bars), so the line reaches the pane edges.
          for (let i = Math.max(0, vis.from - 1); i < Math.min(data.bars.length, vis.to + 1); i++) {
            const y = ptc(data.bars[i].originalData.value);
            if (y != null) pts.push({ x: vis.xOf(i), y });
          }
          if (!pts.length) return;
          ctx.beginPath();
          ctx.moveTo(pts[0].x, pts[0].y);
          for (let i = 1; i < pts.length; i++) {
            if (st.step) ctx.lineTo(pts[i].x, pts[i - 1].y);
            ctx.lineTo(pts[i].x, pts[i].y);
          }
          ctx.strokeStyle = g;
          ctx.lineWidth = st.width;
          ctx.lineJoin = "round";
          ctx.setLineDash(dashFor(st.style, st.width));
          ctx.stroke();
          ctx.setLineDash([]);
          const r = st.width + 2;
          if (st.markers && 2 * r < data.barSpacing) {
            ctx.fillStyle = g;
            ctx.beginPath();
            for (const p of pts) {
              ctx.moveTo(p.x + r, p.y);
              ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
            }
            ctx.fill();
          }
        });
      },
      update: (data: PaneRendererCustomData<Time, ValueItem>) => {
        this.data = data;
      },
    } as ICustomSeriesPaneRenderer & { update: (d: PaneRendererCustomData<Time, ValueItem>) => void };
  }
  update(data: PaneRendererCustomData<Time, ValueItem>): void {
    this.data = data;
  }
  defaultOptions(): CustomSeriesOptions {
    return customSeriesDefaultOptions;
  }
}

/** A bar's range around its value; `color`: the library's colour of the item (price label and line). */
export type RangedItem = ValueItem & { high: number; low: number; color?: string };

export class RangedLinePaneView extends GradientLinePaneView {
  constructor(line: { color: string; width: number; style: number }) {
    super({ start: line.color, end: line.color, width: line.width, style: line.style, step: false, markers: false });
  }
  priceValueBuilder(item: ValueItem): CustomSeriesPricePlotValues {
    const { low, high, value } = item as RangedItem;
    return [low, high, value];
  }
}

export class RangePaneView implements ICustomSeriesPaneView<Time, RangedItem, CustomSeriesOptions> {
  priceValueBuilder(item: RangedItem): CustomSeriesPricePlotValues {
    return [item.low, item.high, item.value];
  }
  isWhitespace(d: RangedItem | { time: Time }): d is { time: Time } {
    return !("value" in d);
  }
  renderer(): ICustomSeriesPaneRenderer {
    return { draw: () => {} };
  }
  update(): void {}
  defaultOptions(): CustomSeriesOptions {
    return customSeriesDefaultOptions;
  }
}

/** `fill`, not `color`: the library reserves `color` on custom data. */
export type ColumnItem = { time: Time; value: number; fill: string };

export class ColumnPaneView implements ICustomSeriesPaneView<Time, ColumnItem, CustomSeriesOptions> {
  private data: PaneRendererCustomData<Time, ColumnItem> | null = null;
  priceValueBuilder(item: ColumnItem): CustomSeriesPricePlotValues {
    return [item.value];
  }
  isWhitespace(d: ColumnItem | { time: Time }): d is { time: Time } {
    return !("value" in d);
  }
  renderer(): ICustomSeriesPaneRenderer {
    return {
      draw: (target: DrawTarget, ptc: PriceToCoordinateConverter) => {
        const data = this.data;
        if (!data || !data.bars.length) return;
        withMedia(target, ({ context: ctx, mediaSize }) => {
          // Library histogram geometry: the bar slot minus a 1 px gap once the
          // spacing allows it.
          const w = Math.max(1, data.barSpacing >= 3 ? data.barSpacing - 1 : data.barSpacing);
          const vis = visibleBars(data);
          if (!vis) return;
          for (let i = vis.from; i < vis.to; i++) {
            const bar = data.bars[i];
            const y = ptc(bar.originalData.value);
            if (y == null) continue;
            ctx.fillStyle = bar.originalData.fill;
            const left = Math.round(vis.xOf(i) - w / 2);
            ctx.fillRect(left, Math.round(y), Math.max(1, Math.round(w)), mediaSize.height - Math.round(y));
          }
        });
      },
      update: (data: PaneRendererCustomData<Time, ColumnItem>) => {
        this.data = data;
      },
    } as ICustomSeriesPaneRenderer & { update: (d: PaneRendererCustomData<Time, ColumnItem>) => void };
  }
  update(data: PaneRendererCustomData<Time, ColumnItem>): void {
    this.data = data;
  }
  defaultOptions(): CustomSeriesOptions {
    return customSeriesDefaultOptions;
  }
}
