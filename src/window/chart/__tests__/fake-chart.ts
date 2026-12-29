/*
 * A stand-in chart for tests: the part of the chart library's API the chart's code uses on a chart (panes, series,
 * price scales, the time scale, primitives), without a canvas. It keeps the library's pane rules, which the studies
 * rely on: a series added past the last pane opens one pane, a pane left without a series closes unless it is kept
 * (`setPreserveEmptyPane`), the panes below a closed pane move up. `fake` gives the tests what was asked of it.
 */
import type { IChartApi, ISeriesApi, LogicalRange, SeriesType } from "lightweight-charts";

type Options = Record<string, unknown>;

/** `patch` written over `target`, plain objects key by key (the library's option merge). */
function merge(target: Options, patch: Options): void {
  for (const [k, v] of Object.entries(patch)) {
    const cur = target[k];
    if (v !== null && typeof v === "object" && !Array.isArray(v) && cur !== null && typeof cur === "object" && !Array.isArray(cur)) merge(cur as Options, v as Options);
    else target[k] = v !== null && typeof v === "object" && !Array.isArray(v) ? { ...(v as Options) } : v;
  }
}

export class FakePriceScale {
  private opts: Options = { mode: 0, invertScale: false, autoScale: true, visible: true, scaleMargins: { top: 0.2, bottom: 0.1 } };
  options(): Options {
    return this.opts;
  }
  applyOptions(o: Options): void {
    merge(this.opts, o);
  }
  width(): number {
    return 0;
  }
}

export class FakePane {
  readonly series: FakeSeries[] = [];
  readonly primitives = new Set<unknown>();
  private preserve = false;
  private readonly scales = new Map<string, FakePriceScale>();
  /** Stands for the pane's element: the code only keeps it as a key. */
  private readonly element = {};

  constructor(private readonly chart: FakeChart) {}

  getSeries(): FakeSeries[] {
    return this.series.slice();
  }
  /** -1 once the pane is closed, as the library answers. */
  paneIndex(): number {
    return this.chart.paneList.indexOf(this);
  }
  preserveEmptyPane(): boolean {
    return this.preserve;
  }
  setPreserveEmptyPane(v: boolean): void {
    this.preserve = v;
  }
  getHTMLElement(): HTMLElement {
    return this.element as HTMLElement;
  }
  priceScale(id: string): FakePriceScale {
    let scale = this.scales.get(id);
    if (!scale) this.scales.set(id, (scale = new FakePriceScale()));
    return scale;
  }
  attachPrimitive(p: unknown): void {
    this.primitives.add(p);
  }
  detachPrimitive(p: unknown): void {
    this.primitives.delete(p);
  }
}

export class FakeSeries {
  /** Its points as last given (`setData`, then `update`). */
  points: { time: number }[] = [];
  readonly primitives = new Set<unknown>();
  pane: FakePane | null = null;
  private readonly opts: Options;

  constructor(
    private readonly chart: FakeChart,
    /** Creation rank on the chart, from 1. */
    readonly seq: number,
    readonly type: string,
    options: Options,
  ) {
    this.opts = { priceScaleId: "right", visible: true, lastValueVisible: true, priceLineVisible: true, title: "", priceFormat: { type: "price", precision: 2, minMove: 0.01 } };
    merge(this.opts, options);
  }

