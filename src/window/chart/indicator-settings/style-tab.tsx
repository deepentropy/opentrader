/*
 * Style tab of the study Settings dialog, one function per kind of study:
 *  - a study: one row group per output in the reference order (style-outputs.ts): a line plot = visible check box,
 *    colour, thickness and line style (the last two are in the colour panel), plot type; the other outputs
 *    (../StyleOutputRows); the drawing groups under "Graphic objects"; then "Output values" and "Input values";
 *  - a strategy: the same outputs, then the trade marks on the price pane and "Input values";
 *  - a volume profile study: the profile rows, its lines, the developing POC / VA plots, the histogram box, then the
 *    study options (no Precision row);
 *  - the time price opportunity study: its Style tab and its Volume profile tab, which share their rows.
 */
import { For, Show, type Accessor, type JSX } from "solid-js";
import type { PlotConfig } from "lightweight-charts-indicators";
import { CheckBox, ColorControl, NumberField, SelectControl } from "../../../components/form";
import { TransparencySlider } from "../../../components/Sliders";
import { PRECISION_OPTIONS } from "../indicators/indicator-options";
import type { VbpLine } from "../profiles/vbp-style";
import { OutputRows } from "../StyleOutputRows";
import type { ProfileDialogConfig, SettingsCx } from "./context";
import { PlotTypeControl } from "./plot-type-control";
import { selectWidth } from "./select-width";
import { LINE_STYLES, hasLineStyle, paletteOf } from "./style-rows";

/** Full-width 34 px check row (Style-tab output / input options). */
function checkRow(label: string, checked: () => boolean, toggle: () => void) {
  return (
    <div class="cp3-cell cp3-label is-full ind3-check-row">
      <div class="cp3-label-inner">
        <CheckBox checked={checked()} onToggle={toggle} />
        <span class="cp3-title" onClick={toggle}>{label}</span>
      </div>
    </div>
  );
}

