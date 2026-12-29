import { translateWith } from "../../i18n/translator";
/*
 * Floating-toolbar popovers — the color palette, line-width, line-style and
 * templates dropdowns that open from the per-drawing SelectedToolbar. Solid
 * port of the reference mock's DrawingStylePopovers; they replace the earlier
 * OS `<input type=color>` + click-to-cycle stand-ins with dedicated widgets.
 *
 * Each renders inside the toolbar (whose root stops pointerdown), so an outside
 * click — handled by the toolbar — closes them.
 */
import { createSignal, For, Show } from "solid-js";
import type { DrawingStyle, LineStyle } from "lightweight-charts-drawing/core/types";
import { iconNode } from "../chart/inline-icon";
import { ColorPanel } from "../../components/ColorPanel";
import { Menu, MenuItem, MenuSeparator } from "../../components/Menu";
import { deleteTemplate, loadTemplates, saveTemplate, type DrawingTemplate } from "./templates";
import { showConfirm, showRename } from "../../components/Dialogs";
import { Tooltip } from "../../components/Tooltip";

export function ColorPopover(props: { value: string; onChange: (c: string) => void; onClose: () => void }) {
  return (
    <div class="dt-popover dt-color-popover" role="dialog" aria-label="Color" data-name="line-tool-color-menu">
      <ColorPanel value={props.value} onChange={props.onChange} onPicked={props.onClose} />
    </div>
  );
}

const WIDTHS = [1, 2, 3, 4] as const;
/** Highlighter widths of the floating toolbar (rows without a preview). */
export const HIGHLIGHTER_WIDTHS = [8, 12, 20, 32, 48, 64, 80, 96] as const;
export function WidthPopover(props: { value: number; onPick: (w: number) => void; options?: readonly number[] }) {
  return (
    <Menu look="rounded" class="dt-popover dt-width-popover" role="menu" aria-label="Line tool width" data-name="line-tool-width-menu">
      <For each={props.options ?? WIDTHS}>
        {(w) => (
          <MenuItem
            role="menuitemradio"
            aria-checked={props.value === w}
            icon={props.options ? undefined : <svg viewBox={`0 0 18 ${w}`} width={18} height={w}><rect width={18} height={w} rx={w / 2} fill="currentColor" /></svg>}
            selected={props.value === w}
            onClick={() => props.onPick(w)}
          >{w}px</MenuItem>
        )}
      </For>
    </Menu>
  );
}

/** Font sizes of the floating toolbar "Font size" menu (reference list). */
export const FONT_SIZES = [8, 10, 11, 12, 14, 16, 18, 20, 22, 24, 28, 32, 40] as const;
export function FontSizePopover(props: { value: number; onPick: (s: number) => void }) {
  return (
    <Menu look="rounded" class="dt-popover dt-font-size-popover" role="menu" aria-label="Font size" data-name="font-size-menu">
      <For each={FONT_SIZES}>
        {(s) => (
          <MenuItem role="menuitemradio" aria-checked={props.value === s} selected={props.value === s} onClick={() => props.onPick(s)}>
            {s}
          </MenuItem>
        )}
      </For>
    </Menu>
  );
}

const STYLES: ReadonlyArray<readonly [LineStyle, string]> = [
  ["solid", "Line"], ["dashed", "Dashed line"], ["dotted", "Dotted line"],
];
export function StylePopover(props: { value: LineStyle; onPick: (s: LineStyle) => void }) {
  return (
    <Menu look="rounded" class="dt-popover dt-style-popover" role="menu" aria-label="Line tool style" data-name="line-tool-style-menu">
      <For each={STYLES}>
        {([id, label]) => {
          const dash = id === "dashed" ? "6 4" : id === "dotted" ? "2 3" : undefined;
          return (
            <MenuItem
              role="menuitemradio"
              aria-checked={props.value === id}
              icon={
                <svg width={28} height={12} fill="none">
                  <path d="M2 6h24" stroke="currentColor" stroke-width={2} stroke-linecap="round" stroke-dasharray={dash} />
                </svg>
              }
              selected={props.value === id}
              onClick={() => props.onPick(id)}
            >
              {label}
            </MenuItem>
          );
        }}
      </For>
    </Menu>
  );
}

