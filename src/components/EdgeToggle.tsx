/*
 * EdgeToggle: the small tab on a side panel's edge next to the chart. It collapses the panel and, once the panel is
 * collapsed, stays on the chart's edge to bring it back. Its parent is the panel (position: relative). Panels keep
 * their sides in right-to-left languages, so the arrow does not flip.
 */
import { Tooltip } from "./Tooltip";

type Props = {
  /** The panel's side of the chart. */
  side: "left" | "right";
  /** The panel shows: the arrow points to its side (collapse), else to the chart (expand). */
  open: boolean;
  onToggle: () => void;
  /** data-name for tests and the agent. */
  name: string;
};

export function EdgeToggle(props: Props) {
  const pointsLeft = () => (props.side === "left") === props.open;
  return (
    <div class={`ot-edge-toggle ot-edge-toggle--${props.side}`} classList={{ "is-closed": !props.open }}>
      <Tooltip text={props.open ? "Collapse panel" : "Expand panel"} side={props.side === "left" ? "right" : "left"}>
        <button
          type="button"
          class="ot-edge-toggle__btn"
          data-name={props.name}
          aria-label={props.open ? "Collapse panel" : "Expand panel"}
          aria-expanded={props.open}
          onClick={() => props.onToggle()}
        >
          <svg width="8" height="12" viewBox="0 0 8 12" aria-hidden="true">
            <path
              d={pointsLeft() ? "M6 1 1.5 6 6 11" : "M2 1 6.5 6 2 11"}
              fill="none"
              stroke="currentColor"
              stroke-width="1.5"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          </svg>
        </button>
      </Tooltip>
    </div>
  );
}
