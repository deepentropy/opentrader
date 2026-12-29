/*
 * The OakScript editor's More menu (#324), from the ⋯ button at the right of its header, as the reference's: Editor
 * settings…, "Open editor" (#325: New window / New tab under the chart, In-place out of it), "Developer tools":
 * Profiler mode (a switch, #312; not out of the chart), Logs (#323) and Command palette, then Release notes (a dot
 * until the notes of the shown engine version are opened) and Help ▸ (help-links.ts).
 */
import { For, Show, createSignal, onCleanup } from "solid-js";
import { Portal } from "solid-js/web";
import { createPopover } from "../../components/popover";
import { fitToWindow } from "../../components/menu-fit";
import { SwitchMark } from "../../components/form";
import { Icon } from "../../components/Icon";
import { Menu, MenuItem, MenuSeparator, MenuTitle } from "../../components/Menu";
import type { DetachMode } from "./detached-editor";
import { HELP_SECTIONS, RELEASE_NOTES_URL, openHelpLink, releaseNotesNew, releaseNotesOpened } from "./help-links";

export type OpenEditorItem = "in-place" | DetachMode;

const OPEN_EDITOR_ITEMS: Record<OpenEditorItem, { label: string; icon: string; qa: string }> = {
  window: { label: "New window", icon: "oak-open-window", qa: "detach-window" },
  tab: { label: "New tab", icon: "oak-open-tab", qa: "detach-tab" },
  "in-place": { label: "In-place", icon: "oak-open-in-place", qa: "detach-inplace" },
};

type Props = {
  anchor: HTMLElement;
  /** Profiler mode's switch; null: not offered. */
  profiler: boolean | null;
  /** The "Open editor" rows offered (none: no section). */
  openEditor: OpenEditorItem[];
  onOpenEditor: (where: OpenEditorItem) => void;
  onEditorSettings: () => void;
  onProfiler: () => void;
  onLogs: () => void;
  onCommandPalette: () => void;
  /** Help ▸ Keyboard shortcuts (absent: not offered, a window without the panel). */
  onShortcuts?: () => void;
  onClose: () => void;
};

export function OakScriptMoreMenu(props: Props) {
  const popover = createPopover(() => props.anchor, {
    onClose: () => props.onClose(),
    placement: { side: "above", gap: 6, align: "end" },
    // The Help submenu is a popup of its own: a press in it is not outside.
    insideSelector: ".oak-panel__more-btn, .oak-more-submenu",
    escape: "pass",
    on: { target: "window", capture: false },
  });
  const [helpRow, setHelpRow] = createSignal<HTMLElement | null>(null);
  let closeTimer: number | undefined;
  onCleanup(() => clearTimeout(closeTimer));
  const showHelp = (row: HTMLElement) => {
    clearTimeout(closeTimer);
    setHelpRow(row);
  };
  // Leaving the Help row for the submenu keeps it open.
  const hideHelpSoon = () => {
    clearTimeout(closeTimer);
    closeTimer = window.setTimeout(() => setHelpRow(null), 250);
  };

  /** The mark of a row that opens a page in the browser. */
  const externalLinkMark = () => (
    <span class="oak-more-menu__trail" aria-hidden="true">
      <Icon name="oak-external-link" size={18} />
    </span>
  );
  const item = (label: string, action: () => void, icon?: string, qa?: string) => (
    <MenuItem
      role="menuitem"
      data-qa-id={qa}
      icon={icon ? <Icon name={icon} size={28} /> : undefined}
      iconSpace
      onMouseEnter={() => hideHelpSoon()}
      onClick={() => {
        action();
        props.onClose();
      }}
    >
      {label}
    </MenuItem>
  );
  return (
    <Portal>
      <Menu ref={popover} class="oak-more-menu" role="menu" aria-label="More">
        {item("Editor settings…", props.onEditorSettings)}
        <Show when={props.openEditor.length > 0}>
          <MenuSeparator />
          <MenuTitle>Open editor</MenuTitle>
          <For each={props.openEditor}>
            {(where) => item(OPEN_EDITOR_ITEMS[where].label, () => props.onOpenEditor(where), OPEN_EDITOR_ITEMS[where].icon, OPEN_EDITOR_ITEMS[where].qa)}
          </For>
        </Show>
        <MenuSeparator />
        <MenuTitle>Developer tools</MenuTitle>
        <Show when={props.profiler !== null}>
          <MenuItem
            role="menuitemcheckbox"
            aria-checked={!!props.profiler}
            class="oak-more-menu__switch-row"
            data-qa-id="oakscript-profiler-mode"
            iconSpace
            trailing={<SwitchMark on={!!props.profiler} variant="header" />}
            onMouseEnter={() => hideHelpSoon()}
            onClick={() => props.onProfiler()}
          >
            Profiler mode
          </MenuItem>
        </Show>
        {item("Logs", props.onLogs)}
        {item("Command palette", props.onCommandPalette)}
        <MenuSeparator />
        <MenuItem
          role="menuitem"
          data-qa-id="oakscript-release-notes"
          iconSpace
          trailing={externalLinkMark()}
          onMouseEnter={() => hideHelpSoon()}
          onClick={() => {
            releaseNotesOpened();
            openHelpLink(RELEASE_NOTES_URL);
            props.onClose();
          }}
        >
          Release notes
          <Show when={releaseNotesNew()}>
            <span class="oak-more-menu__new-dot" aria-hidden="true" />
          </Show>
        </MenuItem>
        <MenuItem
          role="menuitem"
          aria-haspopup="menu"
          aria-expanded={helpRow() !== null}
          data-qa-id="oakscript-help"
          iconSpace
          submenu
          selected={helpRow() !== null}
          onMouseEnter={(e) => showHelp(e.currentTarget)}
          onMouseLeave={() => hideHelpSoon()}
          onClick={(e) => showHelp(e.currentTarget)}
        >
          Help
        </MenuItem>
      </Menu>
      <Show when={helpRow()}>
        {(row) => (
          <Menu
            ref={(el) =>
              queueMicrotask(() => {
                const r = row().getBoundingClientRect();
                // Toward the start side: the More menu sits at the end edge of the editor.
                fitToWindow(el, r.left, r.top - 4, true);
              })
            }
            class="oak-more-menu oak-more-submenu"
            role="menu"
            aria-label="Help"
            data-qa-id="oakscript-help-menu"
            onMouseEnter={() => clearTimeout(closeTimer)}
            onMouseLeave={() => hideHelpSoon()}
          >
            <For each={HELP_SECTIONS}>
              {(section, i) => (
                <>
                  <Show when={i() > 0}>
                    <MenuSeparator />
                  </Show>
                  <MenuTitle>{section.title}</MenuTitle>
                  <For each={section.items.filter((x) => x.url || props.onShortcuts)}>
                    {(link) => (
                      <MenuItem
                        role="menuitem"
                        icon={<Icon name={link.icon} size={28} />}
                        trailing={link.url ? externalLinkMark() : undefined}
                        onClick={() => {
                          if (link.url) openHelpLink(link.url);
                          else props.onShortcuts?.();
                          props.onClose();
                        }}
                      >
                        {link.label}
                      </MenuItem>
                    )}
                  </For>
                </>
              )}
            </For>
          </Menu>
        )}
      </Show>
    </Portal>
  );
}
