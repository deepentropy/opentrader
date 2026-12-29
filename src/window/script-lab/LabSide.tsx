/*
 * A side of a Script Lab tab (#444): the editor at the start of the chart, the Lab panel at its end. Its width is
 * dragged on the edge next to the chart, the tab on that edge collapses it; both are kept for the next Lab tab.
 */
import { Show, type JSX } from "solid-js";
import { persisted } from "../../data/persisted";
import { EdgeToggle } from "../../components/EdgeToggle";
import { createResizeDrag, within } from "../../components/resize-drag";

type Props = {
  /** Which side of the chart: "left" (the editor) or "right" (the Lab panel); the places keep their sides. */
  side: "left" | "right";
  storageKey: string;
  /** data-name of its collapse tab: `<name>-toggle`. */
  name: string;
  defaultWidth: number;
  minWidth: number;
  class?: string;
  children: JSX.Element;
};

/** The chart keeps at least this width. */
const CHART_MIN = 240;

export function LabSide(props: Props) {
  const [width, setWidth] = persisted<number>(props.storageKey, {
    parse: (raw) => {
      const stored = Number(raw);
      return Number.isFinite(stored) && stored >= props.minWidth ? stored : undefined;
    },
    format: String,
    default: props.defaultWidth,
  });
  const [collapsed, setCollapsed] = persisted<boolean>(`${props.storageKey}:collapsed`, {
    parse: (raw) => raw === "1",
    format: (folded) => (folded ? "1" : "0"),
    default: false,
  });
  const toggle = () => setCollapsed(!collapsed());
  let root!: HTMLDivElement;

  const beginResize = createResizeDrag({
    axis: "x",
    direction: () => (props.side === "left" ? 1 : -1),
    cursor: "col-resize",
    start: () => {
      const startW = width();
      // The chart beside it gives the width (down to CHART_MIN).
      const chart = root.parentElement?.querySelector<HTMLElement>(":scope > .lab-chart")?.offsetWidth ?? 0;
      const limits = within(props.minWidth, Math.max(props.minWidth, startW + chart - CHART_MIN));
      return { size: startW, clamp: (w) => Math.round(limits(w)) };
    },
    onMove: (w) => setWidth(w, false),
    onCommit: (w) => setWidth(w),
  });

  return (
    <div
      ref={root}
      class={`lab-side lab-side--${props.side}${props.class ? " " + props.class : ""}`}
      classList={{ "is-collapsed": collapsed() }}
      style={collapsed() ? { width: "0px", "min-width": "0px" } : { width: `${width()}px`, "min-width": `${props.minWidth}px` }}
    >
      {/* Kept while collapsed: the editor keeps its text, cursor and undo history. */}
      <div class="lab-side__body" style={{ display: collapsed() ? "none" : undefined }}>
        {props.children}
      </div>
      <Show when={!collapsed()}>
        <div class="lab-side__resizer" role="separator" aria-orientation="vertical" onMouseDown={beginResize} />
      </Show>
      <EdgeToggle side={props.side} open={!collapsed()} onToggle={toggle} name={`${props.name}-toggle`} />
    </div>
  );
}
