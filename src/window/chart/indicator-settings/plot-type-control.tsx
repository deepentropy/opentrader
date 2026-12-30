/*
 * Plot type button of a line plot's row in the Style tab of the study Settings dialog, and its menu: the "Price
 * line" switch, then the plot types with their icons.
 */
import { For, Show, createSignal } from "solid-js";
import { SwitchMark } from "../../../components/form";
import { Menu, MenuItem, MenuSeparator } from "../../../components/Menu";
import { createPopover } from "../../../components/popover";
import { iconMarkup } from "../../../components/Icon";

/** Plot types (Settings -> Style plot-type menu, with their 28 px icons)
 *  -> the Pine style ids the renderer draws. */
const PLOT_TYPES: ReadonlyArray<{ id: string; label: string; icon: string }> = [
  { id: "line", label: "Line", icon: iconMarkup("glyph-plot-line-28") },
  { id: "linebr", label: "Line with breaks", icon: iconMarkup("glyph-plot-linebr-28") },
  { id: "stepline", label: "Step line", icon: iconMarkup("glyph-plot-stepline-28") },
  { id: "steplinebr", label: "Step line with breaks", icon: iconMarkup("glyph-plot-steplinebr-28") },
  { id: "steplinediamond", label: "Step line with diamonds", icon: iconMarkup("glyph-plot-steplinediamond-28") },
  { id: "histogram", label: "Histogram", icon: iconMarkup("glyph-plot-histogram-28") },
  { id: "cross", label: "Cross", icon: iconMarkup("glyph-plot-cross-28") },
  { id: "area", label: "Area", icon: iconMarkup("glyph-plot-area-28") },
  { id: "areabr", label: "Area with breaks", icon: iconMarkup("glyph-plot-areabr-28") },
  { id: "columns", label: "Columns", icon: iconMarkup("glyph-plot-columns-28") },
  { id: "circles", label: "Circles", icon: iconMarkup("glyph-plot-circles-28") },
];
const plotTypeOf = (id: string) => PLOT_TYPES.find((t) => t.id === id) ?? PLOT_TYPES[0];

/** Plot-type button (34 x 34 box, the current type's 28 px icon) and its
 *  menu: "Price line" switch row, separator, the plot types (the app's
 *  Menu). Menu under the button, kept inside the window. */
export function PlotTypeControl(props: { value: string; priceLine: boolean; onPick: (t: string) => void; onPriceLine: (v: boolean) => void }) {
  let btn: HTMLButtonElement | undefined;
  let menu: HTMLDivElement | undefined;
  const [pos, setPos] = createSignal<{ left: number; top: number } | null>(null);
  const close = () => setPos(null);
  const popover = createPopover(() => btn, {
    onClose: close,
    placement: false,
    active: () => !!pos(),
    press: "mousedown",
    on: { target: "window", capture: true },
  });
  const open = () => {
    const r = btn!.getBoundingClientRect();
    setPos({ left: r.left, top: r.bottom + 4 });
    requestAnimationFrame(() => {
      if (!menu) return;
      const m = menu.getBoundingClientRect();
      const vw = document.documentElement.clientWidth;
      const vh = document.documentElement.clientHeight;
      setPos({ left: Math.max(0, Math.min(r.left, vw - m.width)), top: Math.max(0, Math.min(r.bottom + 4, vh - m.height)) });
    });
  };
  return (
    <>
      <button
        ref={btn}
        type="button"
        class={`ind3-plottype${pos() ? " is-open" : ""}`}
        aria-haspopup="listbox"
        aria-expanded={!!pos()}
        aria-label={plotTypeOf(props.value).label}
        title={plotTypeOf(props.value).label}
        onClick={() => (pos() ? close() : open())}
      >
        <span class="ind3-plottype-icon" innerHTML={plotTypeOf(props.value).icon} />
      </button>
      <Show when={pos()}>
        {(p) => (
          <Menu ref={(el) => { menu = el; popover(el); }} textSize={14} class="ind3-plottype-menu" role="listbox" style={{ left: `${p().left}px`, top: `${p().top}px` }}>
            <label class="ind3-plottype-switch-row">
              <span class="ind3-plottype-switch-label">Price line</span>
              <SwitchMark variant="toolbar" on={props.priceLine}>
                <input type="checkbox" role="switch" checked={props.priceLine} onChange={(e) => props.onPriceLine(e.currentTarget.checked)} />
              </SwitchMark>
            </label>
            <MenuSeparator role="separator" />
            <For each={PLOT_TYPES}>
              {(t) => (
                <MenuItem
                  as="div"
                  role="option"
                  aria-selected={t.id === props.value}
                  icon={<span class="ind3-plottype-icon" innerHTML={t.icon} />}
                  selected={t.id === props.value}
                  onClick={() => { props.onPick(t.id); close(); }}
                >
                  {t.label}
                </MenuItem>
              )}
            </For>
          </Menu>
        )}
      </Show>
    </>
  );
}
