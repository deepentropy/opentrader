/*
 * Sliders shared by the settings dialogs (drawings, indicators, chart properties): the transparency of a colour or an
 * image, and the two-thumb range of the visibility rows.
 */
import { createSignal } from "solid-js";
import { fractionFromStart } from "./reading-direction";

/** Transparency control: the Opacity slider without its
 *  input, ot-blue-500, value = transparency (0 = opaque, thumb at the right). */
export function TransparencySlider(props: { value: number; onChange: (t: number) => void; class?: string }) {
  let track: HTMLDivElement | undefined;
  const opacity = () => Math.max(0, Math.min(100, 100 - props.value));
  const setFrom = (clientX: number) => {
    if (!track) return;
    const r = track.getBoundingClientRect();
    const f = Math.max(0, Math.min(1, fractionFromStart(clientX, r)));
    props.onChange(Math.round(100 - 100 * f));
  };
  return (
    <div
      ref={track}
      class={"ot-transparency ot-flip-rtl" + (props.class ? ` ${props.class}` : "")}
      role="slider"
      aria-label="Transparency"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={props.value}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        setFrom(e.clientX);
      }}
      onPointerMove={(e) => { if (e.buttons & 1) setFrom(e.clientX); }}
    >
      <div class="ot-transparency-gradient" />
      <div class="ot-transparency-thumb" style={{ left: `calc((100% - 12px) * ${opacity() / 100})` }} />
    </div>
  );
}

/** Visibility range slider: 10 px track
 *  (#3d3d3d, radius 5, at least 100 px), the #dbdbdb band between two 12 px
 *  thumbs (black, 2 px white border, shadow), thumb centres 6 px in from the
 *  ends. Value = min + round((x - 6) / (width - 12) * (max - min)); a thumb
 *  stops at the other one; a press (on the track or a thumb) moves the
 *  nearest thumb to the press point and drags it; the fields follow while dragging, the value is saved on
 *  release. Off (row unchecked): 50 % and inert. */
export function RangeSlider(props: {
  min: number;
  max: number;
  from: number;
  to: number;
  disabled?: boolean;
  onInput: (from: number, to: number) => void;
  onCommit: (from: number, to: number) => void;
}) {
  let track: HTMLDivElement | undefined;
  const [dragging, setDragging] = createSignal(false);
  const span = () => Math.max(1, props.max - props.min);
  const frac = (v: number) => Math.max(0, Math.min(1, (v - props.min) / span()));
  const valueAt = (clientX: number) => {
    if (!track) return props.min;
    const r = track.getBoundingClientRect();
    const f = (clientX - r.left - 6) / Math.max(1, r.width - 12);
    return Math.max(props.min, Math.min(props.max, props.min + Math.round(f * span())));
  };
  const onDown = (e: PointerEvent, thumb?: "from" | "to") => {
    if (props.disabled || e.button !== 0 || !track) return;
    e.preventDefault();
    e.stopPropagation();
    let which = thumb;
    if (!which) {
      // Track press: the nearest thumb.
      const r = track.getBoundingClientRect();
      const px = (v: number) => r.left + 6 + frac(v) * (r.width - 12);
      which = Math.abs(e.clientX - px(props.from)) <= Math.abs(e.clientX - px(props.to)) ? "from" : "to";
    }
    let from = props.from;
    let to = props.to;
    const apply = (clientX: number) => {
      const v = valueAt(clientX);
      if (which === "from") from = Math.min(v, to);
      else to = Math.max(v, from);
      props.onInput(from, to);
    };
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    setDragging(true);
    // The press itself sets the value (on a thumb too).
    apply(e.clientX);
    const move = (ev: PointerEvent) => apply(ev.clientX);
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      setDragging(false);
      props.onCommit(from, to);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };
  return (
    <div class={"ot-range" + (props.disabled ? " disabled" : "") + (dragging() ? " dragged" : "")}>
      <div class="ot-range-track" ref={track} onPointerDown={(e) => onDown(e)}>
        <div class="ot-range-middle-wrap">
          <div class="ot-range-middle" style={{ left: `${frac(props.from) * 100}%`, width: `${(frac(props.to) - frac(props.from)) * 100}%` }} />
        </div>
        <div class="ot-range-pointer-wrap">
          <div class="ot-range-pointer" style={{ left: `${frac(props.from) * 100}%` }} onPointerDown={(e) => onDown(e, "from")} />
        </div>
        <div class="ot-range-pointer-wrap">
          <div class="ot-range-pointer" style={{ left: `${frac(props.to) * 100}%` }} onPointerDown={(e) => onDown(e, "to")} />
        </div>
      </div>
    </div>
  );
}