/** The rows the Style tab of a study and of a strategy share: the outputs, and the value options under them. */
function outputRows(cx: SettingsCx) {
  const { styleDraft, setStyleDraft, outDraft, setOut, setOutPalette, items, valueRows, optDraft, setOptDraft } = cx;

  /** The plot's line style for the colour control; undefined (no choice shown) for a plot type without a line. */
  const lineStyleIndex = (p: PlotConfig) =>
    hasLineStyle(styleDraft[p.id].plotType) ? LINE_STYLES.indexOf(styleDraft[p.id].lineStyle) : undefined;

  /** A palette plot (Volume): its visible check row, then one colour row per
   *  palette entry (the first also holds the plot type button). */
  const paletteRows = (p: PlotConfig) => (
    <>
      <div class="cp3-cell cp3-label is-full">
        <div class="cp3-label-inner">
          <CheckBox checked={styleDraft[p.id].visible} onToggle={() => setStyleDraft(p.id, "visible", (v) => !v)} />
          <span class="cp3-title" onClick={() => setStyleDraft(p.id, "visible", (v) => !v)}>{p.title}</span>
        </div>
      </div>
      <For each={paletteOf(p) ?? []}>
        {(c, i) => (
          <>
            <div class="cp3-cell cp3-label is-offset">
              <div class="cp3-label-inner"><span class="cp3-title">{c.name}</span></div>
            </div>
            <div class="cp3-cell cp3-controls">
              <ColorControl
                color={styleDraft[p.id].palette?.[i()] ?? c.color}
                width={styleDraft[p.id].lineWidth}
                style={lineStyleIndex(p)}
                onChange={(patch) => {
                  if (patch.color) setStyleDraft(p.id, "palette", i(), patch.color);
                  if (patch.width !== undefined) setStyleDraft(p.id, "lineWidth", Math.max(1, Math.min(4, Math.round(patch.width))));
                  if (patch.style !== undefined) setStyleDraft(p.id, "lineStyle", LINE_STYLES[patch.style]);
                }}
              />
              <Show when={i() === 0}>
                <PlotTypeControl
                  value={styleDraft[p.id].plotType}
                  priceLine={styleDraft[p.id].priceLine}
                  onPick={(t) => setStyleDraft(p.id, "plotType", t)}
                  onPriceLine={(v) => setStyleDraft(p.id, "priceLine", v)}
                />
              </Show>
            </div>
          </>
        )}
      </For>
    </>
  );
  /** One line plot: visible check box, colour + thickness + line style, plot type (palette plots: a row per palette
   *  colour). */
  const plotRow = (p: PlotConfig) => (
    <Show when={!paletteOf(p)} fallback={paletteRows(p)}>
      <div class="cp3-cell cp3-label">
        <div class="cp3-label-inner">
          <CheckBox checked={styleDraft[p.id].visible} onToggle={() => setStyleDraft(p.id, "visible", (v) => !v)} />
          <span class="cp3-title" onClick={() => setStyleDraft(p.id, "visible", (v) => !v)}>{p.title}</span>
        </div>
      </div>
      <div class="cp3-cell cp3-controls">
        <ColorControl
          color={styleDraft[p.id].color}
          width={styleDraft[p.id].lineWidth}
          style={lineStyleIndex(p)}
          onChange={(patch) => {
            if (patch.color) setStyleDraft(p.id, "color", patch.color);
            if (patch.width !== undefined) setStyleDraft(p.id, "lineWidth", Math.max(1, Math.min(4, Math.round(patch.width))));
            if (patch.style !== undefined) setStyleDraft(p.id, "lineStyle", LINE_STYLES[patch.style]);
          }}
        />
        <PlotTypeControl
          value={styleDraft[p.id].plotType}
          priceLine={styleDraft[p.id].priceLine}
          onPick={(t) => setStyleDraft(p.id, "plotType", t)}
          onPriceLine={(v) => setStyleDraft(p.id, "priceLine", v)}
        />
      </div>
    </Show>
  );
  /** The output rows of the Style tab: plots and other outputs, then the drawing groups under their title. */
  const outputRowsJsx = () => (
    <For each={items()}>
      {(item, i) => (
        <>
          <Show when={item.kind === "drawing" && items()[i() - 1]?.kind !== "drawing"}>
            <div class={`cp3-section ind3-section${i() === 0 ? " is-first" : " ind3-after-plots"}`}>Graphic objects</div>
          </Show>
          {item.kind === "plot" ? (
            plotRow(item.def)
          ) : (
            <OutputRows
              item={item}
              ov={outDraft[item.key] ?? {}}
              set={(patch) => setOut(item.key, patch)}
              setPalette={(field, k, color, size) => setOutPalette(item.key, field, k, color, size)}
            />
          )}
        </>
      )}
    </For>
  );
  /** "Output values" (Precision; labels on the price scale and values in the status line for outputs with values)
   *  and "Input values" (Inputs in status line), as the study has them. `first`: nothing above. */
  const valueRowsJsx = (first: boolean) => (
    <>
      <Show when={valueRows().precision}>
        <div class={`cp3-section ind3-section${first ? " is-first" : " ind3-after-plots"}`}>Output values</div>
        <div class="cp3-cell cp3-label"><div class="cp3-label-inner"><span class="cp3-title">Precision</span></div></div>
        <div class="cp3-cell cp3-controls">
          <SelectControl value={optDraft.precision} options={PRECISION_OPTIONS} width={100} onPick={(v) => setOptDraft("precision", v)} />
        </div>
        <Show when={valueRows().values}>
          {checkRow("Labels on price scale", () => optDraft.labelsOnScale, () => setOptDraft("labelsOnScale", (v) => !v))}
          {checkRow("Values in status line", () => optDraft.valuesInStatusLine, () => setOptDraft("valuesInStatusLine", (v) => !v))}
        </Show>
      </Show>
      <Show when={valueRows().inputs}>
        <div class={`cp3-section ind3-section${first && !valueRows().precision ? " is-first" : valueRows().precision ? "" : " ind3-after-plots"}`}>Input values</div>
        {checkRow("Inputs in status line", () => optDraft.inputsInStatusLine, () => setOptDraft("inputsInStatusLine", (v) => !v))}
      </Show>
    </>
  );
  return { outputRowsJsx, valueRowsJsx };
}

