import { translateWith } from "../../i18n/translator";
/*
 * IndicatorSettingsDialog — the study "Settings" modal opened from the studies
 * legend gear (IndicatorLegend -> onSettings). Generic over the indicator
 * registry: every field is derived from the entry's `inputConfig` (Inputs tab)
 * and `plotConfig` (Style tab), so each indicator gets a working dialog with
 * no per-indicator code.
 *
 * Look: width fits the content, header 68 px (title 20/600), underlined tabs
 * 16/600 with a 4 px #F2F2F2 bar on a 4 px #4A4A4A track, rows of 34 px
 * controls (white check boxes, outlined selects / number fields, boxed colour
 * swatches), footer "Defaults" menu + Cancel / Ok. The controls are the chart
 * Settings dialog's. Edits a local draft; Cancel discards, Ok commits.
 *
 * This file holds the dialog itself: the tab bar, the drafts, the preview, Ok / Cancel and the "Defaults" menu.
 * Each tab's rows are in indicator-settings/ (inputs-tab, style-tab, visibility-tab), handed the drafts through one
 * context; the strategy Properties tab is StrategyPropertiesTab.tsx.
 */
import { For, Show, createEffect, createSignal, on } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import type { PlotConfig } from "lightweight-charts-indicators";
import type { PlotDefaultVisible } from "./indicators/volume";
import type { IndicatorStyleOverrides } from "./indicators/indicator-layer";
import { Button } from "../../components/Button";
import { Chevron } from "../../components/form/glyphs";
import { Menu, MenuItem, MenuSeparator } from "../../components/Menu";
import { createPopover } from "../../components/popover";
import { Dialog } from "../../components/Dialog";
import type { IntervalVisibility, UnitVisibility } from "lightweight-charts-drawing/core/types";
import { cloneIndicatorOptions, defaultIndicatorOptions, type IndicatorOptions } from "./indicators/indicator-options";
import type { StrategyProperties } from "../../backtester/types";
import { DEFAULT_STRATEGY_STYLE, PROPERTIES_INPUT, STYLE_INPUT, type StrategyStyle } from "./indicators/strategy-entries";
import { StrategyPropertiesTab } from "./StrategyPropertiesTab";
import { defaultVbpStyle, vbpStyleEdits, vbpStyleOf, type VbpStyle } from "./profiles/vbp-style";
import { defaultTpoStyle, tpoStyleEdits, tpoStyleOf, type TpoStyle } from "./profiles/tpo-style";
import * as kv from "../../data/kv";
import { matchInputs, parseSettingsFile, settingsFile, settingsFileName } from "../../data/study-settings-file";
import { showNotice } from "../../components/Dialogs";
import { saveFile } from "../../data/save-file";
import type { StyleItem } from "./indicators/style-outputs";
import type { PlotStyleOverride } from "./indicators/indicator-layer";
import { SymbolSearchDialog } from "../header/SymbolSearchDialog";
import { isFullSymbol } from "../../data/symbol-name";
import { toFullSymbol } from "../../data/datafeed";
import type { DialogTab, IndicatorSettingsProps, Next, SettingsCx } from "./indicator-settings/context";
import { paletteOf, seedWidth, type StyleRow } from "./indicator-settings/style-rows";
import { inputsTab } from "./indicator-settings/inputs-tab";
import { profileStyleTab, strategyStyleTab, styleTab, tpoTabs } from "./indicator-settings/style-tab";
import { visibilityTab } from "./indicator-settings/visibility-tab";

export type { DialogInput, DialogTab, ProfileDialogConfig, StrategyDialogConfig } from "./indicator-settings/context";

/** Last tab clicked in a strategy's settings (the reference app setting
 *  properties_dialog.active_tab.study): the dialog opens on it unless the
 *  caller asks for a tab (report toolbar gear = Properties). */
const TAB_KEY = "ot:strategy-settings:tab";

