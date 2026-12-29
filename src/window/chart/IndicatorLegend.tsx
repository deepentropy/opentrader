/*
 * IndicatorLegend: the studies legend drawn under the main-series legend
 * row, one row per active indicator. Ported to SolidJS from the reference
 * mock.
 *
 * Each row (h:24) is one line:
 *   <title>   <v1> <v2> …        [eye settings delete more]
 * Action buttons revealed on hover, over the values right after the title;
 * values that do not fit are cut with an ellipsis. Eye, settings (gear), delete and more
 * (the study menu, opened by ChartView) are wired.
 *
 * A click on the title selects the study (a compared symbol's title also
 * changes the symbol), a double click opens its settings. The selected row
 * keeps its buttons shown, framed in blue (reference legend `selected`).
 *
 * A study that failed shows a status pill after its title (cross for a symbol
 * that cannot be loaded, "!" for another error) and no values; the pill's
 * tooltip is the error title, a click opens a panel with the message under it.
 * A study whose source is open in the OakScript editor shows the green
 * "Opened in OakScript Editor" pill; its panel's "Go there now" shows the
 * editor (reference legend status for a script open in its editor).
 */
import { Button } from "../../components/Button";
import { Icon } from "../../components/Icon";
import { For, Show, createMemo, createSignal, onCleanup, type JSX } from "solid-js";
import { Portal } from "solid-js/web";
import { createPopover } from "../../components/popover";
import { Tooltip } from "../../components/Tooltip";
import { iconNode } from "./inline-icon";
import type { IndicatorLegendRow } from "./indicators/indicator-controller";
import type { StudyError } from "./indicators/indicator-layer";
import { formatStudyValue } from "../../data/study-format";
import { localNumber } from "../../i18n/format";
import { applyOpacity, parseColor } from "lightweight-charts-drawing/core/color";
import { legendButtonsMode, legendTitleParts, shownStudyRows } from "./legend-widths";

type Props = {
  rows: IndicatorLegendRow[];
  /** The symbol's price format, for the studies without a format of their own. */
  formatPrice?: (v: number) => string;
  /** Toggle a study's plot visibility (eye). */
  onToggleHide: (id: string) => void;
  /** Open the study's settings dialog (gear). */
  onSettings: (id: string) => void;
  /** Remove a study from the chart (trash). */
  onRemove: (id: string) => void;
  /** More button: the study menu under the button (gets the button rect). */
  onMore?: (id: string, anchor: DOMRect) => void;
  /** Source code button: shown for a study with a script source (it returns
   *  true); opens it in the editor. */
  hasSource?: (id: string) => boolean;
  onSource?: (id: string) => void;
  /** The study's source is open in the OakScript editor: "Opened in OakScript Editor" status pill, whose panel's
   *  "Go there now" calls onSource. */
  openedInEditor?: (id: string) => boolean;
  /** Show interval settings button (study hidden on the chart's interval):
   *  the settings on the Visibility tab. */
  onIntervalSettings?: (id: string) => void;
  /** Title clicked (compared symbol rows: "Change symbol"). */
  onTitleClick?: (id: string) => void;
  /** The chart's indicators legend is collapsed: rows hidden, the toggler
   *  shows their count. */
  collapsed?: boolean;
  onToggleCollapsed?: () => void;
  /** The price pane's legend: its toggler shows with a single study too. */
  mainPane?: boolean;
  /** Selected study (null = none) and the title click that selects one. */
  selectedId?: string | null;
  onSelect?: (id: string) => void;
  // Status line → Indicators (Settings). Undefined = shown / no background.
  showTitles?: boolean;
  showInputs?: boolean;
  showValues?: boolean;
  /** Chart background colour, for the legend's readability fill. */
  bgColor?: string;
  /** Legend background fill opacity, 0..100 (0 / undefined = none). */
  bgOpacity?: number;
  /** Width the legend may take (px): a narrow chart shows fewer buttons and
   *  no exchange after a compared symbol's name. */
  width?: number;
  /** Height of the legend's pane (px): a short pane shows the first studies
   *  and a "+K" row for the others (shownStudyRows). */
  paneHeight?: number;
};

/** Split a study title into its name and trailing "(inputs)" portion. */
export function splitTitle(title: string): { name: string; inputs: string } {
  const m = /^(.*?)\s*(\([^)]*\))\s*$/.exec(title);
  return m ? { name: m[1], inputs: m[2] } : { name: title, inputs: "" };
}

