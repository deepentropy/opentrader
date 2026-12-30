/*
 * Chart "Settings" (series-properties) dialog — data model: dialog rows,
 * option lists and factory defaults.
 *
 * Rows carry a stable `id` (default: the label) — drafts are keyed by it, so
 * inserting a row no longer invalidates saved settings (see chart-settings).
 *
 * 7 sidebar tabs (data-qa-id) with their exact FontIcon svgs, one `FormItem[]`
 * per tab, plus one `style.<group>` form per chart type: the Symbol tab shows
 * the form of the pane's chart type above its own "Data modification" rows.
 */
import type { ChartTypeId } from "../window/chart/chart-types";
import type { TpoSummaryRow } from "../window/chart/profiles/chart-profile";
import { TIMEZONES } from "./timezones";

/** The name of the tab's icon (src/assets/icons). */
export type SettingsTabIcon = string;
export type SettingsTab = { id: string; label: string; icon: SettingsTabIcon };

export const SETTINGS_TABS: SettingsTab[] = [
  { id: "symbol", label: "Symbol", icon: "header-candles" },
  { id: "legend", label: "Status line", icon: "ui-settings-tab-legend-28" },
  { id: "scales", label: "Scales and lines", icon: "ui-settings-tab-scales-28" },
  { id: "canvas", label: "Canvas", icon: "ui-settings-tab-canvas-28" },
  { id: "trading", label: "Trading", icon: "ui-settings-tab-trading-28" },
  { id: "alerts", label: "Alerts", icon: "ui-settings-tab-alerts-28" },
  { id: "events", label: "Events", icon: "ui-settings-tab-events-28" },
];

export const DEFAULT_SETTINGS_TAB = 'symbol';

/** Factory up/down colours (candles, bars, renko…). */
export const CANDLE_COLORS = { up: "#089981", down: "#F23645" };
const UP = CANDLE_COLORS.up;
const DOWN = CANDLE_COLORS.down;
/** Factory projection colours (renko / line break / kagi / P&F / range) of
 *  the dark standard theme; the light theme uses LIGHT_PROJECTION_COLORS. */
export const PROJECTION_COLORS = { up: "#336854", down: "#7F323F" };
export const LIGHT_PROJECTION_COLORS = { up: "#A9DCC3", down: "#F5A6AE" };
const UP_PROJ = PROJECTION_COLORS.up;
const DOWN_PROJ = PROJECTION_COLORS.down;

/* ── Control / row model ────────────────────────────────────────────────────
 * Controls map to property-definition renderers:
 *   select      — select (menu of options).
 *   multicheck  — check-list select ("Value, line" / "Hidden").
 *   color       — `color-select`: 34×34 box, palette popup (+ Opacity unless
 *                 `noOpacity`). With `width` and/or `style` it becomes the
 *                 75×34 combined button (`color-with-thickness-select` /
 *                 line-style variant): swatch + line preview, the popup adds
 *                 Thickness (1–4) / Line style sections. `color: ""` = the
 *                 automatic colour (red/teal placeholder swatch).
 *   colorPair   — two `color-select` boxes (up / down, fill / border…).
 *   lineColor   — line colour with a Solid/Gradient type select
 *                 (line-family chart types).
 *   input       — text/number field; `num` makes it a number input
 *                 (100×34 with spin buttons), `unit` sits outside.
 *   slider      — Transparency slider (value = transparency 0–100).
 * Line style enum everywhere: 0 solid, 1 dashed, 2 dotted (menu order). */
export type Control =
  | { c: 'select'; value: string; options: string[]; disabled?: boolean; data?: boolean }
  | { c: 'color'; color: string; noOpacity?: boolean; width?: number; style?: number }
  | { c: 'colorPair'; up: string; down: string; noOpacity?: boolean }
  | { c: 'lineColor'; type: 'Solid' | 'Gradient'; color: string; start: string; end: string; width: number; style: number }
  | { c: 'input'; value: string; unit?: string; disabled?: boolean; num?: { min: number; max: number; step: number; int?: boolean } }
  | { c: 'slider'; value: number }
  | { c: 'multicheck'; options: string[]; on: string[] };

/** Show a row only while another row's select (same form) has one of `values`,
 *  and, with `checked`, while a row's check box is in state `on`. */
export type VisibleWhen = { id: string; values: string[]; checked?: { id: string; on: boolean } };

export type FormRow = {
  /** Stable draft key (default: the label). Required when label is null. */
  id?: string;
  /** Row label (null = a continuation row with only controls). */
  label?: string | null;
  /** Leading checkbox (before the label). */
  cb?: boolean;
  checked?: boolean;
  /** Nest under the previous row (26 px offset). */
  indent?: boolean;
  /** "Grouped" cell: 4 px cell padding (42 px row), e.g. Events rows. */
  grouped?: boolean;
  /** Child row of a checkable set / continuation row (margin-top −8 px):
   *  sits 42 px under its parent. */
  child?: boolean;
  /** Trailing (?) help icon after the label. A string is its hover text;
   *  `true` is an icon without hover text (Positions and orders, Execution
   *  marks). */
  help?: boolean | string;
  /** Trailing (i) info icon after the label; a string is its hover text. */
  info?: boolean | string;
  /** Feature card the (i) icon opens on click (picture, title, text). */
  card?: { title: string; text: string; art: 'positions' | 'executions' };
  /** Muted helper line rendered under the label. */
  desc?: string;
  /** Right-aligned controls, in order. */
  controls?: Control[];
  visibleWhen?: VisibleWhen;
  /** Checkable-set child: disabled while this row (same form) is unchecked. */
  parent?: string;
  /** Symbol events row: shown only on stocks, funds and depositary receipts. */
  symbolEvents?: boolean;
  /** Shown only while the focused chart's broker takes exit levels (#330). */
  exitLevels?: boolean;
  /** Shown only while the chart's symbol has ticks on an interval of 1D or lower (footprint tick calculation). */
  ticksOnly?: boolean;
  /** Shown only while the TPO period is one day (its profiles then follow the sessions). */
  oneDayPeriod?: boolean;
  /** Shown disabled (greyed, not editable): no ported surface (e.g. Trading). */
  inert?: boolean;
  /** Stored chart setting with no dialog row (set from a chart menu). */
  hidden?: boolean;
};

