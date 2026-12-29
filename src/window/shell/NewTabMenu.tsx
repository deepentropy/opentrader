/*
 * The menu of the tab bar's "+": the kinds of tab a new tab can be. A chart first (Ctrl + T opens one straight
 * away), then Script Lab, the Stock Screener and the screens, those still in beta marked so. The Scalping Desk is the
 * desktop app's (the web version has no level 1).
 */
import { For, Show } from "solid-js";
import { Icon } from "../../components/Icon";
import { createPopover } from "../../components/popover";
import { SCREEN_META, type ScreenKind } from "../screens/screen-tab";
import { isTauri } from "./window-bridge";

type Row = { label: string; icon: string; hotkey?: string; beta?: boolean; run: () => void };

type Props = {
  anchor: HTMLElement;
  onClose: () => void;
  onNewTab: () => void;
  onNewLabTab: () => void;
  onNewScreenTab: (kind: ScreenKind) => void;
};

export function NewTabMenu(props: Props) {
  const popover = createPopover(() => props.anchor, { onClose: () => props.onClose(), placement: { gap: 2 } });
  const rows: Row[] = [
    { label: "Chart", icon: "tab-chart", hotkey: "Ctrl + T", run: props.onNewTab },
    { label: "Script Lab", icon: "script-lab", run: props.onNewLabTab },
    { label: SCREEN_META.screener.title, icon: SCREEN_META.screener.icon, run: () => props.onNewScreenTab("screener") },
    ...(isTauri() ? [{ label: SCREEN_META.desk.title, icon: SCREEN_META.desk.icon, beta: true, run: () => props.onNewScreenTab("desk") }] : []),
    { label: SCREEN_META.themes.title, icon: SCREEN_META.themes.icon, beta: true, run: () => props.onNewScreenTab("themes") },
  ];
  return (
    <div ref={popover} class="ot-popover profile-menu new-tab-menu" role="menu" aria-label="New tab">
      <For each={rows}>
        {(row) => (
          <button
            type="button"
            role="menuitem"
            class="profile-menu-row"
            onClick={() => {
              row.run();
              props.onClose();
            }}
          >
            <span class="profile-menu-icon">
              <Icon name={row.icon} size={18} />
            </span>
            <span class="profile-menu-label">{row.label}</span>
            <Show when={row.beta}>
              <span class="new-tab-menu-beta">Beta</span>
            </Show>
            <Show when={row.hotkey}>
              <span class="profile-menu-hotkey" data-no-translate>
                {row.hotkey}
              </span>
            </Show>
          </button>
        )}
      </For>
    </div>
  );
}