/** A study's title with its inputs, as its legend row writes it. */
function fullTitle(row: IndicatorLegendRow): string {
  const t = splitTitle(row.title);
  const inputs = t.inputs || row.inputs;
  return inputs ? `${t.name} ${inputs}` : t.name;
}

/** The chart background (hex or rgb/rgba) at `opacity` percent, its own alpha replaced. */
function bgAt(color: string | undefined, opacity: number | undefined): string | undefined {
  if (!color || !opacity) return undefined;
  return applyOpacity(parseColor(color).hex, Math.max(0, Math.min(100, opacity)));
}

// Action-button icons of the study legend, 18 px. Factories: a constant
// is ONE DOM node, which every row would take from the previous one.
const ICON_EYE = () => iconNode("glyph-eye-18");
const ICON_EYE_CROSSED = () => iconNode("glyph-eye-slash-18");
// Loading eye: the outline of the eye with a turning arc in place of the pupil
// (the arc is turned by CSS, so the drawing stays here).
const ICON_EYE_LOADING = () => (
  <svg viewBox="0 0 18 18" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linecap="round" stroke-linejoin="round">
    <path d="M1.6 9a8 8 0 0 1 14.8 0a8 8 0 0 1-14.8 0Z" />
    <path class="ot-eye-loading-arc" d="M9 6.5a2.5 2.5 0 1 1-2.5 2.5" />
  </svg>
);
const ICON_SETTINGS = () => iconNode("glyph-settings-18");
const ICON_DELETE = () => iconNode("glyph-trash-18");
// Source code: braces glyph.
const ICON_SOURCE = () => iconNode("glyph-code-18");
const ICON_MORE = () => iconNode("glyph-more-18");

// Study error glyphs (18 px): a cross for a symbol that cannot be loaded, an exclamation mark otherwise.
const ICON_ERROR_CROSS = () => iconNode("glyph-x-bold-18", { "aria-hidden": "true" });
const ICON_ERROR_MARK = () => iconNode("glyph-exclamation-18", { "aria-hidden": "true" });
/** A legend value that is not available (reference: drawn in the legend text colour). */
const NA = "\u2205";

const errorIcon = (e: StudyError) => (e.kind === "invalidSymbol" ? ICON_ERROR_CROSS() : ICON_ERROR_MARK());

/** Status of a study whose source is open in the editor (reference wording, our editor's name). */
const OPENED_TITLE = "Opened in OakScript Editor";
const OPENED_TEXT = "The source code is currently open in OakScript Editor.";

/** Status panel under a study's status pill (reference: left = pill - 15 px so the icons line up, top = pill + 7 px;
 *  344 px wide at most): icon, title, text and an optional action button. Closes on a click outside it or Escape. */
function StudyStatusPanel(props: {
  anchor: DOMRect;
  onClose: () => void;
  kind: string;
  icon: JSX.Element;
  title: string;
  text: string;
  action?: { label: string; onClick: () => void };
}) {
  const left = () => Math.max(4, Math.min(props.anchor.left - 15, window.innerWidth - 348));
  const el = createPopover(undefined, {
    onClose: props.onClose,
    placement: false,
    press: "mousedown",
    insideSelector: "[data-qa-id=legend-source-item-status]",
    on: { target: "document", capture: true },
    escape: "pass",
  });
  return (
    <Portal>
      <div ref={el} class="ot-study-error-panel" data-qa-id="chart-statuses-popup" style={{ left: `${left()}px`, top: `${props.anchor.bottom + 7}px` }}>
        <div class="ot-study-error-panel-body" data-qa-id={props.kind === "opened" ? "opened-in-editor-status" : "data-source-error-status"}>
          <span class={`ot-study-error-icon is-${props.kind}`}>{props.icon}</span>
          <div class="ot-study-error-desc">
            <span class={`ot-study-error-title is-${props.kind}`}>{props.title}</span>
            <p class="ot-study-error-text">{props.text}</p>
            <Show when={props.action}>
              {(a) => (
                <div class="ot-study-status-actions">
                  <Button size={28} textSize={14} tone="soft" class="ot-study-status-action" onClick={() => { a().onClick(); props.onClose(); }}>
                    <span class="ot-study-status-action-label">{a().label}</span>
                  </Button>
                </div>
              )}
            </Show>
          </div>
        </div>
      </div>
    </Portal>
  );
}

