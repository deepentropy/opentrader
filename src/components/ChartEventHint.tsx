/*
 * ChartEventHint — a blue pill centred at the bottom of the chart (32 px up),
 * text + close button (a tooltip without arrow): #2962FF, radius 4, padding 8,
 * text 14/21 px white with 4px 8px padding, 18 px close icon; the row spans
 * the chart less 10 px each side and only the pill takes the pointer.
 */
import type { JSX } from "solid-js";
import { iconMarkup } from "./Icon";

const CLOSE_ICON = iconMarkup("ui-x-18-11");

export function ChartEventHint(props: { text: string; onClose: () => void; bottom?: number }): JSX.Element {
  return (
    <div class="chart-event-hint" style={{ bottom: `${props.bottom ?? 32}px` }}>
      <div class="chart-event-hint-center">
        <div class="chart-event-hint-pill" role="status">
          <div class="chart-event-hint-content">
            <div class="chart-event-hint-text">{props.text}</div>
          </div>
          <span
            class="chart-event-hint-close"
            role="button"
            aria-label="Close"
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              props.onClose();
            }}
            innerHTML={CLOSE_ICON}
          />
        </div>
      </div>
    </div>
  );
}
