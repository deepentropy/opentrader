/*
 * Visibility tab of the study Settings dialog: the intervals visibility matrix (same as the drawing Visibility tab).
 * Ticks and Ranges are a check box; Seconds .. Months a check box, from (100 px), a range slider and to (100 px).
 */
import { For, createSignal, type JSX } from "solid-js";
import type { UnitVisibility } from "lightweight-charts-drawing/core/types";
import { CheckBox, NumberField } from "../../../components/form";
import { RangeSlider } from "../../../components/Sliders";
import { VIS_UNITS } from "../interval-visibility-mode";
import type { SettingsCx } from "./context";

/** One Visibility row: check + from / slider / to (50 px row, fields
 *  100 x 34, slider 109 px, 8 px before "to"). The slider moves the fields
 *  while dragging and commits on release. */
export function UnitRow(props: { label: string; max: number; unit: UnitVisibility; onChange: (u: UnitVisibility) => void }) {
  const [live, setLive] = createSignal<{ from: number; to: number } | null>(null);
  const clamp = (n: number) => Math.max(1, Math.min(props.max, Math.round(n)));
  const setField = (field: "from" | "to", v: string) => {
    const n = parseFloat(v);
    if (!Number.isFinite(n)) return;
    let from = field === "from" ? clamp(n) : props.unit.from;
    let to = field === "to" ? clamp(n) : props.unit.to;
    if (from > to) { if (field === "from") to = from; else from = to; }
    props.onChange({ ...props.unit, from, to });
  };
  const num = () => ({ min: 1, max: props.max, step: 1, int: true });
  return (
    <>
      <div class="cp3-cell cp3-label">
        <div class="cp3-label-inner">
          <CheckBox checked={props.unit.on} onToggle={() => props.onChange({ ...props.unit, on: !props.unit.on })} />
          <span class="cp3-title" onClick={() => props.onChange({ ...props.unit, on: !props.unit.on })}>{props.label}</span>
        </div>
      </div>
      <div class="cp3-cell cp3-controls ind3-vis-controls">
        <NumberField value={String(live()?.from ?? props.unit.from)} disabled={!props.unit.on} num={num()} onChange={(v) => setField("from", v)} />
        <span class="ind3-vis-slider">
          <RangeSlider
            min={1}
            max={props.max}
            from={live()?.from ?? props.unit.from}
            to={live()?.to ?? props.unit.to}
            disabled={!props.unit.on}
            onInput={(from, to) => setLive({ from, to })}
            onCommit={(from, to) => {
              setLive(null);
              if (from !== props.unit.from || to !== props.unit.to) props.onChange({ ...props.unit, from, to });
            }}
          />
        </span>
        <NumberField value={String(live()?.to ?? props.unit.to)} disabled={!props.unit.on} num={num()} onChange={(v) => setField("to", v)} />
      </div>
    </>
  );
}

export function visibilityTab(cx: SettingsCx): JSX.Element {
  const { optDraft, setOptDraft, setUnit } = cx;
  return (
    <div class="ind3-grid">
      <div class="cp3-cell cp3-label is-full">
        <div class="cp3-label-inner">
          <CheckBox checked={optDraft.visibility.ticks} onToggle={() => setOptDraft("visibility", "ticks", (v) => !v)} />
          <span class="cp3-title" onClick={() => setOptDraft("visibility", "ticks", (v) => !v)}>Ticks</span>
        </div>
      </div>
      <For each={VIS_UNITS}>
        {([key, label, max]) => (
          <UnitRow label={label} max={max} unit={optDraft.visibility[key] as UnitVisibility} onChange={(u) => setUnit(key, u)} />
        )}
      </For>
      <div class="cp3-cell cp3-label is-full">
        <div class="cp3-label-inner">
          <CheckBox checked={optDraft.visibility.ranges} onToggle={() => setOptDraft("visibility", "ranges", (v) => !v)} />
          <span class="cp3-title" onClick={() => setOptDraft("visibility", "ranges", (v) => !v)}>Ranges</span>
        </div>
      </div>
    </div>
  );
}