/** Style tab of a study. */
export function styleTab(cx: SettingsCx): JSX.Element {
  const { otherItems, stylePlots } = cx;
  const { outputRowsJsx, valueRowsJsx } = outputRows(cx);
  return (
    <div class="ind3-grid">
      {outputRowsJsx()}
      {valueRowsJsx(otherItems().length + stylePlots.length === 0)}
    </div>
  );
}

/** Style tab of a strategy: its outputs, the trade marks on the price pane, then INPUT VALUES / Inputs in status
 *  line. */
export function strategyStyleTab(cx: SettingsCx): JSX.Element {
  const { stratStyle, setStratStyle } = cx;
  const { outputRowsJsx, valueRowsJsx } = outputRows(cx);
  return (
    <div class="ind3-grid">
      {outputRowsJsx()}
      {checkRow("Trades on chart", () => stratStyle.tradesOnChart, () => setStratStyle("tradesOnChart", (v) => !v))}
      {checkRow("Signal labels", () => stratStyle.signalLabels, () => setStratStyle("signalLabels", (v) => !v))}
      {checkRow("Quantity", () => stratStyle.quantity, () => setStratStyle("quantity", (v) => !v))}
      {valueRowsJsx(false)}
    </div>
  );
}

/** Style tab and Volume profile tab of the time price opportunity study (the one the dialog's tab names). */
export function tpoTabs(cx: SettingsCx): JSX.Element {
  const { tab, inputDraft, setInputDraft, tpoDraft, setTpoDraft, optDraft, setOptDraft } = cx;
  const extendSelect = (inputId: string, disabled: () => boolean) => (
    <SelectControl
      value={inputDraft[inputId] ? "Extend" : "Don't extend"}
      options={["Don't extend", "Extend"]}
      width={100}
      disabled={disabled()}
      onPick={(o) => setInputDraft(inputId, o === "Extend")}
    />
  );
  type LevelKey = "poc" | "poorHigh" | "poorLow" | "singlePrints" | "vah" | "val";
  const level = (label: string, key: LevelKey, inputId: string) => (
    <>
      <div class="cp3-cell cp3-label">
        <div class="cp3-label-inner">
          <CheckBox checked={tpoDraft[key].visible} onToggle={() => setTpoDraft(key, "visible", (v) => !v)} />
          <span class="cp3-title" onClick={() => setTpoDraft(key, "visible", (v) => !v)}>{label}</span>
        </div>
      </div>
      <div class="cp3-cell cp3-controls">
        {extendSelect(inputId, () => !tpoDraft[key].visible)}
        <ColorControl color={tpoDraft[key].color} disabled={!tpoDraft[key].visible} onChange={(p) => { if (p.color) setTpoDraft(key, "color", p.color); }} />
      </div>
    </>
  );
  const check = (label: string, key: "showBlocks" | "showLetters" | "midpoint" | "open" | "close") =>
    checkRow(label, () => tpoDraft[key], () => setTpoDraft(key, (v) => !v));
  type VolKey = "vah" | "val" | "poc";
  const volLine = (label: string, key: VolKey, inputId: string) => (
    <>
      <div class="cp3-cell cp3-label">
        <div class="cp3-label-inner">
          <CheckBox checked={tpoDraft.volume[key].visible} onToggle={() => setTpoDraft("volume", key, "visible", (v) => !v)} />
          <span class="cp3-title" onClick={() => setTpoDraft("volume", key, "visible", (v) => !v)}>{label}</span>
        </div>
      </div>
      <div class="cp3-cell cp3-controls">
        {extendSelect(inputId, () => !tpoDraft.volume[key].visible)}
        <ColorControl
          color={tpoDraft.volume[key].color}
          width={tpoDraft.volume[key].width}
          style={tpoDraft.volume[key].style}
          disabled={!tpoDraft.volume[key].visible}
          onChange={(p) => {
            if (p.color) setTpoDraft("volume", key, "color", p.color);
            if (p.width !== undefined) setTpoDraft("volume", key, "width", Math.max(1, Math.min(4, Math.round(p.width))));
            if (p.style !== undefined) setTpoDraft("volume", key, "style", p.style);
          }}
        />
      </div>
    </>
  );
  return (
    <Show
      when={tab() === "style"}
      fallback={
        <div class="ind3-grid">
          {checkRow("Show volume profile", () => tpoDraft.volume.visible, () => setTpoDraft("volume", "visible", (v) => !v))}
          <div class="cp3-cell cp3-label">
            <div class="cp3-label-inner">
              <CheckBox checked={tpoDraft.volume.showValues} onToggle={() => setTpoDraft("volume", "showValues", (v) => !v)} />
              <span class="cp3-title" onClick={() => setTpoDraft("volume", "showValues", (v) => !v)}>Values</span>
            </div>
          </div>
          <div class="cp3-cell cp3-controls"><ColorControl color={tpoDraft.volume.valuesColor} onChange={(p) => { if (p.color) setTpoDraft("volume", "valuesColor", p.color); }} /></div>
          {volLine("VAH", "vah", "extendVolumeVah")}
          {volLine("VAL", "val", "extendVolumeVal")}
          {volLine("POC", "poc", "extendVolumePoc")}
          <div class="cp3-cell cp3-label"><div class="cp3-label-inner"><span class="cp3-title">Volume</span></div></div>
          <div class="cp3-cell cp3-controls"><ColorControl color={tpoDraft.volume.nonVaColor} onChange={(p) => { if (p.color) setTpoDraft("volume", "nonVaColor", p.color); }} /></div>
          <div class="cp3-cell cp3-label"><div class="cp3-label-inner"><span class="cp3-title">Value area</span></div></div>
          <div class="cp3-cell cp3-controls"><ColorControl color={tpoDraft.volume.vaColor} onChange={(p) => { if (p.color) setTpoDraft("volume", "vaColor", p.color); }} /></div>
          <div class="cp3-cell cp3-label"><div class="cp3-label-inner"><span class="cp3-title">Placement</span></div></div>
          <div class="cp3-cell cp3-controls">
            <SelectControl value={tpoDraft.volume.placement} options={["Left", "Right"]} width={100} onPick={(o) => setTpoDraft("volume", "placement", o as "Left" | "Right")} />
          </div>
        </div>
      }
    >
      <div class="ind3-grid">
        <div class="cp3-section ind3-section is-first">Appearance</div>
        <div class="cp3-cell cp3-label"><div class="cp3-label-inner"><span class="cp3-title">Gradient colors</span></div></div>
        <div class="cp3-cell cp3-controls">
          <For each={[0, 1, 2, 3] as const}>
            {(i) => <ColorControl color={tpoDraft.colors[i]} onChange={(p) => { if (p.color) setTpoDraft("colors", i, p.color); }} />}
          </For>
        </div>
        {check("Blocks", "showBlocks")}
        {check("Letters", "showLetters")}
        <div class="cp3-cell cp3-label"><div class="cp3-label-inner"><span class="cp3-title">Opacity outside VA</span></div></div>
        <div class="cp3-cell cp3-controls"><TransparencySlider class="ind3-tpo-opacity" value={tpoDraft.nonVaOpacity} onChange={(t) => setTpoDraft("nonVaOpacity", t)} /></div>
        <div class="cp3-cell cp3-label">
          <div class="cp3-label-inner">
            <CheckBox checked={tpoDraft.expand} onToggle={() => setTpoDraft("expand", (v) => !v)} />
            <span class="cp3-title" onClick={() => setTpoDraft("expand", (v) => !v)}>Expand blocks</span>
          </div>
        </div>
        <div class="cp3-cell cp3-controls">
          <SelectControl value={tpoDraft.expandMode} options={["All", "Last profile"]} width={100} onPick={(o) => setTpoDraft("expandMode", o as "All" | "Last profile")} />
        </div>
        <div class="cp3-section ind3-section">Lines and labels</div>
        {level("POC", "poc", "extendPOC")}
        {level("Poor high", "poorHigh", "extendPoorHigh")}
        {level("Poor low", "poorLow", "extendPoorLow")}
        {level("Single prints", "singlePrints", "extendSingleprints")}
        {level("VAH", "vah", "extendTpoVah")}
        {level("VAL", "val", "extendTpoVal")}
        {check("TPO Midpoint", "midpoint")}
        {check("Open", "open")}
        {check("Close", "close")}
        <div class="cp3-cell cp3-label">
          <div class="cp3-label-inner">
            <CheckBox checked={tpoDraft.initialBalance} onToggle={() => setTpoDraft("initialBalance", (v) => !v)} />
            <span class="cp3-title" onClick={() => setTpoDraft("initialBalance", (v) => !v)}>Initial Balance Range</span>
          </div>
        </div>
        <div class="cp3-cell cp3-controls">
          <NumberField
            value={String(tpoDraft.ibBlocks)}
            num={{ min: 1, max: 1000, step: 1, int: true }}
            disabled={!tpoDraft.initialBalance}
            onChange={(v) => { const n = parseFloat(v); if (Number.isFinite(n)) setTpoDraft("ibBlocks", Math.round(n)); }}
          />
        </div>
        <div class="cp3-section ind3-section">Input values</div>
        {checkRow("Inputs in status line", () => optDraft.inputsInStatusLine, () => setOptDraft("inputsInStatusLine", (v) => !v))}
      </div>
    </Show>
  );
}