export type FormItem =
  | { kind: 'section'; text: string }
  /** Group separator without a title (16 px). */
  | { kind: 'gap' }
  | ({ kind: 'row' } & FormRow);

const section = (text: string): FormItem => ({ kind: 'section', text });
const gap = (): FormItem => ({ kind: 'gap' });
const row = (r: FormRow): FormItem => ({ kind: 'row', ...r });

export const rowIdOf = (r: FormRow): string => r.id ?? r.label ?? '';

/* ── Option catalogs ───────────────────────────────────────────────────── */
export const PRECISION_OPTIONS = [
  "Default", "Integer",
  "1 decimal", "2 decimals", "3 decimals", "4 decimals", "5 decimals", "6 decimals",
  "7 decimals", "8 decimals", "9 decimals", "10 decimals", "11 decimals", "12 decimals",
  "13 decimals", "14 decimals", "15 decimals",
  "1/2", "1/4", "1/8", "1/16", "1/32", "1/64", "1/128", "1/320",
];
const VISIBILITY_OPTIONS = ["Visible on mouse over", "Always visible", "Always invisible"];
const DATE_FORMAT = [
  "Mon Q3 '97", "Mon Q3 1997", "Mon 29 Sep '97", "Mon Sep '97", "Mon Sep 29, 1997",
  "Mon Sep 1997", "Mon Sep 29", "Mon 29 Sep", "Mon 1997-09-29", "Mon 97-09-29",
  "Mon 97/09/29", "Mon 1997/09/29", "Mon 29-09-1997", "Mon 29-09-97", "Mon 29/09/97",
  "Mon 29/09/1997", "Mon 09/29/97", "Mon 09/29/1997",
];
const FONT_SIZES = ["8", "10", "11", "12", "14", "16", "18", "20", "22", "24", "28", "32", "40"];
/** Sounds of order executions (reference app order; factory: Alarm Clock). */
export const ORDER_SOUNDS = ['Thin', '3 Notes Reverb', 'Alarm Clock', 'Beep-beep', 'Calling', 'Chirpy', 'Fault', 'Hand Bell'];
/** Profit and loss value of positions / brackets. */
export const PL_DISPLAY_OPTIONS = ['Money', 'Ticks', '%'];
/** Base price sources, in menu order. */
export const PRICE_SOURCES = ["Open", "High", "Low", "Close", "(H + L)/2", "(H + L + C)/3", "(O + H + L + C)/4"];
const BOX_METHOD_OPTIONS = ["ATR", "Traditional", "Percentage LTP"];
/** Session select: Regular / Extended. A "24 hours" option would need
 *  overnight (Blue Ocean) bars, which the market data does not carry — the
 *  same two sessions as the bottom-bar session menu. */
export const SESSION_OPTIONS = ["Regular", "Extended"];
/** Timezone menu (UTC, Exchange, then the offset-prefixed zones). */
const TIMEZONE_OPTIONS = TIMEZONES.map((t) => t.label);

/* ── Per-chart-type style forms (+ factory defaults) ───────────────────── */

/** Style-form key of each OT chart type. */
export type StyleGroup =
  | 'bar' | 'candle' | 'volCandles' | 'hollowCandle' | 'ha'
  | 'line' | 'lineWithMarkers' | 'stepline'
  | 'area' | 'hlcArea' | 'baseline' | 'column' | 'hilo'
  | 'renko' | 'pb' | 'kagi' | 'pnf' | 'range'
  | 'volFootprint' | 'tpo' | 'svp';

export const styleGroupOf = (t: ChartTypeId): StyleGroup => t as StyleGroup;

/** Chart-style names — the Symbol tab's
 *  first section title. */
export const STYLE_TITLES: Record<StyleGroup, string> = {
  bar: 'Bars', candle: 'Candles', volCandles: 'Volume candles', hollowCandle: 'Hollow candles', ha: 'Heikin Ashi',
  line: 'Line', lineWithMarkers: 'Line with markers', stepline: 'Step line',
  area: 'Area', hlcArea: 'HLC area', baseline: 'Baseline', column: 'Columns', hilo: 'High-low',
  renko: 'Renko', pb: 'Line break', kagi: 'Kagi', pnf: 'Point & figure', range: 'Range',
  volFootprint: 'Volume footprint', tpo: 'Time price opportunity', svp: 'Session volume profile',
};

const prevCloseRow = (checked = false) => row({ cb: true, checked, label: 'Color bars based on previous close' });
const candleRows = (): FormItem[] => [
  row({ cb: true, checked: true, label: 'Body', controls: [{ c: 'colorPair', up: UP, down: DOWN }] }),
  row({ cb: true, checked: true, label: 'Borders', controls: [{ c: 'colorPair', up: UP, down: DOWN }] }),
  row({ cb: true, checked: true, label: 'Wick', controls: [{ c: 'colorPair', up: UP, down: DOWN }] }),
];
const lineRows = (): FormItem[] => [
  row({ label: 'Price source', controls: [{ c: 'select', value: 'Close', options: PRICE_SOURCES }] }),
  row({ label: 'Line', controls: [{ c: 'lineColor', type: 'Gradient', color: '#2962FF', start: '#D500F9', end: '#00BCE5', width: 2, style: 0 }] }),
];
/** Up / Down / Projection rows: fill + border pairs (renko, line break) or
 *  single colours (kagi, P&F, range bars). */
const barSetRows = (border: boolean): FormItem[] => border
  ? [
      row({ label: 'Up bars', controls: [{ c: 'colorPair', up: UP, down: UP }] }),
      row({ label: 'Down bars', controls: [{ c: 'colorPair', up: DOWN, down: DOWN }] }),
      row({ label: 'Projection up bars', controls: [{ c: 'colorPair', up: UP_PROJ, down: UP_PROJ }] }),
      row({ label: 'Projection down bars', controls: [{ c: 'colorPair', up: DOWN_PROJ, down: DOWN_PROJ }] }),
    ]
  : [
      row({ label: 'Up bars', controls: [{ c: 'color', color: UP }] }),
      row({ label: 'Down bars', controls: [{ c: 'color', color: DOWN }] }),
      row({ label: 'Projection up bars', controls: [{ c: 'color', color: UP_PROJ }] }),
      row({ label: 'Projection down bars', controls: [{ c: 'color', color: DOWN_PROJ }] }),
    ];