  setData(data: { time: number }[]): void {
    this.points = data.slice();
    this.chart.fake.setData++;
  }
  /** The library's update: the newest point is replaced, a newer one added. */
  update(p: { time: number }): void {
    const last = this.points[this.points.length - 1];
    if (last && p.time < last.time) throw new Error("update of an older point");
    if (last && p.time === last.time) this.points[this.points.length - 1] = p;
    else this.points.push(p);
    this.chart.fake.updates++;
  }
  data(): { time: number }[] {
    return this.points;
  }
  dataByIndex(i: number): { time: number } | null {
    return this.points[i] ?? null;
  }
  options(): Options {
    return this.opts;
  }
  applyOptions(o: Options): void {
    merge(this.opts, o);
  }
  seriesType(): string {
    return this.type;
  }
  /** Throws once the series is removed, as the library does. */
  getPane(): FakePane {
    if (!this.pane) throw new Error("the series is not on the chart");
    return this.pane;
  }
  priceScale(): FakePriceScale {
    return this.getPane().priceScale(String(this.opts.priceScaleId));
  }
  attachPrimitive(p: { attached?: (param: unknown) => void }): void {
    this.primitives.add(p);
    p.attached?.({ chart: this.chart, series: this, requestUpdate: () => {} });
  }
  detachPrimitive(p: { detached?: () => void }): void {
    if (this.primitives.delete(p)) p.detached?.();
  }
  moveToPane(paneIndex: number): void {
    const from = this.getPane();
    const to = this.chart.paneFor(paneIndex);
    if (to === from) return;
    from.series.splice(from.series.indexOf(this), 1);
    to.series.push(this);
    this.pane = to;
    this.chart.closeIfEmpty(from);
  }
  priceToCoordinate(): null {
    return null;
  }
  coordinateToPrice(): null {
    return null;
  }
  subscribeDataChanged(): void {}
  unsubscribeDataChanged(): void {}
}

class FakeTimeScale {
  /** Bars between the newest point and the right edge, and bars in view: what the library keeps when points come. */
  private rightOffset = 0;
  private span = 20;
  private handlers = new Set<() => void>();

  constructor(private readonly chart: FakeChart) {}

  /** Index of the newest point of any series (the library's base index), -1 without points. */
  private base(): number {
    return this.chart.times().length - 1;
  }
  getVisibleLogicalRange(): LogicalRange | null {
    const base = this.base();
    if (base < 0) return null;
    const to = base + this.rightOffset;
    return { from: to - this.span, to } as LogicalRange;
  }
  setVisibleLogicalRange(r: { from: number; to: number }): void {
    this.span = r.to - r.from;
    this.rightOffset = r.to - this.base();
    this.chart.fake.rangesSet.push({ from: r.from, to: r.to });
  }
  scrollPosition(): number {
    return this.rightOffset;
  }
  /** Times of the first and last points in view. */
  getVisibleRange(): { from: number; to: number } | null {
    const r = this.getVisibleLogicalRange();
    const times = this.chart.times();
    if (!r || !times.length) return null;
    const at = (i: number) => times[Math.min(times.length - 1, Math.max(0, i))];
    return { from: at(Math.ceil(r.from)), to: at(Math.floor(r.to)) };
  }
  timeToIndex(time: number, findNearest = false): number | null {
    const times = this.chart.times();
    const i = times.indexOf(time);
    if (i >= 0) return i;
    if (!findNearest || !times.length) return null;
    const after = times.findIndex((t) => t > time);
    return after < 0 ? times.length - 1 : after;
  }
  subscribeVisibleTimeRangeChange(h: () => void): void {
    this.handlers.add(h);
  }
  unsubscribeVisibleTimeRangeChange(h: () => void): void {
    this.handlers.delete(h);
  }
  /** Handlers listening to the visible range. */
  listeners(): number {
    return this.handlers.size;
  }
  /** The user scrolled or zoomed: the listeners are told. */
  fireVisibleRange(): void {
    for (const h of [...this.handlers]) h();
  }
}

export class FakeChart {
  readonly paneList: FakePane[] = [];
  private readonly scale = new FakeTimeScale(this);
  private seq = 0;
  private readonly opts: Options = { layout: { fontFamily: "sans-serif" }, overlayPriceScales: { scaleMargins: { top: 0.2, bottom: 0.1 } } };
  /** What the code under test asked of the chart. */
  readonly fake = {
    /** Series added and removed, panes added, swapped and closed, in order. */
    log: [] as string[],
    setData: 0,
    updates: 0,
    rangesSet: [] as { from: number; to: number }[],
    /** The time scale (its listeners, a scroll). */
    timeScale: this.scale,
  };