/** Style tab of a volume profile study; `pf`: its placement default and whether it has the histogram box row. */
export function profileStyleTab(cx: SettingsCx, pf: Accessor<ProfileDialogConfig>): JSX.Element {
  const { vbpDraft, setVbpDraft, styleDraft, setStyleDraft, optDraft, setOptDraft } = cx;
  const color = (label: string, get: () => string, set: (c: string) => void) => (
    <>
      <div class="cp3-cell cp3-label is-offset"><div class="cp3-label-inner"><span class="cp3-title">{label}</span></div></div>
      <div class="cp3-cell cp3-controls"><ColorControl color={get()} onChange={(p) => { if (p.color) set(p.color); }} /></div>
    </>
  );
  const line = (label: string, key: "vah" | "val" | "poc") => (
    <>
      <div class="cp3-cell cp3-label">
        <div class="cp3-label-inner">
          <CheckBox checked={vbpDraft[key].visible} onToggle={() => setVbpDraft(key, "visible", (v) => !v)} />
          <span class="cp3-title" onClick={() => setVbpDraft(key, "visible", (v) => !v)}>{label}</span>
        </div>
      </div>
      <div class="cp3-cell cp3-controls">
        <ColorControl
          color={vbpDraft[key].color}
          width={vbpDraft[key].width}
          style={vbpDraft[key].style}
          onChange={(p) =>
            setVbpDraft(key, (l: VbpLine) => ({
              ...l,
              ...(p.color ? { color: p.color } : {}),
              ...(p.width !== undefined ? { width: Math.max(1, Math.min(4, Math.round(p.width))) } : {}),
              ...(p.style !== undefined ? { style: p.style } : {}),
            }))
          }
        />
      </div>
    </>
  );
  /** Developing POC / VA: plot styles (VA = its high and low lines together). */
  const developing = (label: string, ids: string[]) => {
    const toggle = () => {
      const v = !styleDraft[ids[0]].visible;
      for (const id of ids) setStyleDraft(id, "visible", v);
    };
    return (
      <Show when={ids.every((id) => styleDraft[id])}>
        <div class="cp3-cell cp3-label">
          <div class="cp3-label-inner">
            <CheckBox checked={styleDraft[ids[0]].visible} onToggle={toggle} />
            <span class="cp3-title" onClick={toggle}>{label}</span>
          </div>
        </div>
        <div class="cp3-cell cp3-controls">
          <ColorControl
            color={styleDraft[ids[0]].color}
            width={styleDraft[ids[0]].lineWidth}
            onChange={(p) => {
              for (const id of ids) {
                if (p.color) setStyleDraft(id, "color", p.color);
                if (p.width !== undefined) setStyleDraft(id, "lineWidth", Math.max(1, Math.min(4, Math.round(p.width))));
              }
            }}
          />
        </div>
      </Show>
    );
  };
  return (
    <div class="ind3-grid">
      {checkRow("Volume profile", () => vbpDraft.visible, () => setVbpDraft("visible", (v) => !v))}
      <div class="cp3-cell cp3-label is-offset">
        <div class="cp3-label-inner">
          <CheckBox checked={vbpDraft.showValues} onToggle={() => setVbpDraft("showValues", (v) => !v)} />
          <span class="cp3-title" onClick={() => setVbpDraft("showValues", (v) => !v)}>Values</span>
        </div>
      </div>
      <div class="cp3-cell cp3-controls"><ColorControl color={vbpDraft.valuesColor} onChange={(p) => { if (p.color) setVbpDraft("valuesColor", p.color); }} /></div>
      <div class="cp3-cell cp3-label is-offset"><div class="cp3-label-inner"><span class="cp3-title">Width (% of the box)</span></div></div>
      <div class="cp3-cell cp3-controls">
        <NumberField
          value={String(vbpDraft.percentWidth)}
          num={{ min: 1, max: 100, step: 1, int: true }}
          onChange={(v) => { const n = parseFloat(v); if (Number.isFinite(n)) setVbpDraft("percentWidth", Math.round(n)); }}
        />
      </div>
      <div class="cp3-cell cp3-label is-offset"><div class="cp3-label-inner"><span class="cp3-title">Placement</span></div></div>
      <div class="cp3-cell cp3-controls">
        <SelectControl value={vbpDraft.placement} options={["Left", "Right"]} width={selectWidth([vbpDraft.placement])} onPick={(o) => setVbpDraft("placement", o as "Left" | "Right")} />
      </div>
      {color("Up Volume", () => vbpDraft.upColor, (c) => setVbpDraft("upColor", c))}
      {color("Down Volume", () => vbpDraft.downColor, (c) => setVbpDraft("downColor", c))}
      {color("Value Area Up", () => vbpDraft.vaUpColor, (c) => setVbpDraft("vaUpColor", c))}
      {color("Value Area Down", () => vbpDraft.vaDownColor, (c) => setVbpDraft("vaDownColor", c))}
      {line("VAH", "vah")}
      {line("VAL", "val")}
      {line("POC", "poc")}
      {developing("Developing POC", ["developingPoc"])}
      {developing("Developing VA", ["developingVAHigh", "developingVALow"])}
      <Show when={pf().histogramBox}>
        <div class="cp3-cell cp3-label"><div class="cp3-label-inner"><span class="cp3-title">Histogram Box</span></div></div>
        <div class="cp3-cell cp3-controls"><ColorControl color={vbpDraft.boxColor} onChange={(p) => { if (p.color) setVbpDraft("boxColor", p.color); }} /></div>
      </Show>
      {checkRow("Labels on price scale", () => optDraft.labelsOnScale, () => setOptDraft("labelsOnScale", (v) => !v))}
      {checkRow("Values in status line", () => optDraft.valuesInStatusLine, () => setOptDraft("valuesInStatusLine", (v) => !v))}
      <div class="cp3-section ind3-section">Input values</div>
      {checkRow("Inputs in status line", () => optDraft.inputsInStatusLine, () => setOptDraft("inputsInStatusLine", (v) => !v))}
    </div>
  );
}
