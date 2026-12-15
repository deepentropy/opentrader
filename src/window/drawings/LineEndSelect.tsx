/*
 * Line end select (settings "Line" row, `left-end-select` /
 * `right-end-select`): a square button with the current end's icon, opening a
 * two-row list "Normal" / "Arrow" (icon + label). The right-end control shows
 * the icons mirrored.
 */
import { createSignal, For, Show } from "solid-js";
import { createPopover } from "../../components/popover";
import { iconBody } from "../chart/inline-icon";

/** The icon of each end (names of src/assets/icons). */
const END_ICONS: Record<0 | 1, string> = {
  0: "glyph-line-end-normal-28",
  1: "glyph-line-end-arrow-28",
};
const END_OPTIONS: ReadonlyArray<readonly [0 | 1, string]> = [[0, "Normal"], [1, "Arrow"]];

function EndIcon(props: { value: 0 | 1; mirrored: boolean }) {
  return (
    <svg viewBox="0 0 28 28" width="28" height="28" classList={{ "is-mirrored": props.mirrored }} aria-hidden="true" innerHTML={iconBody(END_ICONS[props.value])} />
  );
}

export function LineEndSelect(props: { side: "left" | "right"; value: 0 | 1; onChange: (v: 0 | 1) => void }) {
  const [open, setOpen] = createSignal(false);
  const [pos, setPos] = createSignal({ left: 0, top: 0 });
  let btn: HTMLButtonElement | undefined;
  const mirrored = () => props.side === "right";
  const menu = createPopover(() => btn, { onClose: () => setOpen(false), placement: false, active: open });
  return (
    <>
      <button
        ref={btn}
        type="button"
        class={"drawing-settings-end-btn" + (open() ? " open" : "")}
        data-name={`${props.side}-end-select`}
        aria-haspopup="listbox"
        aria-expanded={open()}
        onClick={() => {
          if (open()) return setOpen(false);
          const r = btn!.getBoundingClientRect();
          setPos({ left: r.left, top: r.bottom + 4 });
          setOpen(true);
        }}
      >
        <EndIcon value={props.value} mirrored={mirrored()} />
      </button>
      <Show when={open()}>
        <div ref={menu} class="drawing-settings-multiselect-menu drawing-settings-end-menu" role="listbox" style={{ left: `${pos().left}px`, top: `${pos().top}px` }}>
          <For each={END_OPTIONS}>
            {([v, label]) => (
              <button
                type="button"
                role="option"
                aria-selected={props.value === v}
                class={"drawing-settings-end-option" + (props.value === v ? " selected" : "")}
                onClick={() => { props.onChange(v); setOpen(false); }}
              >
                <EndIcon value={v} mirrored={mirrored()} />
                <span>{label}</span>
              </button>
            )}
          </For>
        </div>
      </Show>
    </>
  );
}

/** Line width / line style select (fib "Levels line"): a button with
 *  the current line (width 76px / style 34px) and a list of lines. */
export function LineGlyphSelect<T extends string | number>(props: {
  kind: "width" | "style";
  value: T;
  options: readonly T[];
  onChange: (v: T) => void;
}) {
  const [open, setOpen] = createSignal(false);
  const [pos, setPos] = createSignal({ left: 0, top: 0 });
  let btn: HTMLButtonElement | undefined;
  const menu = createPopover(() => btn, { onClose: () => setOpen(false), placement: false, active: open });
  const glyph = (v: T, len: number) => {
    const w = props.kind === "width" ? Number(v) : 1;
    const dash = props.kind === "style" ? (v === "dashed" ? "4 3" : v === "dotted" ? "1 2" : undefined) : undefined;
    return (
      <svg width={len} height={12} aria-hidden="true">
        <line x1={0} y1={6} x2={len} y2={6} stroke="currentColor" stroke-width={w} stroke-dasharray={dash} />
      </svg>
    );
  };
  const len = () => (props.kind === "width" ? 52 : 18);
  return (
    <>
      <button
        ref={btn}
        type="button"
        class={"drawing-settings-end-btn drawing-settings-glyph-btn" + (props.kind === "width" ? " wide" : "") + (open() ? " open" : "")}
        data-name={props.kind === "width" ? "line-width-select" : "line-style-select"}
        aria-haspopup="listbox"
        aria-expanded={open()}
        onClick={() => {
          if (open()) return setOpen(false);
          const r = btn!.getBoundingClientRect();
          setPos({ left: r.left, top: r.bottom + 4 });
          setOpen(true);
        }}
      >
        {glyph(props.value, len())}
      </button>
      <Show when={open()}>
        <div ref={menu} class="drawing-settings-multiselect-menu drawing-settings-end-menu" role="listbox" style={{ left: `${pos().left}px`, top: `${pos().top}px` }}>
          <For each={props.options}>
            {(v) => (
              <button
                type="button"
                role="option"
                aria-selected={props.value === v}
                class={"drawing-settings-end-option" + (props.value === v ? " selected" : "")}
                onClick={() => { props.onChange(v); setOpen(false); }}
              >
                {glyph(v, 52)}
              </button>
            )}
          </For>
        </div>
      </Show>
    </>
  );
}
