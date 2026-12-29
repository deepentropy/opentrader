/*
 * What the study Settings dialog (../IndicatorSettingsDialog.tsx) and its tabs (*-tab.tsx) share: the dialog's
 * props and their types, and the context the dialog hands its tabs (its drafts and their setters).
 */
import type { JSX } from "solid-js";
import type { SetStoreFunction } from "solid-js/store";
import type { InputConfig, PlotConfig } from "lightweight-charts-indicators";
import type { IntervalVisibility, UnitVisibility } from "lightweight-charts-drawing/core/types";
import type { IndicatorStyleOverrides, PlotStyleOverride } from "../indicators/indicator-layer";
import type { IndicatorOptions } from "../indicators/indicator-options";
import type { StrategyProperties } from "../../../backtester/types";
import type { StrategyStyle } from "../indicators/strategy-entries";
import type { StyleItem } from "../indicators/style-outputs";
import type { VbpStyle } from "../profiles/vbp-style";
import type { TpoStyle } from "../profiles/tpo-style";
import type { StyleRow } from "./style-rows";

/** Input schema entry; strategies add Pine's `time` type, groups, inline rows and tooltips; the profile studies a
 *  session range ("HHMM-HHMM") and inputs enabled only for one value of another input. */
export type DialogInput = Omit<InputConfig, "type"> & {
  type: InputConfig["type"] | "time" | "session";
  group?: string;
  inline?: string;
  tooltip?: string;
  enabledWhen?: { id: string; value: string };
  /** Set from another tab (TPO level extensions): no row in the Inputs tab. */
  hidden?: boolean;
};

/** Volume profile studies: their Style tab (placement default, histogram box row). */
export type ProfileDialogConfig = { placement: "Left" | "Right"; histogramBox: boolean };

export type DialogTab = "inputs" | "properties" | "style" | "volume" | "visibility";

/** Strategy studies: Properties tab and the trade-marks Style tab. */
export type StrategyDialogConfig = {
  /** Effective strategy() properties (script values + the study overrides). */
  properties: StrategyProperties;
  /** Script values (Defaults > Reset settings; overrides are stored as the difference). */
  defaults: StrategyProperties;
  style: StrategyStyle;
  chartCurrency: string;
  interval: string;
  /** Chart type id (Heikin Ashi mode row, synthetic types disable High detalization). */
  chartStyle: string;
  /** The script has the "On history bar tick" option. */
  historyTicks: boolean;
  timeZone: string;
};

/** What the dialog commits, previews and saves as default. */
export type Next = { inputs: Record<string, unknown>; styles: IndicatorStyleOverrides; options: IndicatorOptions };

/** What the study Settings dialog is opened with. */
export type IndicatorSettingsProps = {
  /** Source inputs: the other sources' outputs offered after the price sources (study on study). */
  sourceChoices?: { value: string; label: string }[];
  /** Study display name, shown in the header. */
  title: string;
  /** The indicator's input schema (registry entry's inputConfig). */
  inputConfig: DialogInput[];
  /** The indicator's plot schema (registry entry's plotConfig) — Style tab. */
  plotConfig: PlotConfig[];
  /** Current inputs (registry defaults merged with the study's overrides). */
  inputs: Record<string, unknown>;
  /** Current per-plot style overrides (empty = registry defaults). */
  styles: IndicatorStyleOverrides;
  /** Commit the edited inputs + plot styles (Ok). */
  onApply: (next: Next) => void;
  /** Current Style-tab output / input options + Visibility tab. */
  options: IndicatorOptions;
  /** "Defaults" -> "Save as default": the current values become what a newly
   *  added instance of this indicator starts with. */
  onSaveAsDefault: (next: Next) => void;
  onClose: () => void;
  /** The inputs of an indicator used off the chart (the script screener): the Inputs tab only, "Apply" for Ok and no
   *  "Save as default". */
  inputsOnly?: boolean;
  /** The inputs a script asks for when it is added (Pine `confirm`, reference "Confirm Inputs"): no "Defaults" menu,
   *  Apply adds the study, Cancel / the close button / Escape / a click outside add nothing (`onCancel`). */
  confirmInputs?: { onCancel: () => void };
  /** Rows of the caller under the inputs (the screener's "CALCULATION" section), in the same grid; `onOk` commits
   *  them with Ok / Apply. */
  extraRows?: () => JSX.Element;
  onOk?: () => void;
  /** Strategy study: Properties tab + strategy Style tab. */
  strategy?: StrategyDialogConfig;
  /** Exchange time zone of the charted symbol: time inputs of indicators. */
  timeZone?: string;
  /** Tab to open on (otherwise: strategies the last clicked tab, else Inputs). */
  initialTab?: DialogTab;
  /** Volume profile study: the profile Style tab. */
  profile?: ProfileDialogConfig;
  /** Time price opportunity study: its Style and Volume profile tabs; `autoTicksPerRow`: the Auto row size shown. */
  tpo?: { autoTicksPerRow: number };
  /** The outputs listed in the Style tab (style-outputs.ts styleItems); unset: the line plots of `plotConfig`. */
  styleItems?: StyleItem[];
  /** Which "Output values" / "Input values" rows the Style tab has (style-outputs.ts outputValueRows). */
  valueRows?: { precision: boolean; values: boolean; inputs: boolean };
  /** Every change of the draft, applied to the chart while the dialog is open; null: back to the study's settings
   *  (Cancel). */
  onPreview?: (next: Next | null) => void;
};

/** What the dialog hands its tabs: its props, the tab shown and the drafts they edit (one copy, kept by the dialog). */
export interface SettingsCx {
  props: IndicatorSettingsProps;
  tab: () => DialogTab;
  /** The line plots listed in the Style tab, and every output of it in the reference order. */
  stylePlots: PlotConfig[];
  items: () => StyleItem[];
  otherItems: () => Exclude<StyleItem, { kind: "plot" }>[];
  valueRows: () => { precision: boolean; values: boolean; inputs: boolean };
  inputDraft: Record<string, unknown>;
  setInputDraft: SetStoreFunction<Record<string, unknown>>;
  /** An input's draft value as text. */
  istr: (id: string) => string;
  /** Open the symbol search for a symbol input (its id). */
  setSymbolSearch: (id: string | null) => void;
  styleDraft: Record<string, StyleRow>;
  setStyleDraft: SetStoreFunction<Record<string, StyleRow>>;
  /** The other outputs' overrides, by style key. */
  outDraft: Record<string, PlotStyleOverride>;
  setOut: (key: string, patch: Partial<PlotStyleOverride>) => void;
  setOutPalette: (key: string, field: "palette" | "wickPalette" | "borderPalette", i: number, color: string, size: number) => void;
  vbpDraft: VbpStyle;
  setVbpDraft: SetStoreFunction<VbpStyle>;
  tpoDraft: TpoStyle;
  setTpoDraft: SetStoreFunction<TpoStyle>;
  optDraft: IndicatorOptions;
  setOptDraft: SetStoreFunction<IndicatorOptions>;
  setUnit: (key: keyof IntervalVisibility, u: UnitVisibility) => void;
  stratStyle: StrategyStyle;
  setStratStyle: SetStoreFunction<StrategyStyle>;
}
