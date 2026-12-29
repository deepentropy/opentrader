/*
 * Visibility page of the drawing Settings dialog: the per-interval
 * visibility matrix (Ticks, one row per unit with a from / to range,
 * Ranges) and its range slider.
 */
import { createSignal, For, type JSX } from "solid-js";
import { DEFAULT_VISIBILITY, type Drawing, type IntervalVisibility, type UnitVisibility } from "lightweight-charts-drawing/core/types";
import { CheckField } from "../../../components/form";
import { RangeSlider } from "../../../components/Sliders";
import { type SettingsCx } from "./context";
import { VIS_UNITS } from "../../chart/interval-visibility-mode";

export function visibilityTab(cx: SettingsCx): JSX.Element {
  const { props } = cx;
  // Visibility tab (per-interval matrix). Reads fall back to the full
  // default matrix; the first edit materialises the field on the drawing.
  const vis = (): IntervalVisibility => props.drawing.visibility ?? DEFAULT_VISIBILITY;
  function patchVisibility(patch: Partial<IntervalVisibility>) {
    props.onUpdate({ ...props.drawing, visibility: { ...vis(), ...patch } } as Drawing);
  }
  return (
    <>
      {/* Matrix: checkbox + from/to inputs per unit row; Ticks and
          Ranges carry the checkbox only. 50px row pitch, 70×28 inputs.
          Lock/Hide moved out (toolbar + context menu). */}
      <CheckField variant="drawing"
        checked={vis().ticks}
        onChange={(v) => patchVisibility({ ticks: v })}
        label="Ticks"
      />
      <For
        each={VIS_UNITS}
      >
        {([key, label, max]) => (
          <UnitVisibilityRow
            label={label}
            max={max}
            unit={vis()[key] as UnitVisibility}
            onChange={(u) => patchVisibility({ [key]: u } as Partial<IntervalVisibility>)}
          />
        )}
      </For>
      <CheckField variant="drawing"
        checked={vis().ranges}
        onChange={(v) => patchVisibility({ ranges: v })}
        label="Ranges"
      />
    </>
  );
}

/** One Visibility-matrix row: enable checkbox + a from/to range inside the
 *  unit (clamped to 1..max, from ≤ to on commit). */
export function UnitVisibilityRow(props: {
  label: string;
  max: number;
  unit: UnitVisibility;
  onChange: (u: UnitVisibility) => void;
}) {
  const clamp = (n: number) => Math.max(1, Math.min(props.max, n));
  // Slider drag in progress: the fields follow it, the drawing is updated
  // on release.
  const [live, setLive] = createSignal<{ from: number; to: number } | null>(null);
  const commit = (field: "from" | "to", raw: string, el: HTMLInputElement) => {
    const n = parseInt(raw, 10);
    if (!Number.isFinite(n)) { el.value = String(props.unit[field]); return; }
    let from = field === "from" ? clamp(n) : props.unit.from;
    let to = field === "to" ? clamp(n) : props.unit.to;
    if (from > to) { if (field === "from") to = from; else from = to; }
    props.onChange({ ...props.unit, from, to });
  };
  return (
    <div class="drawing-settings-row drawing-settings-vis-row">
      <CheckField
        variant="drawing"
        class="drawing-settings-vis-check"
        checked={props.unit.on}
        onChange={(on) => props.onChange({ ...props.unit, on })}
        label={props.label}
      />
      <div class="drawing-settings-row-inputs drawing-settings-vis-range">
        <input
          type="text"
          class="drawing-settings-input"
          aria-label={`${props.label} from`}
          disabled={!props.unit.on}
          value={String(live()?.from ?? props.unit.from)}
          onChange={(e) => commit("from", e.currentTarget.value, e.currentTarget)}
        />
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
        <input
          type="text"
          class="drawing-settings-input"
          aria-label={`${props.label} to`}
          disabled={!props.unit.on}
          value={String(live()?.to ?? props.unit.to)}
          onChange={(e) => commit("to", e.currentTarget.value, e.currentTarget)}
        />
      </div>
    </div>
  );
}