const num = (value: number | string, min: number, max: number, step = 1, int = false, unit?: string): Control =>
  ({ c: 'input', value: String(value), unit, num: { min, max, step, int } });
/** Box-size inputs (chart-style study inputs).
 *  The method select is labelled "Box size assignment method" for every type,
 *  each size field visible only for its method. */
const boxInputs = (sizeLabel: 'Box size' | 'Reversal amount', sizeDefault: number): FormItem[] => [
  row({ id: 'Style', label: 'Box size assignment method', controls: [{ c: 'select', value: 'ATR', options: BOX_METHOD_OPTIONS }] }),
  row({ label: sizeLabel, controls: [num(sizeDefault, 0.000001, 1e9, 0.01)], visibleWhen: { id: 'Style', values: ['Traditional'] } }),
  row({ label: 'ATR length', controls: [num(14, 1, 100, 1, true)], visibleWhen: { id: 'Style', values: ['ATR'] } }),
  row({ label: 'Percentage', controls: [num(1, 0, 100, 0.01, false, '%')], visibleWhen: { id: 'Style', values: ['Percentage LTP'] } }),
];

/** Volume footprint colours of the dark standard theme; the light theme's in
 *  LIGHT_FOOTPRINT_COLORS. A gradient has four colours, from the least volume
 *  to the most. */
export const FOOTPRINT_COLORS = {
  sellGradient: ['#331F20', '#991F29', '#CC2F3C', '#F7525F'],
  buyGradient: ['#082621', '#004D40', '#06806B', '#22AB94'],
  totalGradient: ['#142E61', '#143EB2', '#1E53E5', '#3179F5'],
  sell: '#991F29', buy: '#004D40', total: '#143EB2', poc: '#DBDBDB',
};
export const LIGHT_FOOTPRINT_COLORS: typeof FOOTPRINT_COLORS = {
  sellGradient: ['#FAA1A4', '#F7525F', '#CC2F3C', '#802028'],
  buyGradient: ['#70CCBD', '#22AB94', '#06806B', '#004D40'],
  totalGradient: ['#90BFF9', '#3179F5', '#1E53E5', '#143EB2'],
  sell: '#F7525F', buy: '#22AB94', total: '#3179F5', poc: '#000000',
};
/** Footprint types whose cells show buys and sells apart. */
const FOOTPRINT_SIDED = ['Buy and sell', 'Ladder', 'Delta'];
/** Rows of the footprint's summary table, with their factory state. */
export const FOOTPRINT_TABLE_ROWS: { id: string; label: string; on: boolean }[] = [
  { id: 'volume', label: 'Volume', on: true },
  { id: 'volumeChange', label: 'Volume change, %', on: false },
  { id: 'buy', label: 'Buy volume', on: false },
  { id: 'buyPct', label: 'Buy volume, %', on: false },
  { id: 'sell', label: 'Sell volume', on: false },
  { id: 'sellPct', label: 'Sell volume, %', on: false },
  { id: 'delta', label: 'Delta', on: true },
  { id: 'deltaPct', label: 'Delta, %', on: false },
  { id: 'minDelta', label: 'Min delta', on: false },
  { id: 'maxDelta', label: 'Max delta', on: false },
  { id: 'sessionCvd', label: 'Session CVD', on: true },
  { id: 'poc', label: 'POC', on: true },
  { id: 'hlRange', label: 'HL range', on: false },
];
export const footprintTableRowId = (id: string) => `Table ${id}`;
const colors = (list: string[]): Control[] => list.map((color) => ({ c: 'color', color }));
const gradientOn = (on: boolean) => ({ id: 'Apply gradient to background', on });
function footprintRows(): FormItem[] {
  const c = FOOTPRINT_COLORS;
  return [
    section('Candles'),
    prevCloseRow(),
    ...candleRows(),
    section('Volume footprint'),
    // Shown while the symbol has ticks and the interval is 1D or lower.
    row({
      cb: true, checked: false, label: 'Tick-based calculation', ticksOnly: true,
      info: 'Recalculates the latest footprints using tick data. This improves the classification of volume as buys and sells. Available on intervals of 1D and lower.',
    }),
    row({ id: 'Row size', label: 'Row size', controls: [{ c: 'select', value: 'Auto (ATR)', options: ['Auto (ATR)', 'Manual'] }] }),
    row({ label: 'ATR length', controls: [num(14, 1, 100, 1, true)], visibleWhen: { id: 'Row size', values: ['Auto (ATR)'] } }),
    row({ label: 'Ticks per row', controls: [num(100, 1, 1e6, 1, true)], visibleWhen: { id: 'Row size', values: ['Manual'] } }),
    row({ label: 'Display', controls: [{ c: 'select', value: 'Cluster', options: ['Cluster', 'Profile'] }] }),
    row({ label: 'Type', controls: [{ c: 'select', value: 'Buy and sell', options: ['Buy and sell', 'Delta', 'Total', 'Ladder'] }] }),
    row({
      cb: true, checked: true, label: 'Apply gradient to background',
      info: 'If enabled, the individual squares within a footprint chart will be colored according to how volume of the current price level relates to footprint volume range:\n1st when ratio <= 25%\n2nd when 25% < ratio <= 50%\n3rd when 50% < ratio <= 75%\n4th when ratio > 75%',
    }),
    row({ id: 'Sell background gradient', label: 'Sell background', controls: colors(c.sellGradient), visibleWhen: { id: 'Type', values: FOOTPRINT_SIDED, checked: gradientOn(true) } }),
    row({ id: 'Buy background gradient', label: 'Buy background', controls: colors(c.buyGradient), visibleWhen: { id: 'Type', values: FOOTPRINT_SIDED, checked: gradientOn(true) } }),
    row({ id: 'Background gradient', label: 'Background', controls: colors(c.totalGradient), visibleWhen: { id: 'Type', values: ['Total'], checked: gradientOn(true) } }),
    row({ id: 'Sell background', label: 'Sell background', controls: [{ c: 'color', color: c.sell }], visibleWhen: { id: 'Type', values: FOOTPRINT_SIDED, checked: gradientOn(false) } }),
    row({ id: 'Buy background', label: 'Buy background', controls: [{ c: 'color', color: c.buy }], visibleWhen: { id: 'Type', values: FOOTPRINT_SIDED, checked: gradientOn(false) } }),
    row({ id: 'Background', label: 'Background', controls: [{ c: 'color', color: c.total }], visibleWhen: { id: 'Type', values: ['Total'], checked: gradientOn(false) } }),
    row({ cb: true, checked: false, label: 'Unfinished auction', controls: [{ c: 'color', color: '#D500F9', noOpacity: true }, { c: 'color', color: '#00E5FF', noOpacity: true }] }),
    row({ cb: true, checked: true, label: 'Value area', controls: [num(70, 0, 100, 1, true, '%')] }),
    section('Labels'),
    row({ cb: true, checked: true, label: 'POC', controls: [{ c: 'color', color: c.poc }] }),
    row({ cb: true, checked: true, label: 'Show summary info', controls: [{ c: 'select', value: 'Info box', options: ['Info box', 'Table'] }] }),
    ...FOOTPRINT_TABLE_ROWS.map((t) => row({
      id: footprintTableRowId(t.id), cb: true, checked: t.on, label: t.label, indent: true, child: true,
      visibleWhen: { id: 'Show summary info', values: ['Table'], checked: { id: 'Show summary info', on: true } },
    })),
    section('Imbalance'),
    row({ label: 'Imbalance', controls: [num(300, 0, 1e6, 1, true, '%')] }),
    row({ cb: true, checked: true, label: 'Highlighting', controls: [{ c: 'color', color: '#089981', noOpacity: true }, { c: 'color', color: '#F23645', noOpacity: true }] }),
    row({ cb: true, checked: false, label: 'Stacked levels', controls: [num(3, 0, 1000, 1, true)] }),
    row({ label: 'Minimal volume', controls: [num(0, 0, 1e12, 0.1)] }),
    row({ cb: true, checked: false, label: 'Ignore zeros', info: 'Levels with volume = 0 are not taken into account when calculating imbalances.' }),
  ];
}