/** A study value in the legend: the Precision setting, else the study's own format, else the symbol's price format
 *  (reference); without that, the compact form. */
function valueText(row: IndicatorLegendRow, v: number, formatPrice?: (v: number) => string): string {
  if (row.precision !== null) return localNumber(v.toFixed(row.precision));
  if (row.format) return localNumber(formatStudyValue(v, row.format));
  return formatPrice ? formatPrice(v) : localNumber(fmtVal(v));
}

/** Compact study legend value format ("773.19 M", "82.50"); a value that is not available is "∅". */
function fmtVal(v: number): string {
  if (!Number.isFinite(v)) return NA;
  const a = Math.abs(v);
  if (a >= 1e9) return `${(v / 1e9).toFixed(2)} B`;
  if (a >= 1e6) return `${(v / 1e6).toFixed(2)} M`;
  if (a >= 1e3) return `${(v / 1e3).toFixed(2)} K`;
  return v.toFixed(2);
}

function ActionButton(props: { qa: string; title: string; onClick?: (e: MouseEvent) => void; children: JSX.Element }) {
  return (
    <button
      type="button"
      class="ot-ind-legend-action"
      data-qa-id={props.qa}
      title={props.title}
      aria-label={props.title}
      tabIndex={-1}
      onClick={(e) => props.onClick?.(e)}
    >
      {props.children}
    </button>
  );
}

