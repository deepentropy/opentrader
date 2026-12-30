/*
 * The "Session volume profile" and "TPO" chart types (#472): they are the
 * studies of the same names drawn as the chart. This file turns the chart's
 * settings (Settings > Symbol) into the study's inputs and style, names the
 * settings in the chart's status line, and computes the figures of the TPO
 * summary table. view/profile-type.ts runs the study and draws it.
 */
import type { IndicatorRegistryEntry } from "lightweight-charts-indicators";
import type { LineSpec, PriceSource, SvpLine, SvpStyle } from "../../header/chart-settings";
import { STYLE_INPUT } from "../indicators/strategy-entries";
import { SESSION_TPO_ENTRY, TPO_ENTRY, type TPO_EXTEND_INPUTS } from "./tpo";
import type { TpoProfile } from "./tpo-engine";
import type { TpoStyle } from "./tpo-style";
import { SESSION_VP_ENTRY } from "./vbp-studies";
import type { VbpLine, VbpStyle } from "./vbp-style";

/** Figures of the TPO summary table, in the order of its rows. */
export type TpoSummaryRow =
  | "hlRange" | "vaRange" | "vah" | "val" | "poc" | "volume" | "total" | "above" | "below" | "rotation" | "ibHigh" | "ibLow" | "ibRange";

/** Settings of the TPO chart type. */
export type TpoChartStyle = {
  /** The price line under the profiles. */
  source: PriceSource;
  line: LineSpec;
  periodsNum: number;
  period: "Day" | "Week" | "Month";
  /** Sessions and custom session: read with a period of one day only. */
  sessions: string;
  customSession: string;
  blockSize: string;
  rowSize: "Auto" | "Manual";
  ticksPerRow: number;
  vaPercent: number;
  /** The study's own style. */
  profile: TpoStyle;
  /** Levels extended to the right, by study input. */
  extend: Partial<Record<(typeof TPO_EXTEND_INPUTS)[number], boolean>>;
  summary: boolean;
  summaryRows: TpoSummaryRow[];
  /** Splits and merges of the profiles (the study's input of the same name). */
  mergePoints: string;
};

/** A study as a chart type runs it. */
export type ProfileRun = { entry: IndicatorRegistryEntry; inputs: Record<string, unknown> };

const lineOf = (l: SvpLine): VbpLine => ({ visible: l.on, color: l.color, width: l.width, style: l.style });

/** The session volume profile study with the chart type's settings. `timeZone`: the chart's, for a custom session. */
export function svpRun(st: SvpStyle, timeZone: string | undefined): ProfileRun {
  const style: VbpStyle = {
    visible: true,
    showValues: st.showValues,
    valuesColor: st.valuesColor,
    percentWidth: st.width,
    placement: st.placement,
    upColor: st.upVolume,
    downColor: st.downVolume,
    vaUpColor: st.vaUp,
    vaDownColor: st.vaDown,
    vah: lineOf(st.vah),
    val: lineOf(st.val),
    poc: lineOf(st.poc),
    boxColor: st.histBox,
    developing: st.devPoc.on || st.devVa.on,
  };
  return {
    entry: SESSION_VP_ENTRY,
    inputs: {
      profilesSessions: st.sessions,
      customSession: st.customSession,
      customSessionTZ: timeZone ?? "Exchange",
      volume: st.volume,
      vaVolume: st.vaPercent,
      rowsLayout: st.rowsLayout,
      rows: st.rows,
      extendPocRight: st.poc.extend,
      extendVAHRight: st.vah.extend,
      extendVALRight: st.val.extend,
      [STYLE_INPUT]: style,
    },
  };
}

/** A period of one day: the profiles follow the sessions (the session study); a longer one counts periods. */
export const tpoBySession = (st: TpoChartStyle): boolean => st.period === "Day" && st.periodsNum === 1;

/** The time price opportunity study with the chart type's settings. */
export function tpoRun(st: TpoChartStyle, timeZone: string | undefined): ProfileRun {
  const period = tpoBySession(st)
    ? { profilesSessions: st.sessions, customSession: st.customSession, customSessionTZ: timeZone ?? "Exchange" }
    : { periodsNum: st.periodsNum, period: st.period };
  return {
    entry: tpoBySession(st) ? SESSION_TPO_ENTRY : TPO_ENTRY,
    inputs: {
      ...period,
      blockSize: st.blockSize,
      rowSize: st.rowSize,
      ticksPerRow: st.ticksPerRow,
      vaPercent: st.vaPercent,
      ...st.extend,
      mergePoints: st.mergePoints,
      [STYLE_INPUT]: st.profile,
    },
  };
}

/** The settings the status line shows after the exchange. `word` translates an option's name. */
export function svpTitle(st: SvpStyle, word: (s: string) => string): string {
  return `SVP [${[word(st.sessions), word(st.volume), st.vaPercent, word(st.rowsLayout), st.rows].join(", ")}]`;
}

/** As svpTitle; `ticksPerRow`: the row size in use (null until the profiles are calculated). */
export function tpoTitle(st: TpoChartStyle, ticksPerRow: number | null, word: (s: string) => string): string {
  return `TPO [${[st.periodsNum, word(st.period), st.blockSize, ...(ticksPerRow === null ? [] : [ticksPerRow])].join(", ")}]`;
}

/** The summary figures of one profile (null: the profile has none). Prices are row edges, the POC its row's middle. */
export function tpoSummary(p: TpoProfile): Record<TpoSummaryRow, number | null> {
  let above = 0;
  let below = 0;
  let total = 0;
  for (const r of p.rows) {
    total += r.blocks.length;
    if (r.row > p.poc) above += r.blocks.length;
    else if (r.row < p.poc) below += r.blocks.length;
  }
  const top = (row: number) => (row + 1) * p.rowSize;
  const bottom = (row: number) => row * p.rowSize;
  return {
    hlRange: p.high - p.low,
    vaRange: top(p.vah) - bottom(p.val),
    vah: top(p.vah),
    val: bottom(p.val),
    poc: (p.poc + 0.5) * p.rowSize,
    volume: p.volume.reduce((a, v) => a + v.volume, 0),
    total,
    above,
    below,
    rotation: p.rotation,
    ibHigh: p.ib && top(p.ib[1]),
    ibLow: p.ib && bottom(p.ib[0]),
    ibRange: p.ib && top(p.ib[1]) - bottom(p.ib[0]),
  };
}