/** Rows of the TPO chart's summary table, with their factory state. */
export const TPO_SUMMARY_ROWS: { id: TpoSummaryRow; label: string; on: boolean }[] = [
  { id: 'hlRange', label: 'HL range', on: false },
  { id: 'vaRange', label: 'VA range', on: false },
  { id: 'vah', label: 'VAH', on: true },
  { id: 'val', label: 'VAL', on: true },
  { id: 'poc', label: 'POC', on: true },
  { id: 'volume', label: 'Total volume', on: false },
  { id: 'total', label: 'Total TPO', on: false },
  { id: 'above', label: 'TPO above POC', on: false },
  { id: 'below', label: 'TPO below POC', on: false },
  { id: 'rotation', label: 'Rotation factor', on: false },
  { id: 'ibHigh', label: 'IB high', on: true },
  { id: 'ibLow', label: 'IB low', on: true },
  { id: 'ibRange', label: 'IB range', on: true },
];
/** Text colour of the profile lines and labels in the standard themes, and the colour of poor highs and lows. */
export const PROFILE_COLORS = { text: '#DBDBDB', poor: '#7C4DFF' };
export const LIGHT_PROFILE_COLORS: typeof PROFILE_COLORS = { text: '#0F0F0F', poor: '#6200EA' };
/** Settings of the TPO chart (four groups, no chart-type title): the inputs and style of the study it draws. */
function tpoRows(): FormItem[] {
  const extend: Control = { c: 'select', value: "Don't extend", options: ["Don't extend", 'Extend'] };
  /** A level: shown, extended to the right, its colour. */
  const level = (id: string, label: string, checked: boolean, color: Control) =>
    row({ id, label, cb: true, checked, controls: [extend, color] });
  const text = (width?: number, style?: number): Control => ({ c: 'color', color: PROFILE_COLORS.text, width, style });
  const poor: Control = { c: 'color', color: PROFILE_COLORS.poor };
  return [
    section('Line'),
    row({ label: 'Price source', controls: [{ c: 'select', value: 'Close', options: PRICE_SOURCES }] }),
    row({ label: 'Line', controls: [{ c: 'color', color: '#2962FF', width: 2, style: 0 }] }),
    section('Time price opportunity'),
    row({ label: 'Period', controls: [num(1, 1, 1e6, 1, true), { c: 'select', value: 'Day', options: ['Day', 'Week', 'Month'] }] }),
    row({
      label: 'Sessions', oneDayPeriod: true,
      controls: [{ c: 'select', value: 'All', options: ['All', 'Each (pre-market, market, post-market)', 'Pre-market only', 'Market only', 'Post-market only', 'Custom'] }],
      info: 'Which part of each day makes a profile: All = one profile per day, Each = one per session (pre-market, market, post-market), Custom = the period set below; the other choices keep one session only.',
    }),
    row({ id: 'Custom session', label: null, child: true, oneDayPeriod: true, controls: [{ c: 'input', value: '0930-1600' }], visibleWhen: { id: 'Sessions', values: ['Custom'] } }),
    row({ label: 'Block Size', controls: [{ c: 'select', value: '30m', options: ['5m', '10m', '15m', '30m', '1h', '2h', '4h'] }] }),
    row({ label: 'Row size', controls: [{ c: 'select', value: 'Auto', options: ['Auto', 'Manual'] }] }),
    row({ label: 'Ticks per row', controls: [num(100, 1, 1e6, 1, true)], visibleWhen: { id: 'Row size', values: ['Manual'] } }),
    row({ label: 'Value area', controls: [num(70, 0, 100, 1, true, '%')] }),
    row({ label: 'Gradient colors', controls: colors(['#E91E63', '#00C853', '#00BCD4', '#651FFF']) }),
    row({ cb: true, checked: true, label: 'Blocks' }),
    row({ cb: true, checked: true, label: 'Letters' }),
    row({ label: 'Opacity outside VA', controls: [{ c: 'slider', value: 30 }] }),
    row({ cb: true, checked: false, label: 'Expand blocks', controls: [{ c: 'select', value: 'All', options: ['All', 'Last profile'] }] }),
    row({
      cb: true, checked: false, label: 'Show summary info',
      controls: [{ c: 'multicheck', options: TPO_SUMMARY_ROWS.map((r) => r.label), on: TPO_SUMMARY_ROWS.filter((r) => r.on).map((r) => r.label) }],
    }),
    section('Lines and labels'),
    level('POC', 'POC', true, text()),
    level('Poor high', 'Poor high', false, poor),
    level('Poor low', 'Poor low', false, poor),
    level('Single prints', 'Single prints', false, { c: 'color', color: 'rgba(224, 64, 251, 0.15)' }),
    level('VAH', 'VAH', true, text()),
    level('VAL', 'VAL', true, text()),
    row({ cb: true, checked: false, label: 'TPO Midpoint' }),
    row({ cb: true, checked: false, label: 'Open' }),
    row({ cb: true, checked: false, label: 'Close' }),
    row({ cb: true, checked: true, label: 'Initial Balance Range', controls: [num(2, 1, 1000, 1, true)] }),
    section('Volume Profile'),
    row({ cb: true, checked: true, label: 'Show volume profile' }),
    row({ cb: true, checked: false, label: 'Values', controls: [text()] }),
    level('Volume VAH', 'VAH', false, text(2, 0)),
    level('Volume VAL', 'VAL', false, text(2, 0)),
    level('Volume POC', 'POC', false, text(2, 0)),
    row({ label: 'Volume', controls: [{ c: 'color', color: 'rgba(38, 198, 218, 0.5)' }] }),
    row({ id: 'Volume value area', label: 'Value area', controls: [{ c: 'color', color: 'rgba(38, 198, 218, 0.75)' }] }),
    row({ label: 'Placement', controls: [{ c: 'select', value: 'Left', options: ['Left', 'Right'] }] }),
    // Splits and merges of the profiles (block context menu), by symbol and period settings.
    row({ id: 'mergePoints', hidden: true, controls: [{ c: 'input', value: '{}' }] }),
  ];
}

