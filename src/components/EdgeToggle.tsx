/*
 * EdgeToggle: the small tab on a side panel's edge next to the chart. It collapses the panel and, once the panel is
 * collapsed, stays on the chart's edge to bring it back. Its parent is the panel (position: relative). Panels keep
 * their sides in right-to-left languages, so the arrow does not flip.
 */
import { Tooltip } from "./Tooltip";
import { IconSvg } from "./Icon";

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
          <IconSvg name={pointsLeft() ? "ui-caret-left-8x12" : "ui-caret-right-8x12"} />
        </button>
      </Tooltip>
    </div>
  );
}