/** Drawing templates menu:
 *  - "toolbar" (floating toolbar): "Save Drawing Template As…"
 *    (one finished drawing only), "Apply Default Drawing Template", then the
 *    tool's templates with a remove cross on hover; remove asks "Delete this
 *    template?" (Delete / Cancel).
 *  - "dialog" (drawing Settings footer "Template"): "Save as…",
 *    "Apply defaults", then the templates with a remove trash on hover; remove
 *    asks "Do you really want to delete drawing template 'X' ?" (Yes / No).
 *  Save opens the "Save drawing template" name dialog (64 chars, list of the
 *  tool's names, replace confirmation). "Apply defaults" = factory style. */
export function TemplatesMenu(props: {
  variant: "toolbar" | "dialog";
  /** Tool whose templates are listed (templates are per tool). */
  kind: string;
  /** Style + text to save; undefined hides Save (one finished drawing only). */
  getTemplate?: () => { style: DrawingStyle; text?: string };
  onApply: (tpl: DrawingTemplate) => void;
  onApplyDefault: () => void;
  onClose: () => void;
}) {
  const [list, setList] = createSignal<DrawingTemplate[]>(loadTemplates(props.kind));
  const toolbar = () => props.variant === "toolbar";
  const saveAs = () => {
    const get = props.getTemplate;
    if (!get) return;
    // Snapshot now: the drawing's component may be gone when the name is
    // confirmed (the template is saved from the drawing the menu opened on).
    const snapshot = get();
    const kind = props.kind;
    props.onClose();
    showRename({
      title: "Save drawing template",
      label: "New template name",
      maxLength: 64,
      names: loadTemplates(kind).map((t) => t.name),
      replaceText: (n) => `Drawing template "${n}" already exists. Do you really want to replace it?`,
      onSave: (n) => { saveTemplate(kind, { name: n, ...snapshot }); },
    });
  };
  const remove = (name: string) => {
    const kind = props.kind;
    const done = () => setList(deleteTemplate(kind, name));
    if (toolbar()) {
      showConfirm({
        title: "Delete this template?",
        text: translateWith("Doing this will permanently delete your \"{0}\" drawing template.", name),
        mainText: "Delete",
        cancelText: "Cancel",
        intent: "danger",
        onConfirm: done,
      });
    } else {
      showConfirm({ text: translateWith("Do you really want to delete drawing template '{0}' ?", name), onConfirm: done });
    }
  };
  return (
    <Menu look="rounded" class="dt-popover dt-templates-popover" role="menu" aria-label="Templates" data-name="templates-menu">
      <Show when={props.getTemplate}>
        <MenuItem role="menuitem" onClick={saveAs}>
          {toolbar() ? "Save Drawing Template As…" : "Save as…"}
        </MenuItem>
      </Show>
      <MenuItem role="menuitem" onClick={() => { props.onApplyDefault(); props.onClose(); }}>
        {toolbar() ? "Apply Default Drawing Template" : "Apply defaults"}
      </MenuItem>
      <Show when={list().length > 0}>
        <MenuSeparator role="separator" />
      </Show>
      <For each={list()}>
        {(t) => (
          <MenuItem
            role="menuitem"
            class="dt-templates-item"
            trailing={
              <Tooltip text="Remove" side="top">
                <span
                  class="dt-templates-del"
                  role="button"
                  aria-label="Remove"
                  onClick={(e) => { e.stopPropagation(); remove(t.name); }}
                >
                  <Show
                    when={toolbar()}
                    fallback={
                      iconNode("glyph-trash-18", { "aria-hidden": "true" })
                    }
                  >
                    {iconNode("glyph-x-18", { "aria-hidden": "true" })}
                  </Show>
                </span>
              </Tooltip>
            }
            onClick={() => { props.onApply(t); props.onClose(); }}
          >
            {t.name}
          </MenuItem>
        )}
      </For>
    </Menu>
  );
}