export const STYLE_FORMS: Record<StyleGroup, FormItem[]> = {
  bar: [
    prevCloseRow(),
    row({ cb: true, checked: false, label: 'HLC bars' }),
    row({ label: 'Up color', controls: [{ c: 'color', color: UP }] }),
    row({ label: 'Down color', controls: [{ c: 'color', color: DOWN }] }),
    row({ cb: true, checked: true, label: 'Thin bars' }),
  ],
  candle: [prevCloseRow(), ...candleRows()],
  volCandles: [prevCloseRow(), ...candleRows()],
  hollowCandle: candleRows(),
  ha: [
    row({ cb: true, checked: false, label: 'Real prices on price scale (instead of Heikin-Ashi price)' }),
    prevCloseRow(),
    ...candleRows(),
  ],
  line: lineRows(),
  lineWithMarkers: lineRows(),
  stepline: lineRows(),
  area: [
    row({ label: 'Price source', controls: [{ c: 'select', value: 'Close', options: PRICE_SOURCES }] }),
    row({ label: 'Line', controls: [{ c: 'color', color: '#2962FF', width: 2, style: 0 }] }),
    // Area fill color1 / color2 (top / bottom), both at `transparency`.
    row({ label: 'Fill', controls: [{ c: 'colorPair', up: 'rgba(41, 98, 255, 0.28)', down: 'rgba(41, 98, 255, 0)' }] }),
  ],
  hlcArea: [
    row({ cb: true, checked: true, label: 'High line', controls: [{ c: 'color', color: '#00BCD4', width: 2 }] }),
    row({ cb: true, checked: true, label: 'Low line', controls: [{ c: 'color', color: '#E91E63', width: 2 }] }),
    row({ label: 'Close line', controls: [{ c: 'color', color: '#2962FF', width: 2 }] }),
    row({ label: 'Fill', controls: [{ c: 'colorPair', up: 'rgba(0, 188, 212, 0.25)', down: 'rgba(233, 30, 99, 0.25)' }] }),
  ],
  baseline: [
    row({ label: 'Price source', controls: [{ c: 'select', value: 'Close', options: PRICE_SOURCES }] }),
    row({ label: 'Top line', controls: [{ c: 'color', color: UP, width: 2, style: 0 }] }),
    row({ label: 'Bottom line', controls: [{ c: 'color', color: DOWN, width: 2, style: 0 }] }),
    row({ label: 'Fill top area', controls: [{ c: 'colorPair', up: 'rgba(8, 153, 129, 0.28)', down: 'rgba(8, 153, 129, 0.05)' }] }),
    row({ label: 'Fill bottom area', controls: [{ c: 'colorPair', up: 'rgba(242, 54, 69, 0.05)', down: 'rgba(242, 54, 69, 0.28)' }] }),
    row({ label: 'Base level', controls: [num(50, 0, 100, 1, true, '%')] }),
  ],
  column: [
    row({ label: 'Price source', controls: [{ c: 'select', value: 'Close', options: PRICE_SOURCES }] }),
    prevCloseRow(true),
    row({ label: 'Up color', controls: [{ c: 'color', color: 'rgba(8, 153, 129, 0.5)' }] }),
    row({ label: 'Down color', controls: [{ c: 'color', color: 'rgba(242, 54, 69, 0.5)' }] }),
  ],
  hilo: [
    row({ cb: true, checked: true, label: 'Body', controls: [{ c: 'color', color: '#2962FF' }] }),
    row({ cb: true, checked: true, label: 'Borders', controls: [{ c: 'color', color: '#2962FF' }] }),
    row({ cb: true, checked: true, label: 'Labels', controls: [{ c: 'color', color: '#2962FF' }] }),
  ],
  renko: [
    ...barSetRows(true),
    row({ cb: true, checked: true, label: 'Wick', controls: [{ c: 'colorPair', up: UP, down: DOWN }] }),
    row({ label: 'Source', controls: [{ c: 'select', value: 'Close', options: ['Close', 'OHLC'] }] }),
    ...boxInputs('Box size', 3),
  ],
  pb: [
    ...barSetRows(true),
    row({ label: 'Number of line', controls: [num(3, 1, 100, 1, true)] }),
  ],
  kagi: [
    ...barSetRows(false),
    ...boxInputs('Reversal amount', 1),
  ],
  pnf: [
    ...barSetRows(false),
    row({ label: 'Source', controls: [{ c: 'select', value: 'Close', options: ['HL', 'Close'] }] }),
    ...boxInputs('Box size', 1),
    row({ label: 'Reversal amount', id: 'Reversal', controls: [num(3, 1, 100, 1, true)] }),
    row({ cb: true, checked: false, label: 'One step back building' }),
  ],
  range: [
    row({ label: 'Style', controls: [{ c: 'select', value: 'Bars', options: ['Bars', 'Candles'] }] }),
    // Bars style: colours + projection + thin bars.
    row({ label: 'Up bars', controls: [{ c: 'color', color: UP }], visibleWhen: { id: 'Style', values: ['Bars'] } }),
    row({ label: 'Down bars', controls: [{ c: 'color', color: DOWN }], visibleWhen: { id: 'Style', values: ['Bars'] } }),
    row({ label: 'Projection up bars', controls: [{ c: 'color', color: UP_PROJ }], visibleWhen: { id: 'Style', values: ['Bars'] } }),
    row({ label: 'Projection down bars', controls: [{ c: 'color', color: DOWN_PROJ }], visibleWhen: { id: 'Style', values: ['Bars'] } }),
    row({ cb: true, checked: true, label: 'Thin bars', visibleWhen: { id: 'Style', values: ['Bars'] } }),
    // Candles style.
    row({ label: 'Body', controls: [{ c: 'colorPair', up: UP, down: DOWN }], visibleWhen: { id: 'Style', values: ['Candles'] } }),
    row({ label: 'Borders', controls: [{ c: 'colorPair', up: UP, down: DOWN }], visibleWhen: { id: 'Style', values: ['Candles'] } }),
    row({ label: 'Wick', controls: [{ c: 'colorPair', up: UP, down: DOWN }], visibleWhen: { id: 'Style', values: ['Candles'] } }),
    row({ label: 'Projection candles', controls: [{ c: 'colorPair', up: UP_PROJ, down: DOWN_PROJ }], visibleWhen: { id: 'Style', values: ['Candles'] } }),
    row({ cb: true, checked: false, label: 'Phantom bars' }),
  ],
  // Volume footprint (four groups, no chart-type title), factory
  // volFootprintStyle and its inputs.
  volFootprint: footprintRows(),
  tpo: tpoRows(),
  // Session volume profile (three groups, no chart-type title), factory
  // svpStyle / VbPSessions inputs.
  svp: [
    section('Volume Profile'),
    row({ cb: true, checked: false, label: 'Values', controls: [{ c: 'color', color: '#DBDBDB' }] }),
    row({ label: 'Width', controls: [num(100, 1, 100, 1, true, '%')] }),
    row({ label: 'Placement', controls: [{ c: 'select', value: 'Left', options: ['Left', 'Right'] }] }),
    row({ label: 'Up volume', controls: [{ c: 'color', color: 'rgba(38, 198, 218, 0.5)' }] }),
    row({ label: 'Down volume', controls: [{ c: 'color', color: 'rgba(236, 64, 122, 0.5)' }] }),
    row({ label: 'Value area up', controls: [{ c: 'color', color: 'rgba(38, 198, 218, 0.75)' }] }),
    row({ label: 'Value area down', controls: [{ c: 'color', color: 'rgba(236, 64, 122, 0.75)' }] }),
    row({ label: 'Histogram box', controls: [{ c: 'color', color: 'rgba(38, 198, 218, 0.05)' }] }),
    section('Lines'),
    row({ cb: true, checked: false, label: 'VAH', controls: [{ c: 'color', color: '#DBDBDB', width: 2, style: 0 }] }),
    row({ id: 'Extend VAH right', cb: true, checked: false, label: 'Extend right', indent: true, child: true }),
    row({ cb: true, checked: false, label: 'VAL', controls: [{ c: 'color', color: '#DBDBDB', width: 2, style: 0 }] }),
    row({ id: 'Extend VAL right', cb: true, checked: false, label: 'Extend right', indent: true, child: true }),
    row({ cb: true, checked: true, label: 'POC', controls: [{ c: 'color', color: '#DBDBDB', width: 2, style: 0 }] }),
    row({ id: 'Extend POC right', cb: true, checked: false, label: 'Extend right', indent: true, child: true }),
    row({ cb: true, checked: false, label: 'Developing POC', controls: [{ c: 'color', color: '#DBDBDB', width: 1, style: 0 }] }),
    row({ cb: true, checked: false, label: 'Developing VA', controls: [{ c: 'color', color: '#00BCD4', width: 1, style: 0 }] }),
    section('Inputs'),
    row({ label: 'Sessions', controls: [{ c: 'select', value: 'All', options: ['All', 'Each (pre-market, market, post-market)', 'Pre-market only', 'Market only', 'Post-market only', 'Custom'] }] }),
    row({ id: 'Custom session', label: null, child: true, controls: [{ c: 'input', value: '0930-1600' }], visibleWhen: { id: 'Sessions', values: ['Custom'] } }),
    row({ label: 'Volume', controls: [{ c: 'select', value: 'Up/Down', options: ['Up/Down', 'Total', 'Delta'] }] }),
    row({ label: 'Value area volume', controls: [num(70, 0, 100, 1, true)] }),
    row({ label: 'Rows layout', controls: [{ c: 'select', value: 'Number Of Rows', options: ['Number Of Rows', 'Ticks Per Row'] }] }),
    row({ label: 'Row size', controls: [num(24, 1, 100000, 1, true)] }),
  ],
};

