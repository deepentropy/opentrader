/*
 * The developing point of control and value area of the Session volume profile
 * chart type: step lines through the bars, one bar wide per value, broken
 * where a profile ends. (The study draws them as plots; a chart type has none.)
 */
import type { IChartApi, IPrimitivePaneView, ISeriesApi, ISeriesPrimitive, Logical, SeriesAttachedParameter, SeriesType, Time } from "lightweight-charts";
import type { CanvasRenderingTarget2D } from "fancy-canvas";
import { dashOf } from "../canvas-util";

export type DevelopingLine = {
  color: string;
  width: number;
  style: number;
  /** One value per bar, NaN where there is none. */
  values: number[];
};

export class DevelopingLines implements ISeriesPrimitive<Time> {
  private chart: IChartApi | null = null;
  private series: ISeriesApi<SeriesType, Time> | null = null;
  private readonly views: IPrimitivePaneView[];

  /** `times`: chart bar times by index; `starts`: first bar of each profile. */
  constructor(private readonly lines: DevelopingLine[], private readonly times: number[], private readonly starts: ReadonlySet<number>) {
    this.views = [{ zOrder: () => "normal", renderer: () => ({ draw: (target) => this.paint(target) }) }];
  }

  attached(param: SeriesAttachedParameter<Time, SeriesType>): void {
    this.chart = param.chart as IChartApi;
    this.series = param.series as ISeriesApi<SeriesType, Time>;
    param.requestUpdate();
  }

  detached(): void {
    this.chart = null;
    this.series = null;
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }

  private paint(target: CanvasRenderingTarget2D): void {
    const { chart, series } = this;
    if (!chart || !series) return;
    const ts = chart.timeScale();
    const a = ts.logicalToCoordinate(0 as Logical);
    const b = ts.logicalToCoordinate(1 as Logical);
    const half = a !== null && b !== null ? Math.abs(b - a) / 2 : 3;
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      for (const line of this.lines) {
        ctx.strokeStyle = line.color;
        ctx.lineWidth = line.width;
        ctx.setLineDash(dashOf(line.style));
        ctx.beginPath();
        let open = false;
        for (let i = 0; i < line.values.length; i++) {
          if (Number.isNaN(line.values[i]) || this.starts.has(i)) open = false;
          if (Number.isNaN(line.values[i])) continue;
          const x = ts.timeToCoordinate(this.times[i] as unknown as Time);
          const y = series.priceToCoordinate(line.values[i]);
          if (x === null || y === null || x < -half || x > mediaSize.width + half) {
            open = false;
            continue;
          }
          if (open) ctx.lineTo(x - half, y);
          else ctx.moveTo(x - half, y);
          ctx.lineTo(x + half, y);
          open = true;
        }
        ctx.stroke();
      }
      ctx.setLineDash([]);
    });
  }
}
