/*
 * ProfileMenu — the account menu opened by the circular avatar button at the
 * far left of the header toolbar (260px, grouped rows). The window's own rows
 * (new tab, new window, reopen, theme, update) are in the title bar's main
 * menu (`window/shell/MainMenu.tsx`), as in the reference app.
 *
 * Rows close on click except the "Drawings panel" toggle, which shows/hides
 * the left drawing toolbar via the shared `drawing-panel` signal (persisted),
 * and Language, which opens the language list. "App settings…" fires the
 * `app-settings` action; "App onboarding..." (desktop app) opens the
 * onboarding dialog, as the reference app's support menu does; "Keyboard
 * shortcuts" opens their panel (KeyboardShortcutsPanel).
 */
import { createSignal, For, Show } from "solid-js";
import { Icon } from "../../components/Icon";
import { Menu, MenuItem, MenuSeparator } from "../../components/Menu";
import { drawingPanelVisible, toggleDrawingPanel } from "../../data/drawing-panel";
import { setOnboardingOpen, setShortcutsOpen } from "../shell/app-dialogs";
import { isTauri } from "../shell/window-bridge";
import { currentLanguage, currentLanguageLabel, menuLanguages, setLanguage } from "../../i18n/language";
import { createPopover } from "../../components/popover";
import { besideLeft, startAlignedClamped } from "../../components/reading-direction";

type Row =
  | { type: "sep" }
  | {
      type: "item";
      label: string;
      icon?: string;
      value?: string;
      hotkey?: string;
      submenu?: boolean;
      toggle?: boolean;
      danger?: boolean;
      action?: string;
    };

const SETTINGS_ROW: Row = { type: "item", label: "App settings…", icon: "profile-app-settings", action: "app-settings" };
const ONBOARDING_ROW: Row = { type: "item", label: "App onboarding...", icon: "main-menu-onboarding", action: "app-onboarding" };
/** The language list's width (`.profile-menu-languages`). */
const LANGUAGES_WIDTH = 148;
const DRAWINGS_ROW: Row ={ type: "item", label: "Drawings panel", icon: "profile-drawings", toggle: true };
const SHORTCUTS_ROW: Row = { type: "item", label: "Keyboard shortcuts", icon: "profile-keyboard", hotkey: "Ctrl + /", action: "keyboard-shortcuts" };

/** App settings…, App onboarding... (desktop app), Drawings panel, Language, Keyboard shortcuts. */
function rows(): Row[] {
  const out: Row[] = [SETTINGS_ROW];
  if (isTauri()) out.push(ONBOARDING_ROW);
  out.push(DRAWINGS_ROW);
  out.push({ type: "item", label: "Language", icon: "profile-language", value: currentLanguageLabel(), submenu: true, action: "language" });
  out.push(SHORTCUTS_ROW);
  return out;
}

type Props = {
  anchor: DOMRect;
  userName: string;
  /** Plan label shown in the top badge (e.g. "Free", "Premium"). */
  plan?: string;
  onClose: () => void;
  /** Fired with a row's `action` id (e.g. 'app-settings') before close. */
  onAction?: (action: string) => void;
};

/** No-photo avatar colour: hsl(<hash-of-name>, 25%, 50%). */
export function avatarHue(name: string): number {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) % 360;
  return h;
}

export function ProfileMenu(props: Props) {
  let root!: HTMLDivElement;
  // Language list, at the side of its row.
  const [languageRow, setLanguageRow] = createSignal<HTMLElement | null>(null);

  // Outside-click / Esc dismiss. Ignore clicks on the avatar button — its own
  // onClick handles the toggle, so we'd double-fire otherwise.
  const popover = createPopover(undefined, {
    onClose: () => props.onClose(),
    placement: false,
    insideSelector: ".header-toolbar-profile",
    escape: "pass",
    on: { target: "window", capture: false },
  });

  // Under the button, start edges aligned (right edges right to left), 8 px inside the window.
  const menuLeft = () => startAlignedClamped(props.anchor, 260, window.innerWidth, 8);
  // The language list beside the menu on the end side, on the other side when the menu is at the window's edge
  // (a menu at the window's end edge).
  const languagesLeft = () =>
    besideLeft(root.getBoundingClientRect(), LANGUAGES_WIDTH, document.documentElement.clientWidth, 8);

  return (
    <Menu
      ref={(el) => { root = el; popover(el); }}
      rowHeight={36}
      textSize={14}
      class="profile-menu account-menu"
      role="menu"
      aria-label="Account menu"
      style={{ position: "fixed", left: `${Math.round(menuLeft())}px`, top: `${Math.round(props.anchor.bottom + 4)}px`, "z-index": 1000 }}
    >
      <For each={rows()}>
        {(r) => (
          <Show when={r.type === "item" ? (r as Extract<Row, { type: "item" }>) : null} fallback={<MenuSeparator />}>
            {(item) => (
              <MenuItem
                role="menuitem"
                class="profile-menu-row"
                // Every row keeps the icon's place: the labels start on one line.
                iconSpace
                icon={<Show when={item().icon}>{(ic) => <Icon name={ic()} size={18} />}</Show>}
                shortcut={item().hotkey}
                trailing={
                  item().value ? (
                    <span class="profile-menu-value" data-no-translate>{item().value}</span>
                  ) : item().toggle ? (
                    <span class={`profile-menu-toggle${drawingPanelVisible() ? " is-on" : ""}`} aria-hidden="true">
                      <span class="profile-menu-toggle-knob" />
                    </span>
                  ) : undefined
                }
                submenu={item().submenu}
                danger={item().danger}
                onMouseEnter={(e) => setLanguageRow(item().action === "language" ? e.currentTarget : null)}
                onClick={(e) => {
                  if (item().action === "language") {
                    e.stopPropagation();
                    setLanguageRow(e.currentTarget);
                    return;
                  }
                  if (item().toggle) {
                    e.stopPropagation();
                    toggleDrawingPanel();
                    return;
                  }
                  if (item().action === "app-onboarding") setOnboardingOpen(true);
                  else if (item().action === "keyboard-shortcuts") setShortcutsOpen(true);
                  else if (item().action) props.onAction?.(item().action!);
                  props.onClose();
                }}
              >
                {item().label}
              </MenuItem>
            )}
          </Show>
        )}
      </For>
      <Show when={languageRow()}>
        {(row) => (
          <div
            class="ot-popover profile-menu-languages"
            role="menu"
            aria-label="Language"
            data-no-translate
            style={{ position: "fixed", left: `${Math.round(languagesLeft())}px`, top: `${Math.round(row().getBoundingClientRect().top)}px` }}
          >
            <For each={menuLanguages()}>
              {(l) => (
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={currentLanguage() === l.id}
                  class={`profile-menu-language${currentLanguage() === l.id ? " is-current" : ""}`}
                  onClick={() => void setLanguage(l.id)}
                >
                  {/* Each name in its own language, so in its own direction. */}
                  <bdi dir={l.direction}>{l.name}</bdi>
                </button>
              )}
            </For>
          </div>
        )}
      </Show>
    </Menu>
  );
}