export function IndicatorLegend(props: Props) {
  // Status panel of a study (its id, which pill and the pill's rect); closed when the status goes.
  const [panel, setPanel] = createSignal<{ id: string; kind: "error" | "opened"; anchor: DOMRect } | null>(null);
  const panelError = () => {
    const p = panel();
    return p?.kind === "error" ? (props.rows.find((r) => r.id === p.id)?.error ?? null) : null;
  };
  const panelOpened = () => {
    const p = panel();
    return p?.kind === "opened" && props.rows.some((r) => r.id === p.id) && props.openedInEditor?.(p.id) ? p.id : null;
  };
  const togglePanel = (id: string, kind: "error" | "opened", e: MouseEvent) => {
    const anchor = (e.currentTarget as HTMLElement).getBoundingClientRect();
    setPanel((p) => (p?.id === id && p.kind === kind ? null : { id, kind, anchor }));
  };
  // What sits above the studies in the legend's column (series row, Buy/Sell
  // buttons) and a study row's height, measured whenever the column resizes.
  const [box, setBox] = createSignal({ above: 0, row: 0 });
  let root: HTMLDivElement | undefined;
  const measure = () => {
    if (!root) return;
    const row = root.querySelector<HTMLElement>(".ot-ind-legend-row");
    const next = { above: root.offsetTop, row: row?.offsetHeight ?? 0 };
    const prev = box();
    if (next.above !== prev.above || next.row !== prev.row) setBox(next);
  };
  const observer = new ResizeObserver(measure);
  onCleanup(() => observer.disconnect());
  const shownCount = createMemo(() => shownStudyRows(props.rows.length, props.paneHeight ?? 0, box().above, box().row));
  const shownRows = () => {
    if (props.collapsed) return [];
    const n = shownCount();
    return n === null ? props.rows : props.rows.slice(0, n);
  };
  const moreRows = () => {
    const n = shownCount();
    return props.collapsed || n === null ? [] : props.rows.slice(n);
  };
  return (<>
    <Show when={props.rows.length > 0}>
      <div
        ref={(el) => {
          root = el;
          observer.disconnect();
          observer.observe(el);
          if (el.parentElement) observer.observe(el.parentElement);
          queueMicrotask(measure);
        }}
        class="ot-ind-legend"
        classList={{ "is-collapsed": !!props.collapsed, "is-medium": legendButtonsMode(props.width) === "medium", "is-small": legendButtonsMode(props.width) === "small" }}
        data-name="legend-sources"
      >
        <For each={shownRows()}>
          {(row) => (
            <div
              class={`ot-ind-legend-row${row.hidden ? " is-hidden" : ""}${row.eyeHidden ? " is-eye-hidden" : ""}${row.offInterval ? " is-off-interval" : ""}${props.selectedId === row.id ? " is-selected" : ""}${row.loading ? " is-loading" : ""}`}
              data-status={row.loading ? "loading" : undefined}
              data-qa-id="legend-source-item"
              data-entity-id={row.id}
              role="toolbar"
              style={{ "background-color": bgAt(props.bgColor, props.bgOpacity) }}
            >
              <Show when={row.compare}>
                <span
                  class="ot-ind-legend-title is-clickable"
                  data-qa-id="legend-source-title"
                  title="Change symbol"
                  onClick={() => { props.onSelect?.(row.id); props.onTitleClick?.(row.id); }}
                >
                  {legendTitleParts(props.width, false).exchange ? row.title : (row.compare?.name ?? row.title)}
                </span>
              </Show>
              <Show when={!row.compare && (props.showTitles ?? true)}>
                <span
                  class="ot-ind-legend-title"
                  data-qa-id="legend-source-title"
                  onClick={() => props.onSelect?.(row.id)}
                  onDblClick={() => props.onSettings(row.id)}
                >
                  {splitTitle(row.title).name}
                  {/* Status line: title, then the input values separated by
                      spaces (Status line -> Inputs AND the study's "Inputs in
                      status line"). */}
                  <Show when={(props.showInputs ?? true) && row.showInputs && (splitTitle(row.title).inputs || row.inputs)}>
                    {" "}{splitTitle(row.title).inputs || row.inputs}
                  </Show>
                </span>
              </Show>
              {/* A study that failed: its status pill, tooltip = the error title, click = the error panel. */}
              <Show when={!row.compare && row.error}>
                {(err) => (
                  <span class="ot-ind-legend-status" data-qa-id="legend-statuses-wrapper">
                    <button
                      type="button"
                      class={`ot-ind-legend-error-pill is-${err().kind}`}
                      data-role="statuses-pill"
                      data-qa-id="legend-source-item-status"
                      title={err().title}
                      onClick={(e) => togglePanel(row.id, "error", e)}
                    >
                      {errorIcon(err())}
                    </button>
                  </span>
                )}
              </Show>
              {/* The study's source is the script open in the OakScript editor (reference: green braces pill). */}
              <Show when={!row.compare && props.openedInEditor?.(row.id)}>
                <span class="ot-ind-legend-status" data-qa-id="legend-statuses-wrapper">
                  <button
                    type="button"
                    class="ot-ind-legend-opened-pill"
                    data-role="statuses-pill"
                    data-qa-id="legend-source-item-status"
                    title={OPENED_TITLE}
                    aria-label={OPENED_TITLE}
                    onClick={(e) => togglePanel(row.id, "opened", e)}
                  >
                    {ICON_SOURCE()}
                  </button>
                </span>
              </Show>
              {/* Strategies: the reference app's "Active strategy" status pill (18 px, #82b1ff). */}
              <Show when={row.id.startsWith("strategy:")}>
                <span class="ot-ind-legend-status" data-qa-id="legend-statuses-wrapper">
                  <span class="ot-ind-legend-status-pill" title="Active strategy" aria-label="Active strategy" data-role="statuses-pill">
                    <Icon name="st-legend-active-strategy-status" size={18} />
                  </span>
                </span>
              </Show>
              {/* Values + the hover toolbar share a relative box so the toolbar
                  can float over the values (the rounded action pill OVERLAYS
                  the metrics, anchored right after the title — it doesn't push
                  them right). */}
              <div class="ot-ind-legend-rest">
                <Show when={!row.hidden && row.compare}>
                  {(c) => (
                    <span class="ot-ind-legend-values">
                      <For each={c().texts}>
                        {(t) => <span class="ot-ind-legend-val" style={{ color: t.color }}>{t.text}</span>}
                      </For>
                    </span>
                  )}
                </Show>
                <Show when={!row.compare && !row.hidden && !row.error && (props.showValues ?? true) && row.showValues}>
                  <span class="ot-ind-legend-values">
                    <For each={row.plots}>
                      {(p) => (
                        <span class="ot-ind-legend-val" style={{ color: Number.isFinite(p.value) ? p.color : undefined }}>
                          {!Number.isFinite(p.value) ? NA : valueText(row, p.value, props.formatPrice)}
                        </span>
                      )}
                    </For>
                  </span>
                </Show>
                {/* Rounded pill filled with the chart background so it cleanly
                    covers the metric values underneath (theme-aware). */}
                <span class="ot-ind-legend-actions" data-name="actions" style={{ "background-color": props.bgColor }}>
                  <ActionButton qa="legend-show-hide-action" title={row.eyeHidden ? "Show" : "Hide"} onClick={() => props.onToggleHide(row.id)}>
                    {row.loading ? ICON_EYE_LOADING() : row.eyeHidden ? ICON_EYE_CROSSED() : ICON_EYE()}
                  </ActionButton>
                  {/* Study hidden on the chart's interval: orange crossed eye. */}
                  <Show when={!row.compare && row.offInterval}>
                    <ActionButton qa="legend-interval-show-hide-action" title="Show interval settings" onClick={() => props.onIntervalSettings?.(row.id)}>{ICON_EYE_CROSSED()}</ActionButton>
                  </Show>
                  <ActionButton qa="legend-settings-action" title="Settings" onClick={() => props.onSettings(row.id)}>{ICON_SETTINGS()}</ActionButton>
                  <Show when={!row.compare && props.hasSource?.(row.id)}>
                    <ActionButton qa="legend-source-action" title="Source code" onClick={() => props.onSource?.(row.id)}>{ICON_SOURCE()}</ActionButton>
                  </Show>
                  <ActionButton qa="legend-delete-action" title="Remove" onClick={() => props.onRemove(row.id)}>{ICON_DELETE()}</ActionButton>
                  <ActionButton qa="legend-more-action" title="More"
                    onClick={(e) => props.onMore?.(row.id, (e.currentTarget as HTMLElement).getBoundingClientRect())}>
                    {ICON_MORE()}
                  </ActionButton>
                </span>
              </div>
            </div>
          )}
        </For>
        {/* The studies a short pane has no room for: their count, their titles in the tooltip. */}
        <Show when={moreRows().length > 0}>
          <div class="ot-ind-legend-row ot-ind-legend-more" data-qa-id="legend-collapsed-sources" style={{ "background-color": bgAt(props.bgColor, props.bgOpacity) }}>
            <span class="ot-ind-legend-title" title={moreRows().map(fullTitle).join(", ")}>+{moreRows().length}</span>
          </div>
        </Show>
        <Show when={props.onToggleCollapsed && (props.rows.length > 1 || props.mainPane)}>
          <LegendToggler count={props.rows.length} collapsed={!!props.collapsed} bgColor={props.bgColor} onToggle={() => props.onToggleCollapsed?.()} />
        </Show>
      </div>
    </Show>
    <Show when={panel() && panelError()}>
      {(err) => (
        <StudyStatusPanel kind={err().kind} icon={errorIcon(err())} title={err().title} text={err().message}
          anchor={panel()!.anchor} onClose={() => setPanel(null)} />
      )}
    </Show>
    <Show when={panel() && panelOpened()}>
      {(id) => (
        <StudyStatusPanel kind="opened" icon={ICON_SOURCE()} title={OPENED_TITLE} text={OPENED_TEXT}
          action={{ label: "Go there now", onClick: () => props.onSource?.(id()) }}
          anchor={panel()!.anchor} onClose={() => setPanel(null)} />
      )}
    </Show>
  </>);
}

