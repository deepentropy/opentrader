/*
 * Controls of the drawing Settings dialog that only it has: rows, the bold / italic toggles and the stats
 * multi-select. Check boxes, selects, value fields and colour buttons are the shared form kit (components/form).
 */
import { createSignal, For, Show } from "solid-js";
import { CheckMarkBox } from "../../../components/form";
import { Chevron } from "../../../components/form/glyphs";
import { createPopover } from "../../../components/popover";
import { Tooltip } from "../../../components/Tooltip";
import { iconNode } from "../../chart/inline-icon";

export function DialogRow(props: { label?: string; children: import("solid-js").JSX.Element }) {
  return (
    <div class="drawing-settings-row">
      {props.label && <div class="drawing-settings-row-label">{props.label}</div>}
      <div class="drawing-settings-row-inputs">{props.children}</div>
    </div>
  );
}

/** Bold / italic toggle buttons (text style rows). */
export function FontStyleToggles(props: { bold: boolean; italic: boolean; onBold: (v: boolean) => void; onItalic: (v: boolean) => void }) {
  return (
    <>
      <Tooltip text="Bold" side="bottom">
        <button type="button" class={"drawing-settings-text-toggle" + (props.bold ? " active" : "")} aria-pressed={props.bold} aria-label="Bold" onClick={() => props.onBold(!props.bold)}>
          {iconNode("glyph-text-bold-28", { "aria-hidden": "true" })}
        </button>
      </Tooltip>
      <Tooltip text="Italic" side="bottom">
        <button type="button" class={"drawing-settings-text-toggle" + (props.italic ? " active" : "")} aria-pressed={props.italic} aria-label="Italic" onClick={() => props.onItalic(!props.italic)}>
          {iconNode("glyph-text-italic-28", { "aria-hidden": "true" })}
        </button>
      </Tooltip>
    </>
  );
}

/** Stats multi-select: a select-look button whose label is the
 *  comma-joined enabled stats; opens a checklist of the 7 stat flags. */
export function StatsMultiSelect(props: {
  fields: ReadonlyArray<readonly [string, string]>;
  /** Summary when nothing is on ("Hidden"; extend lists "Don't extend"). */
  emptyLabel?: string;
  isOn: (key: string) => boolean;
  onToggle: (key: string, on: boolean) => void;
}) {
  const [open, setOpen] = createSignal(false);
  const [pos, setPos] = createSignal({ left: 0, top: 0, width: 0 });
  let rootEl: HTMLDivElement | undefined;
  let btnEl: HTMLButtonElement | undefined;
  const summary = () => {
    const on = props.fields.filter(([key]) => props.isOn(key)).map(([, label]) => label);
    return on.length ? on.join(", ") : props.emptyLabel ?? "Hidden";
  };
  // The dialog body scrolls (overflow-y:auto), so an absolutely-positioned menu
  // clips at the body edge — open it fixed, anchored under the button and
  // clamped to the viewport (as the colour panel).
  const openMenu = () => {
    const r = btnEl!.getBoundingClientRect();
    setPos({ left: r.left, top: Math.min(r.bottom + 4, window.innerHeight - 8), width: r.width });
    setOpen(true);
  };
  // Escape closes just this menu; the dialog's own Escape defers while it's open.
  const menuRef = createPopover(() => rootEl, { onClose: () => setOpen(false), placement: false, active: open });
  return (
    <div class="drawing-settings-multiselect" ref={rootEl}>
      <button
        ref={btnEl}
        type="button"
        class="drawing-settings-multiselect-btn"
        aria-haspopup="listbox"
        aria-expanded={open()}
        onClick={() => (open() ? setOpen(false) : openMenu())}
      >
        <span class="drawing-settings-multiselect-label">{summary()}</span>
        <span class="drawing-settings-chevron"><Chevron /></span>
      </button>
      <Show when={open()}>
        <div
          ref={menuRef}
          class="drawing-settings-multiselect-menu"
          role="listbox"
          aria-multiselectable="true"
          style={{ position: "fixed", left: `${pos().left}px`, top: `${pos().top}px`, "min-width": `${pos().width}px` }}
        >
          <For each={props.fields}>
            {([key, label]) => (
              <label class="drawing-settings-checkbox-row drawing-settings-multiselect-option" role="option" aria-selected={props.isOn(key)}>
                <CheckMarkBox checked={props.isOn(key)} variant="drawing">
                  <input type="checkbox" checked={props.isOn(key)} onChange={(e) => props.onToggle(key, e.currentTarget.checked)} />
                </CheckMarkBox>
                <span class="drawing-settings-checkbox-label">{label}</span>
              </label>
            )}
          </For>
        </div>
      </Show>
    </div>
  );
}