export function IndicatorSettingsDialog(props: IndicatorSettingsProps) {
  // Plots shown in the Style tab — every plot except the registry's explicitly
  // hidden helpers (display:'none'), which aren't user-facing.
  // every plot listed in the Style tab, hidden-by-default ones too (they start unchecked)
  const stylePlots = props.plotConfig.filter((p) => (p as { editable?: boolean }).editable !== false);
  // Every output of the Style tab, in the reference order; the line plots are the ones above.
  const items = (): StyleItem[] => props.styleItems ?? stylePlots.map((def) => ({ kind: "plot", key: def.id, def }));
  const otherItems = () => items().filter((i): i is Exclude<StyleItem, { kind: "plot" }> => i.kind !== "plot");
  const valueRows = () => props.valueRows ?? { precision: true, values: true, inputs: true };

  // The Inputs tab only with inputs a user can edit (reference).
  const hasInputs = props.inputConfig.some((c) => !c.hidden);
  const tabs = (): DialogTab[] =>
    (props.inputsOnly ? ["inputs"] as DialogTab[] : props.strategy ? ["inputs", "properties", "style", "visibility"] as DialogTab[] : props.tpo ? ["inputs", "style", "volume", "visibility"] as DialogTab[] : ["inputs", "style", "visibility"] as DialogTab[])
      .filter((t) => t !== "inputs" || hasInputs || !!props.extraRows);
  const TAB_TITLES: Record<DialogTab, string> = { inputs: "Inputs", properties: "Properties", style: "Style", volume: "Volume profile", visibility: "Visibility" };
  const stored = props.strategy ? (kv.getItem(TAB_KEY) as DialogTab | null) : null;
  const [tab, setTabRaw] = createSignal<DialogTab>(
    props.initialTab && tabs().includes(props.initialTab) ? props.initialTab : stored && tabs().includes(stored) ? stored : tabs()[0],
  );
  const setTab = (t: DialogTab) => {
    setTabRaw(t);
    if (props.strategy) kv.setItem(TAB_KEY, t);
  };
  // Strategy drafts: properties and trade-mark style.
  const [propDraft, setPropDraft] = createStore<StrategyProperties>({ ...(props.strategy?.properties ?? ({} as StrategyProperties)) });
  const [stratStyle, setStratStyle] = createStore<StrategyStyle>({ ...(props.strategy?.style ?? DEFAULT_STRATEGY_STYLE) });

  // Working copies, seeded from the study's current inputs + plot styles.
  const [inputDraft, setInputDraft] = createStore<Record<string, unknown>>({ ...props.inputs });
  const [styleDraft, setStyleDraft] = createStore<Record<string, StyleRow>>(
    Object.fromEntries(
      stylePlots.map((p) => {
        const ov = props.styles[p.id];
        return [p.id, {
          color: ov?.color ?? p.color,
          lineWidth: ov?.lineWidth ?? seedWidth(p.lineWidth),
          lineStyle: ov?.lineStyle ?? p.linestyle ?? "solid",
          visible: ov?.visible ?? (p as PlotConfig & PlotDefaultVisible).defaultVisible ?? p.display !== "none",
          plotType: ov?.plotType ?? p.style ?? "line",
          priceLine: ov?.priceLine ?? false,
          ...(paletteOf(p) ? { palette: paletteOf(p)!.map((c, i) => ov?.palette?.[i] ?? c.color) } : {}),
        } as StyleRow];
      }),
    ),
  );

  // The other outputs' overrides (shapes, colours, candles, hlines, fills, drawings), by style key.
  const [outDraft, setOutDraft] = createStore<Record<string, PlotStyleOverride>>(
    Object.fromEntries(otherItems().map((i) => [i.key, { ...(props.styles[i.key] ?? {}) }])),
  );
  const setOut = (key: string, patch: Partial<PlotStyleOverride>) => setOutDraft(key, (o) => ({ ...o, ...patch }));
  const setOutPalette = (key: string, field: "palette" | "wickPalette" | "borderPalette", i: number, color: string, size: number) =>
    setOutDraft(key, (o) => {
      const list = [...(o[field] ?? new Array<string | undefined>(size).fill(undefined))] as string[];
      list[i] = color;
      return { ...o, [field]: list };
    });

  // Volume profile / TPO style (stored with the inputs).
  const [vbpDraft, setVbpDraft] = createStore<VbpStyle>(vbpStyleOf(props.inputs, props.profile?.placement ?? "Left"));
  const [tpoDraft, setTpoDraft] = createStore<TpoStyle>(tpoStyleOf(props.inputs));

  // Style-tab output / input options + the Visibility matrix.
  const [optDraft, setOptDraft] = createStore<IndicatorOptions>(cloneIndicatorOptions(props.options));
  const setUnit = (key: keyof IntervalVisibility, u: UnitVisibility) => setOptDraft("visibility", key, u as never);

  const current = (): Next => {
    const styles: IndicatorStyleOverrides = {};
    for (const id of Object.keys(styleDraft)) styles[id] = { ...styleDraft[id] };
    for (const key of Object.keys(outDraft)) {
      const ov = outDraft[key];
      if (Object.keys(ov).length) styles[key] = JSON.parse(JSON.stringify(ov));
    }
    const inputs: Record<string, unknown> = { ...inputDraft };
    if (props.strategy) {
      // Properties are stored as the difference from the script values.
      const diff: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(propDraft)) if ((props.strategy.defaults as unknown as Record<string, unknown>)[k] !== v) diff[k] = v;
      inputs[PROPERTIES_INPUT] = diff;
      inputs[STYLE_INPUT] = { ...stratStyle };
    }
    if (props.profile) {
      const developing = ["developingPoc", "developingVAHigh", "developingVALow"].some((id) => styleDraft[id]?.visible);
      inputs[STYLE_INPUT] = vbpStyleEdits({ ...JSON.parse(JSON.stringify(vbpDraft)), developing }, props.profile.placement);
    }
    if (props.tpo) inputs[STYLE_INPUT] = tpoStyleEdits(JSON.parse(JSON.stringify(tpoDraft)));
    return { inputs, styles, options: cloneIndicatorOptions(optDraft) };
  };
  // Reference: the draft is drawn on the chart while the dialog is open; Ok, the close button, Escape and a click
  // outside keep it (applied once, nothing when unchanged); Cancel puts the study back.
  const initial = JSON.stringify(current());
  let previewed = false;
  createEffect(
    on(
      () => JSON.stringify(current()),
      (now) => {
        if (now === initial && !previewed) return;
        previewed = true;
        props.onPreview?.(JSON.parse(now) as Next);
      },
      { defer: true },
    ),
  );
  const ok = () => {
    props.onOk?.();
    if (JSON.stringify(current()) !== initial) props.onApply(current());
    else if (previewed) props.onPreview?.(null);
    props.onClose();
  };
  const cancel = () => {
    if (previewed) props.onPreview?.(null);
    props.confirmInputs?.onCancel();
    props.onClose();
  };
  // "Defaults" menu: Reset settings / Save as default (the reference app), then Export settings… / Import settings…
  // (a JSON file, ../../data/study-settings-file). Opens upward from the footer button.
  const [defaultsOpen, setDefaultsOpen] = createSignal(false);
  let defaultsBtn: HTMLButtonElement | undefined;
  // Escape is left to the dialog (it closes with the menu open).
  const defaultsMenu = createPopover(() => defaultsBtn, {
    onClose: () => setDefaultsOpen(false),
    placement: false,
    active: defaultsOpen,
    press: "mousedown",
    escape: "none",
    on: { target: "window", capture: true },
  });
  /** The dialog's values as a settings file (strategy properties in full). */
  const exportSettings = () => {
    const file = settingsFile(props.title, current(), props.strategy ? ({ ...propDraft } as StrategyProperties) : undefined);
    void saveFile(settingsFileName(props.title), JSON.stringify(file, null, 2), "application/json");
  };
  let importInput: HTMLInputElement | undefined;
  // Read here, in the dialog's scope: read from the file input's handler (no owner) or after the file's await, some
  // of these props build computations no owner disposes, which then read the closed dialog.
  const importCtx = { inputConfig: props.inputConfig, strategy: props.strategy, profile: props.profile, tpo: props.tpo, title: props.title };
  /** Fill the dialog from a settings file: the inputs the script still has, the outputs it still draws, the options;
   *  Ok applies them. */
  const importSettings = async (fileObj: File) => {
    const { inputConfig, strategy, profile, tpo, title } = importCtx;
    let file;
    try {
      file = parseSettingsFile(await fileObj.text());
    } catch (e) {
      showNotice({ title: "Import settings", text: e instanceof Error ? e.message : String(e) });
      return;
    }
    const { inputs, skipped } = matchInputs(inputConfig as { id: string; title?: string; defval: unknown }[], file.inputs);
    setInputDraft(inputs);
    const style = file.inputs[STYLE_INPUT];
    if (strategy) {
      if (file.properties) {
        const known = Object.keys(strategy.defaults);
        setPropDraft(Object.fromEntries(Object.entries(file.properties).filter(([k]) => known.includes(k))) as Partial<StrategyProperties>);
      }
      if (style && typeof style === "object") setStratStyle({ ...DEFAULT_STRATEGY_STYLE, ...(style as Partial<StrategyStyle>) });
    }
    if (profile && style) setVbpDraft(vbpStyleOf(file.inputs, profile.placement));
    if (tpo && style) setTpoDraft(tpoStyleOf(file.inputs));
    for (const [key, ov] of Object.entries(file.styles ?? {})) {
      if (!ov || typeof ov !== "object") continue;
      if (key in styleDraft) setStyleDraft(key, (row) => ({ ...row, ...(ov as Partial<StyleRow>) }));
      else if (key in outDraft) setOutDraft(key, JSON.parse(JSON.stringify(ov)) as PlotStyleOverride);
    }
    if (file.options && typeof file.options === "object") setOptDraft(cloneIndicatorOptions({ ...cloneIndicatorOptions(optDraft), ...(file.options as IndicatorOptions) }));
    const notes: string[] = [];
    if (file.study && file.study !== title) notes.push(`The file holds the settings of "${file.study}".`);
    if (skipped.length) notes.push(`Not imported (not in this script, or of another type): ${skipped.join(", ")}.`);
    if (notes.length) showNotice({ title: "Import settings", text: translateWith("{0} Click Ok to apply the other settings.", notes.join(" ")) });
  };
  const reset = () => {
    const inputs: Record<string, unknown> = {};
    for (const cfg of props.inputConfig) inputs[cfg.id] = cfg.defval;
    setInputDraft(inputs);
    if (props.strategy) {
      setPropDraft({ ...props.strategy.defaults });
      setStratStyle({ ...DEFAULT_STRATEGY_STYLE });
    }
    if (props.profile) setVbpDraft(defaultVbpStyle(props.profile.placement));
    if (props.tpo) setTpoDraft(defaultTpoStyle());
    setOutDraft(reconcile(Object.fromEntries(Object.keys(outDraft).map((key) => [key, {}]))));
    for (const p of stylePlots) {
      setStyleDraft(p.id, { color: p.color, lineWidth: seedWidth(p.lineWidth), lineStyle: p.linestyle ?? "solid", visible: (p as PlotConfig & PlotDefaultVisible).defaultVisible ?? p.display !== "none", plotType: p.style ?? "line", priceLine: false, palette: paletteOf(p)?.map((c) => c.color) });
    }
    setOptDraft(defaultIndicatorOptions());
  };

  const istr = (id: string) => String(inputDraft[id] ?? "");
  // The symbol input whose symbol search is open.
  const [symbolSearch, setSymbolSearch] = createSignal<string | null>(null);

  // What the tabs (indicator-settings/*-tab.tsx) read and edit.
  const cx: SettingsCx = {
    props,
    tab,
    stylePlots,
    items,
    otherItems,
    valueRows,
    inputDraft,
    setInputDraft,
    istr,
    setSymbolSearch,
    styleDraft,
    setStyleDraft,
    outDraft,
    setOut,
    setOutPalette,
    vbpDraft,
    setVbpDraft,
    tpoDraft,
    setTpoDraft,
    optDraft,
    setOptDraft,
    setUnit,
    stratStyle,
    setStratStyle,
  };

  return (
    <Dialog
      look="settings"
      titleClass="cp3-header-title ind3-title"
      layerClass="settings-backdrop"
      backdrop="close"
      inline
      class="settings-dialog ind3-dialog"
      data-qa-id="indicator-properties-dialog"
      label={translateWith("{0} settings", props.title)}
      title={props.title}
      onClose={props.confirmInputs ? cancel : ok}
      // Escape / Enter in the bubble phase: popovers (menus, colour panel) take their own Escape first (they stop it
      // in the capture phase). Enter in a field is the field's; the symbol search takes both.
      keys={{ capture: false }}
      onEscape={() => (symbolSearch() ? false : props.confirmInputs ? cancel() : ok())}
      // Confirm Inputs: Enter does not apply (reference).
      onEnter={(e) => (props.confirmInputs || symbolSearch() || e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement ? false : ok())}
    >
      {/* Underline tabs (study dialog: a top bar, not the left rail). */}
      <div class="ind3-tabs" role="tablist">
        <For each={tabs()}>
          {(t) => (
            <button type="button" role="tab" aria-selected={tab() === t} class={`ind3-tab${tab() === t ? " is-active" : ""}`} onClick={() => setTab(t)}>{TAB_TITLES[t]}</button>
          )}
        </For>
      </div>

      <div class="ind3-content">
        {/* ── Inputs ── */}
        <Show when={tab() === "inputs"}>{inputsTab(cx)}</Show>

        {/* ── Properties (strategies) ── */}
        <Show when={tab() === "properties" && props.strategy}>
          {(st) => (
            <StrategyPropertiesTab
              value={propDraft}
              chartCurrency={st().chartCurrency}
              interval={st().interval}
              chartStyle={st().chartStyle}
              historyTicks={st().historyTicks}
              onChange={(patch) => setPropDraft(patch)}
            />
          )}
        </Show>

        {/* ── Style (strategies) ── */}
        <Show when={tab() === "style" && props.strategy}>{strategyStyleTab(cx)}</Show>

        {/* ── Style / Volume profile (time price opportunity) ── */}
        <Show when={(tab() === "style" || tab() === "volume") && props.tpo}>{tpoTabs(cx)}</Show>

        {/* ── Style (volume profiles) ── */}
        <Show when={tab() === "style" && props.profile}>{(pf) => profileStyleTab(cx, pf)}</Show>

        {/* ── Style ── */}
        <Show when={tab() === "style" && !props.strategy && !props.profile && !props.tpo}>{styleTab(cx)}</Show>

        {/* ── Visibility ── */}
        <Show when={tab() === "visibility"}>{visibilityTab(cx)}</Show>
      </div>

      <footer class="cp3-footer">
        <div class="settings-defaults" style={props.confirmInputs ? { visibility: "hidden" } : undefined}>
          <button
            ref={defaultsBtn}
            type="button"
            class="cp3-template"
            aria-haspopup="menu"
            aria-expanded={defaultsOpen()}
            onClick={() => setDefaultsOpen(!defaultsOpen())}
          >
            Defaults <span class="cp3-select-caret"><Chevron /></span>
          </button>
          <Show when={defaultsOpen()}>
            <Menu ref={defaultsMenu} look="rounded" class="cp3-menu settings-template-menu settings-defaults-menu" role="menu">
              <MenuItem as="div" role="menuitem" onClick={() => { reset(); setDefaultsOpen(false); }}>
                Reset settings
              </MenuItem>
              <Show when={!props.inputsOnly}>
                <MenuItem as="div" role="menuitem" onClick={() => { props.onSaveAsDefault(current()); setDefaultsOpen(false); }}>
                  Save as default
                </MenuItem>
              </Show>
              <MenuSeparator role="separator" />
              <MenuItem as="div" role="menuitem" onClick={() => { exportSettings(); setDefaultsOpen(false); }}>
                Export settings…
              </MenuItem>
              <MenuItem as="div" role="menuitem" onClick={() => { importInput?.click(); setDefaultsOpen(false); }}>
                Import settings…
              </MenuItem>
            </Menu>
          </Show>
          <input
            ref={importInput}
            type="file"
            accept=".json,application/json"
            style={{ display: "none" }}
            onChange={(e) => {
              const f = e.currentTarget.files?.[0];
              if (f) void importSettings(f);
              e.currentTarget.value = "";
            }}
          />
        </div>
        <div class="cp3-footer-actions">
          <Button tone="outline" textSize={14} onClick={() => cancel()}>Cancel</Button>
          <Button tone="primary" textSize={14} data-qa-id="submit-button" onClick={ok}>{props.inputsOnly ? "Apply" : "Ok"}</Button>
        </div>
      </footer>
      <Show when={symbolSearch()} keyed>
        {(id) => (
          <SymbolSearchDialog
            activeSymbol={istr(id) || undefined}
            onSelect={(s) => {
              // "EXCHANGE:TICKER", as request.security takes it.
              if (isFullSymbol(s)) setInputDraft(id, s.toUpperCase());
              else void toFullSymbol(s).then((full) => setInputDraft(id, full.toUpperCase()), () => {});
            }}
            onClose={() => setSymbolSearch(null)}
          />
        )}
      </Show>
    </Dialog>
  );
}