/** Style form's draft tab id. */
export const styleTab = (g: StyleGroup) => `style.${g}`;

export const TAB_FORMS: Record<string, FormItem[]> = {
  // ── Symbol (below the chart-type section) ────────────────────────────────
  symbol: [
    section('Data modification'),
    row({ label: 'Session', controls: [{ c: 'select', value: 'Regular', options: SESSION_OPTIONS }] }),
    // Shown while the session is not Regular (intraday only — the dialog also
    // hides it on D/W/M).
    row({ label: 'Pre/post market hours background', controls: [{ c: 'color', color: 'rgba(255, 152, 0, 0.08)' }, { c: 'color', color: 'rgba(41, 98, 255, 0.08)' }], visibleWhen: { id: 'Session', values: ['Extended'] } }),
    row({ cb: true, checked: false, label: 'Adjust data for dividends' }),
    row({ label: 'Precision', controls: [{ c: 'select', value: 'Default', options: PRECISION_OPTIONS }] }),
    row({ label: 'Timezone', controls: [{ c: 'select', value: 'Exchange', options: TIMEZONE_OPTIONS }] }),
  ],

  // ── Status line ──────────────────────────────────────────────────────────
  legend: [
    section('Instrument'),
    row({ cb: true, checked: true, label: 'Logo' }),
    row({ cb: true, checked: true, label: 'Title', controls: [{ c: 'select', value: 'Name', options: ['Name', 'Symbol', 'Symbol and name'] }] }),
    row({ cb: true, checked: true, label: 'Open market status' }),
    row({ cb: true, checked: true, label: 'Chart values' }),
    row({ cb: true, checked: true, label: 'Bar change values' }),
    row({ cb: true, checked: false, label: 'Volume' }),
    row({ cb: true, checked: false, label: 'Last day change values' }),
    // Same property as Trading → "Buy/sell buttons" (the dialog keeps both in step).
    row({ id: 'Buy/sell buttons', cb: true, checked: true, label: 'Buy/sell buttons', desc: 'Displays buy and sell buttons directly on the chart' }),
    section('Indicators'),
    row({ cb: true, checked: true, label: 'Titles' }),
    row({ cb: true, checked: true, label: 'Inputs', indent: true, child: true }),
    row({ cb: true, checked: true, label: 'Values' }),
    gap(),
    // Legend background: checkbox + transparency slider (factory 50).
    row({ cb: true, checked: true, label: 'Background', controls: [{ c: 'slider', value: 50 }] }),
  ],

  // ── Scales and lines ─────────────────────────────────────────────────────
  scales: [
    section('Price Scale'),
    row({ label: 'Currency and Unit', controls: [{ c: 'select', value: 'Visible on mouse over', options: VISIBILITY_OPTIONS }] }),
    row({ label: 'Scale modes (A and L)', controls: [{ c: 'select', value: 'Visible on mouse over', options: VISIBILITY_OPTIONS }] }),
    // Value = the pane's live price/bar ratio (seeded by the dialog host).
    row({ cb: true, checked: false, label: 'Lock price to bar ratio', controls: [{ c: 'input', value: '', disabled: true, num: { min: 0, max: 1e12, step: 0.0000001 } }] }),
    // Price scale menu "Scale price chart only" (chart property
    // scalesProperties.scaleSeriesOnly; no Settings row).
    row({ cb: true, checked: false, label: 'Scale price chart only', hidden: true }),
    row({ label: 'Scales placement', controls: [{ c: 'select', value: 'Auto', options: ["Stack on the left", "Stack on the right", "Auto"] }] }),
    section('Price labels & lines'),
    row({ cb: true, checked: true, label: 'No overlapping labels' }),
    row({ cb: true, checked: true, label: 'Plus button' }),
    row({ cb: true, checked: true, label: 'Countdown to bar close' }),
    // Check lists. Symbol: check list + price-line colour / width
    // (priceLineColor "" = bar direction, priceLineWidth 1), then the
    // last-value mode select as a grouped continuation row.
    row({ label: 'Symbol', controls: [{ c: 'multicheck', options: ['Name', 'Value', 'Line'], on: ['Value', 'Line'] }, { c: 'color', color: '', width: 1, noOpacity: true }] }),
    row({ id: 'Symbol value mode', label: null, child: true, controls: [{ c: 'select', value: 'Value according to scale', options: ['Price and percentage value', 'Value according to scale'] }] }),
    row({ label: 'Previous day close', controls: [{ c: 'multicheck', options: ['Value', 'Line'], on: [] }, { c: 'color', color: '#555555', width: 1, noOpacity: true }] }),
    row({ label: 'Indicators and financials', controls: [{ c: 'multicheck', options: ['Name', 'Value'], on: [] }] }),
    row({ label: 'Pre/post/night market', controls: [{ c: 'multicheck', options: ['Value', 'Line'], on: ['Value', 'Line'] }, { c: 'color', color: '#FB8C00' }, { c: 'color', color: '#2962FF' }, { c: 'color', color: '#8E24AA' }] }),
    row({ label: 'High and low', controls: [{ c: 'multicheck', options: ['Value', 'Line'], on: ['Value'] }, { c: 'color', color: '', width: 1, noOpacity: true }] }),
    row({ label: 'Bid and ask', controls: [{ c: 'multicheck', options: ['Value', 'Line'], on: ['Value', 'Line'] }, { c: 'color', color: '#2962FF' }, { c: 'color', color: '#F7525F' }] }),
    section('Time Scale'),
    row({ cb: true, checked: true, label: 'Weekday on date labels' }),
    row({ label: 'Date format', controls: [{ c: 'select', value: "Mon 29 Sep '97", options: DATE_FORMAT, data: true }] }),
    row({ label: 'Time hours format', controls: [{ c: 'select', value: '24-hours', options: ['24-hours', '12-hours'] }] }),
    row({ cb: true, checked: false, label: 'Keep the left edge of the chart when the interval changes' }),
  ],

  // ── Canvas ───────────────────────────────────────────────────────────────
  canvas: [
    section('Chart basic styles'),
    // Solid shows the first swatch only; Gradient shows top + bottom. The
    // background swatch has no Opacity section.
    row({ label: 'Background', controls: [{ c: 'select', value: 'Solid', options: ['Solid', 'Gradient'] }, { c: 'color', color: 'rgb(15, 15, 15)', noOpacity: true }, { c: 'color', color: 'rgb(30, 34, 45)', noOpacity: true }] }),
    // Grid: colour + Opacity + Line style (no thickness). Crosshair: colour +
    // Opacity + Thickness + Line style.
    row({ cb: true, checked: true, label: 'Vertical grid lines', controls: [{ c: 'color', color: 'rgba(242, 242, 242, 0.2)', style: 2 }] }),
    row({ cb: true, checked: true, label: 'Horizontal grid lines', controls: [{ c: 'color', color: 'rgba(242, 242, 242, 0.2)', style: 2 }] }),
    row({ label: 'Crosshair', controls: [{ c: 'color', color: 'rgb(156, 156, 156)', width: 1, style: 1 }] }),
    // Watermark: check-list select (Ticker / Interval / Description /
    // Replay mode) + colour. "Replay mode" = the Replay line drawn in Bar Replay.
    row({ label: 'Watermark', controls: [{ c: 'multicheck', options: ['Ticker', 'Interval', 'Description', 'Replay mode'], on: ['Replay mode'] }, { c: 'color', color: 'rgba(80, 83, 94, 0.3)' }] }),
    section('Scales'),
    row({ label: 'Text', controls: [{ c: 'color', color: 'rgb(184, 184, 184)' }, { c: 'select', value: '12', options: FONT_SIZES }] }),
    row({ label: 'Lines', controls: [{ c: 'color', color: 'rgba(242, 242, 242, 0)' }] }),
    section('Buttons'),
    row({ label: 'Navigation', controls: [{ c: 'select', value: 'Visible on mouse over', options: VISIBILITY_OPTIONS }] }),
    row({ label: 'Pane', controls: [{ c: 'select', value: 'Visible on mouse over', options: VISIBILITY_OPTIONS }] }),
    section('Margins'),
    row({ label: 'Top', controls: [num(10, 0, 25, 1, true, '%')] }),
    row({ label: 'Bottom', controls: [num(8, 0, 25, 1, true, '%')] }),
    row({ label: 'Right', controls: [num(10, 0, 500, 1, true, 'bars')] }),
  ],

  // ── Trading (reference app 3.4.1: rows, texts and factory values; the
  //    replay broker's lines, buttons and toasts follow them) ──────────────
  trading: [
    section('General'),
    row({ id: 'Buy/sell buttons', cb: true, checked: true, label: 'Buy/sell buttons', desc: 'Displays buy and sell buttons directly on the chart' }),
    row({ cb: true, checked: false, label: 'One-click trading', help: 'One-click trading', desc: 'Instantly place, edit, cancel orders, or close positions without confirmation' }),
    // Shown for a broker that takes exit levels (#330, reference: after One-click trading, off by default).
    row({ cb: true, checked: false, label: 'Multiple exit levels', desc: 'Allows adding multiple take profit and stop loss levels directly on the chart', exitLevels: true }),
    // Volume (slider, 50 %) and the sound, both greyed while off.
    row({ cb: true, checked: false, label: 'Execution sound', controls: [{ c: 'slider', value: 50 }] }),
    row({ id: 'Execution sound type', label: null, child: true, parent: 'Execution sound', controls: [{ c: 'select', value: 'Alarm Clock', options: ORDER_SOUNDS }] }),
    row({ cb: true, checked: false, label: 'Show only rejection notifications' }),
    section('Appearance'),
    row({ cb: true, checked: true, label: 'Positions and orders', info: true, card: { art: 'positions', title: 'Your orders, where the price is', text: 'Your open position and working orders sit on the chart at their prices. Drag one to move it.' } }),
    row({ cb: true, checked: true, label: 'Reverse position button', indent: true, child: true, parent: 'Positions and orders', desc: 'Adds the reverse button next to the open position on the chart' }),
    row({ cb: true, checked: true, label: 'Draft order for market orders', desc: 'Shows the order as a draft on the chart before a market order is sent' }),
    row({ cb: true, checked: true, label: 'Profit and loss value', info: true }),
    row({ cb: true, checked: true, label: 'Positions', indent: true, child: true, parent: 'Profit and loss value', controls: [{ c: 'select', value: 'Money', options: PL_DISPLAY_OPTIONS }] }),
    row({ cb: true, checked: true, label: 'Brackets', indent: true, child: true, parent: 'Profit and loss value', controls: [{ c: 'select', value: 'Money', options: PL_DISPLAY_OPTIONS }] }),
    row({ cb: true, checked: true, label: 'Execution marks', info: true, card: { art: 'executions', title: 'See every fill', text: 'An arrow marks the bar where each order was filled: up for a buy, down for a sell.' } }),
    row({ cb: true, checked: false, label: 'Execution labels', indent: true, child: true, parent: 'Execution marks' }),
    row({ cb: true, checked: true, label: 'Extended price lines across the entire chart width' }),
    row({ label: 'Order and position alignment', controls: [{ c: 'select', value: 'Right', options: ['Left', 'Center', 'Right'] }] }),
    row({ cb: true, checked: false, label: 'Orders, executions, and positions in chart snapshots', desc: 'Shows your trades on the chart in snapshots' }),
  ],

  // ── Alerts ───────────────────────────────────────────────────────────────
  alerts: [
    section('Chart line visibility'),
    // ONE colour (colorAlertsLine, palette without Opacity); none chosen =
    // automatic: the theme's line colour (split swatch).
    row({ cb: true, checked: true, label: 'Alert lines', controls: [{ c: 'color', color: '', noOpacity: true }] }),
    row({ cb: true, checked: true, label: 'Only active alerts' }),
    section('Notifications'),
    row({ cb: true, checked: true, label: 'Automatically hide toasts' }),
  ],

  // ── Events ───────────────────────────────────────────────────────────────
  events: [
    section('Events'),
    row({ cb: true, checked: false, label: 'Ideas', controls: [{ c: 'select', value: 'Ideas of followed users', options: ['Ideas of followed users'], disabled: true }], inert: true }),
    // Symbol events: only on stocks, funds and depositary receipts.
    row({ cb: true, checked: true, label: 'Dividends', child: true, symbolEvents: true }),
    row({ cb: true, checked: true, label: 'Splits', child: true, symbolEvents: true }),
    // Earnings, and its child: the dashed bar line of every earnings marker.
    row({ cb: true, checked: true, label: 'Earnings', child: true, symbolEvents: true }),
    row({ cb: true, checked: false, label: 'Earnings breaks', indent: true, child: true, symbolEvents: true, parent: 'Earnings' }),
    // Session breaks: colour + Opacity + Thickness + Line style.
    row({ cb: true, checked: false, label: 'Session breaks', controls: [{ c: 'color', color: 'rgb(73, 133, 231)', width: 1, style: 1 }] }),
    row({ cb: true, checked: true, label: 'Latest news' }),
    // News notification: disabled (no news notification service).
    row({ cb: true, checked: false, label: 'News notification', inert: true }),
  ],
};

// Per-chart-type style forms live in the same draft, under `style.<group>`.
for (const [g, items] of Object.entries(STYLE_FORMS)) TAB_FORMS[styleTab(g as StyleGroup)] = items;
