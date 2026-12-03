/*
 * A side of a Script Lab tab (#444): the editor at the start of the chart, the Lab panel at its end. Its width is
 * dragged on the edge next to the chart and kept for the next Lab tab.
 */
import { createSignal, type JSX } from "solid-js";
import * as kv from "../../data/kv";

type Props = {
  /** Which side of the chart: "left" (the editor) or "right" (the Lab panel); the places keep their sides. */
  side: "left" | "right";
  storageKey: string;
  defaultWidth: number;
  minWidth: number;
  class?: string;
  children: JSX.Element;
};

/** The chart keeps at least this width. */
const CHART_MIN = 240;

export function LabSide(props: Props) {
  const stored = Number(kv.getItem(props.storageKey));
  const [width, setWidth] = createSignal(Number.isFinite(stored) && stored >= props.minWidth ? stored : props.defaultWidth);
  let root!: HTMLDivElement;

  function beginResize(e: MouseEvent) {
    e.preventDefault();
    const startX = e.clientX;
    const startW = width();
    // The chart beside it gives the width (down to CHART_MIN).
    const chart = root.parentElement?.querySelector<HTMLElement>(":scope > .lab-chart")?.offsetWidth ?? 0;
    const max = Math.max(props.minWidth, startW + chart - CHART_MIN);
    const next = (ev: MouseEvent) => {
      const dx = ev.clientX - startX;
      return Math.round(Math.min(max, Math.max(props.minWidth, startW + (props.side === "left" ? dx : -dx))));
    };
    const onMove = (ev: MouseEvent) => setWidth(next(ev));
    const onUp = (ev: MouseEvent) => {
      setWidth(next(ev));
      kv.setItem(props.storageKey, String(width()));
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      document.body.style.cursor = "";
    };
    document.body.style.cursor = "col-resize";
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  }

  return (
    <div ref={root} class={`lab-side lab-side--${props.side}${props.class ? " " + props.class : ""}`} style={{ width: `${width()}px`, "min-width": `${props.minWidth}px` }}>
      {props.children}
      <div class="lab-side__resizer" role="separator" aria-orientation="vertical" onMouseDown={beginResize} />
    </div>
  );
}
