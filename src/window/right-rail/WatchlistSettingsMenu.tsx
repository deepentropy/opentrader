/*
 * WatchlistSettingsMenu — the popover from the watchlist header gear
 * (`[data-name="settings-button"]`). Ported to SolidJS from the reference mock:
 * Table-view toggle · Customize columns
 * (checkboxes) · Symbol display (Logo checkbox + Symbol/Name radio). Toggling a
 * control edits the parent's settings in place and keeps the popover open.
 * Not in the reference: the columns added from "Add column" are listed checked
 * under the others (unchecking one removes it), then "Add column…".
 */
import { For } from "solid-js";
import type { WlColumnKey, WlSettings, WlSymbolDisplay } from "../../data/watchlist";
import { WL_COLUMNS, WL_ICONS, WL_SYMBOL_DISPLAY } from "./watchlist/ui";
import { CheckMarkBox, SwitchMark } from "../../components/form";
import { Menu, MenuItem, MenuSeparator, MenuTitle } from "../../components/Menu";
import { createPopover } from "../../components/popover";
import { addedTitle } from "./watchlist/added-columns";

type Props = {
  settings: WlSettings;
  onChange: (next: WlSettings) => void;
  /** "Add column…": open the Add column dialog. */
  onAddColumn: () => void;
  onClose: () => void;
};

const Radio = (props: { checked: boolean }) => (
  <span class={`wl-settings-radio${props.checked ? " checked" : ""}`} aria-hidden="true" />
);

export function WatchlistSettingsMenu(props: Props) {
  // Outside-click / Escape close; ignore the gear (it toggles us itself).
  const ref = createPopover(undefined, {
    onClose: () => props.onClose(),
    placement: false,
    insideSelector: '[data-name="settings-button"]',
    press: "mousedown",
    escape: "pass",
    on: { target: "window", capture: true },
  });

  const toggleColumn = (key: WlColumnKey) =>
    props.onChange({ ...props.settings, columns: { ...props.settings.columns, [key]: !props.settings.columns[key] } });
  const setSymbolDisplay = (value: WlSymbolDisplay) =>
    props.onChange({ ...props.settings, symbolDisplay: value });

  return (
    <Menu ref={ref} textSize={14} class="watchlist-settings" role="menu" aria-label="Watchlist settings">
      <MenuItem
        role="menuitemcheckbox"
        aria-checked={props.settings.tableView}
        data-value="table-view-switcher"
        trailing={<SwitchMark variant="menu" on={props.settings.tableView} />}
        onClick={() => props.onChange({ ...props.settings, tableView: !props.settings.tableView })}
      >
        <span class="wl-menu-text apply-overflow-tooltip">Table view</span>
      </MenuItem>

      <MenuSeparator />

      <MenuTitle>Customize columns</MenuTitle>
      <For each={WL_COLUMNS}>
        {(c) => (
          <MenuItem
            role="menuitemcheckbox"
            aria-checked={props.settings.columns[c.key]}
            aria-label={c.menuLabel}
            data-qa-id={c.key}
            icon={<CheckMarkBox variant="menu" checked={props.settings.columns[c.key]} />}
            onClick={() => toggleColumn(c.key)}
          >
            <span class="wl-menu-text apply-overflow-tooltip">{c.menuLabel}</span>
          </MenuItem>
        )}
      </For>
      <For each={props.settings.added}>
        {(c) => (
          <MenuItem
            role="menuitemcheckbox"
            aria-checked="true"
            data-qa-id={c.key}
            icon={<CheckMarkBox variant="menu" checked />}
            onClick={() => props.onChange({ ...props.settings, added: props.settings.added.filter((a) => a.key !== c.key) })}
          >
            <span class="wl-menu-text apply-overflow-tooltip" data-no-translate>{addedTitle(c)}</span>
          </MenuItem>
        )}
      </For>
      <MenuItem
        role="menuitem"
        data-qa-id="add-column"
        icon={<span class="wl-settings-add" aria-hidden="true" innerHTML={WL_ICONS.plus} />}
        onClick={() => props.onAddColumn()}
      >
        <span class="wl-menu-text apply-overflow-tooltip">Add column…</span>
      </MenuItem>

      <MenuSeparator />

      <MenuTitle>Symbol display</MenuTitle>
      <MenuItem
        role="menuitemcheckbox"
        aria-checked={props.settings.logo}
        aria-label="Logo"
        data-qa-id="logo"
        icon={<CheckMarkBox variant="menu" checked={props.settings.logo} />}
        onClick={() => props.onChange({ ...props.settings, logo: !props.settings.logo })}
      >
        <span class="wl-menu-text apply-overflow-tooltip">Logo</span>
      </MenuItem>
      <For each={WL_SYMBOL_DISPLAY}>
        {(o) => (
          <MenuItem
            role="menuitemradio"
            aria-checked={props.settings.symbolDisplay === o.value}
            aria-label={o.label}
            data-qa-id={o.value}
            icon={<Radio checked={props.settings.symbolDisplay === o.value} />}
            onClick={() => setSymbolDisplay(o.value)}
          >
            <span class="wl-menu-text apply-overflow-tooltip">{o.label}</span>
          </MenuItem>
        )}
      </For>
    </Menu>
  );
}