  constructor() {
    this.paneList.push(new FakePane(this));
  }

  /** Pane `index`, or a new last pane when there is none there (the library opens one pane at most). */
  paneFor(index: number): FakePane {
    const at = Math.min(this.paneList.length, index);
    if (at === this.paneList.length) this.paneList.push(new FakePane(this));
    return this.paneList[at];
  }
  /** The library closes a pane left without a series, unless it is kept or the only one. */
  closeIfEmpty(pane: FakePane): void {
    if (pane.preserveEmptyPane() || pane.series.length > 0 || this.paneList.length < 2) return;
    this.fake.log.push(`close pane ${pane.paneIndex()}`);
    this.paneList.splice(pane.paneIndex(), 1);
  }
  /** Times of the points of every series, in order: the bars of the time scale. */
  times(): number[] {
    const all = new Set<number>();
    for (const p of this.paneList) for (const s of p.series) for (const pt of s.points) all.add(pt.time);
    return [...all].sort((a, b) => a - b);
  }

  addSeries(definition: { type?: string }, options: Options = {}, paneIndex = 0): FakeSeries {
    return this.add(definition.type ?? "Custom", options, paneIndex);
  }
  addCustomSeries(_view: unknown, options: Options = {}, paneIndex = 0): FakeSeries {
    return this.add("Custom", options, paneIndex);
  }
  private add(type: string, options: Options, paneIndex: number): FakeSeries {
    const pane = this.paneFor(paneIndex);
    const series = new FakeSeries(this, ++this.seq, type, options);
    series.pane = pane;
    pane.series.push(series);
    this.fake.log.push(`add ${type}#${series.seq} pane ${pane.paneIndex()}`);
    return series;
  }
  removeSeries(series: FakeSeries): void {
    const pane = series.pane;
    if (!pane) throw new Error("Series not found");
    pane.series.splice(pane.series.indexOf(series), 1);
    series.pane = null;
    this.fake.log.push(`remove ${series.type}#${series.seq}`);
    this.closeIfEmpty(pane);
  }
  panes(): FakePane[] {
    return this.paneList.slice();
  }
  addPane(preserveEmptyPane = false): FakePane {
    const pane = new FakePane(this);
    pane.setPreserveEmptyPane(preserveEmptyPane);
    this.paneList.push(pane);
    this.fake.log.push(`add pane ${pane.paneIndex()}`);
    return pane;
  }
  removePane(index: number): void {
    if (this.paneList.length === 1) return;
    if (index < 0 || index >= this.paneList.length) throw new Error("Invalid pane index");
    this.fake.log.push(`remove pane ${index}`);
    this.paneList.splice(index, 1);
  }
  swapPanes(first: number, second: number): void {
    const n = this.paneList.length;
    if (first < 0 || second < 0 || first >= n || second >= n) throw new Error("Invalid pane index");
    [this.paneList[first], this.paneList[second]] = [this.paneList[second], this.paneList[first]];
    this.fake.log.push(`swap panes ${first} ${second}`);
  }
  priceScale(id: string, paneIndex = 0): FakePriceScale {
    const pane = this.paneList[paneIndex];
    if (!pane) throw new Error("Invalid pane index");
    return pane.priceScale(id);
  }
  timeScale(): FakeTimeScale {
    return this.scale;
  }
  options(): Options {
    return this.opts;
  }
  applyOptions(o: Options): void {
    merge(this.opts, o);
  }
}

/** A stand-in chart, as the chart library's type for the code under test and as itself for the test. */
export function fakeChart(): { chart: IChartApi; fake: FakeChart } {
  const fake = new FakeChart();
  return { chart: fake as unknown as IChartApi, fake };
}

/** A series of a stand-in chart as the test reads it. */
export function fakeSeries(series: ISeriesApi<SeriesType> | null): FakeSeries {
  return series as unknown as FakeSeries;
}
