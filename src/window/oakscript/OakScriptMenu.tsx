/*
 * OakScriptMenu — the dropdown opened from the script-name button in the
 * OakScript drawer header: actions, a
 * "Recently used" script list with the current one highlighted, then open/
 * import/export. The app's Menu (components/Menu.tsx);
 * opens above the button (the drawer hugs the window bottom), below it when
 * a tall drawer leaves more room there (popover.ts).
 *
 * A built-in shown read-only (reference rules): "Make a copy…" stays,
 * "Rename…" is disabled; it cannot be deleted either. "Built-in…" (the
 * reference's Create new > Built-in…) opens the list of built-in sources; "Open script…" (Ctrl+O) the list of every
 * stored script, as the reference's does.
 */
import { For, Show } from "solid-js";
import type { OakScriptMeta } from "../../data/oakscript-store";
import { MenuItem, MenuPopover, MenuSeparator, MenuTitle } from "../../components/Menu";

type Props = {
  /** The script name button the menu opens from. */
  anchor: HTMLElement;
  scriptsList: OakScriptMeta[];
  currentId: string;
  /** The current script is a built-in shown read-only. */
  readOnly?: boolean;
  onSelect: (id: string) => void;
  onCopy: () => void;
  /** A new Community post with the script (Technical Analysis). */
  onShare?: () => void;
  /** The Community post the script was shared in takes its new code (the script's own post only). */
  onUpdatePost?: () => void;
  onRename: () => void;
  onCreateNew: () => void;
  onBuiltin: () => void;
  /** "Open script…": the list of every stored script (#419). */
  onOpen: () => void;
  onExport: () => void;
  onImport: () => void;
  onDelete: () => void;
  onClose: () => void;
};

export function OakScriptMenu(props: Props) {
  const item = (label: string, action: () => void, opts: { danger?: boolean; disabled?: boolean; hotkey?: string } = {}) => (
    // The empty icon cell keeps the labels of this menu in one column.
    <MenuItem
      role="menuitem"
      iconSpace
      shortcut={opts.hotkey}
      danger={opts.danger}
      disabled={opts.disabled}
      aria-disabled={opts.disabled}
      onClick={() => {
        if (opts.disabled) return;
        action();
        props.onClose();
      }}
    >
      {label}
    </MenuItem>
  );

  return (
    <MenuPopover
      anchor={() => props.anchor}
      onClose={() => props.onClose()}
      // The script name button toggles the menu itself.
      popoverOptions={{
        placement: { side: "above", gap: 6 },
        insideSelector: ".oak-panel__name-btn",
        escape: "pass",
        on: { target: "window", capture: false },
      }}
      class="oak-script-menu"
      role="menu"
      aria-label="Script menu"
    >
      {item("Make a copy…", props.onCopy)}
      {item("Rename…", props.onRename, { disabled: props.readOnly })}
      <Show when={props.onShare}>{item("Share to Community…", props.onShare!)}</Show>
      <Show when={props.onUpdatePost}>{item("Update post on Community…", props.onUpdatePost!)}</Show>
      <MenuSeparator />
      {item("Create new indicator", props.onCreateNew)}
      {item("Built-in…", props.onBuiltin)}
      <MenuSeparator />
      <Show when={props.scriptsList.length > 0}>
        <MenuTitle>Recently used</MenuTitle>
        <For each={props.scriptsList}>
          {(s) => (
            <MenuItem
              role="menuitem"
              iconSpace
              selected={s.id === props.currentId}
              onClick={() => {
                props.onSelect(s.id);
                props.onClose();
              }}
            >
              {s.name}
            </MenuItem>
          )}
        </For>
        <MenuSeparator />
      </Show>
      {item("Open script…", props.onOpen, { hotkey: "Ctrl + O" })}
      {item("Export script…", props.onExport)}
      {item("Import script…", props.onImport)}
      <MenuSeparator />
      {item("Delete script", props.onDelete, { danger: true, disabled: props.readOnly })}
    </MenuPopover>
  );
}