/** Indicators legend toggler (reference app): under the studies, a button on
 *  the chart background at 80 % with the arrow (up while open) and, collapsed,
 *  the number of studies (from two). Shown on the price pane from one study,
 *  on the other panes from two. */
function LegendToggler(p: { count: number; collapsed: boolean; bgColor?: string; onToggle: () => void }) {
  const title = () =>
    p.collapsed
      ? (p.count === 1 ? "Show indicator legend" : "Show indicators legend")
      : (p.count === 1 ? "Hide indicator legend" : "Hide indicators legend");
  return (
    <div class="ot-ind-legend-toggler-wrap" data-qa-id="legend-toggler-wrapper">
      <Tooltip text={title()} side="bottom">
        <button
          type="button"
          class="ot-ind-legend-toggler"
          classList={{ "is-closed": p.collapsed, "is-single": p.count <= 1 }}
          style={{ "background-color": bgAt(p.bgColor, 80) }}
          aria-label={title()}
          data-qa-id="legend-toggler"
          onClick={(e) => {
            e.stopPropagation();
            p.onToggle();
          }}
        >
          <span class="ot-ind-legend-toggler-arrow">
            {iconNode("glyph-caret-down-15", { "aria-hidden": "true" })}
          </span>
          <Show when={p.collapsed && p.count > 1}>
            <span class="ot-ind-legend-toggler-count" data-qa-id="legend-collapsed-sources-counter">{p.count}</span>
          </Show>
        </button>
      </Tooltip>
    </div>
  );
}
