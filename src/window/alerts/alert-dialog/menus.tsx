/*
 * The menus of the alert dialog: the dropdown every picker is made of (source, plot, condition, what it is compared
 * with, trigger, expiration, sound, schedule), the Interval menu of a condition and the "Add placeholder" menu of
 * the message view. Each closes on a press outside; the choices are given by the dialog.
 */
import { For, Show, createEffect, createSignal } from "solid-js";
import { alertIntervalText } from "../../../data/alert-condition";
import type { PlaceholderGroup } from "../../../data/alert-placeholders";
import { isSupportedResolution } from "../../../data/datafeed";
import { buildIntervalMenu, sectionOf, SECTION_TITLES, type IntervalSection } from "../../chart/custom-intervals";
import { compareIntervals, longIntervalLabel } from "../../chart/interval-favorites";
import { createPopover } from "../../../components/popover";
import { IconSvg } from "../../../components/Icon";
import { Button } from "../../../components/Button";
import { openPlaceholderGroups, saveOpenPlaceholderGroups } from "../alert-form";

export type MenuOption = { value: string; label: string; desc?: string; right?: string; disabled?: boolean; icon?: string; /** A play button at the end of the row (sound preview). */ play?: () => void; /** A line above the row (a new group). */ sep?: boolean };

/** Dropdown of the dialog. `box`: a 34 px bordered control showing the value;
 *  `inline`: the value as text with a chevron (Trigger, Expiration). `more`:
 *  the options after this count sit behind a "Show more" row. */
export function AdMenu(props: { variant: "box" | "inline"; value: string; options: MenuOption[]; onPick: (v: string) => void; more?: number; label?: string; placeholder?: string; group?: string; /** One option only: shown read-only (no menu). */ lockSingle?: boolean }) {
  const [open, setOpen] = createSignal(false);
  const [all, setAll] = createSignal(false);
  // The menu and its button: a press outside closes it, Escape is the dialog's.
  const el = createPopover(undefined, { onClose: () => setOpen(false), placement: false, active: open, escape: "none" });
  const current = () => props.options.find((o) => o.value === props.value);
  const locked = () => !!props.lockSingle && props.options.length <= 1;
  const cut = () => (props.more !== undefined && !all() && props.options.findIndex((o) => o.value === props.value) < props.more ? props.more : props.options.length);
  const menuIcon = (name: string) => (
    <IconSvg name={name} class="ad-option-icon" />
  );
  const row = (o: MenuOption) => (
    <>
    <Show when={o.sep}><div class="ad-option-sep" role="separator" /></Show>
    <button
      type="button"
      role="option"
      aria-selected={o.value === props.value}
      disabled={o.disabled}
      class="ad-option"
      classList={{ "is-selected": o.value === props.value, "has-desc": !!o.desc }}
      onClick={() => { props.onPick(o.value); setOpen(false); }}
    >
      <Show when={o.icon}>{menuIcon(o.icon!)}</Show>
      <span class="ad-option-main">
        <span class="ad-option-label">{o.label}</span>
        <Show when={o.desc}><span class="ad-option-desc">{o.desc}</span></Show>
      </span>
      <Show when={o.right}><span class="ad-option-right">{o.right}</span></Show>
      <Show when={o.play}>
        <span class="ad-option-play" role="button" title="Play" onClick={(e) => { e.stopPropagation(); o.play!(); }}>
          <IconSvg name="ui-play-circle-18" />
        </span>
      </Show>
    </button>
    </>
  );
  return (
    <div class={`ad-menu ad-menu--${props.variant}`} ref={el}>
      <button
        type="button"
        class="ad-menu-btn"
        aria-label={props.label}
        aria-expanded={open()}
        aria-disabled={locked() || undefined}
        onClick={() => { if (locked()) return; setAll(false); setOpen(!open()); }}
      >
        <Show when={current()?.icon}>{menuIcon(current()!.icon!)}</Show>
        <span class="ad-menu-value">{current()?.label ?? props.placeholder ?? ""}</span>
        <IconSvg name="ui-caret-down-18-s" class={open() ? "ad-chevron is-open" : "ad-chevron"} />
      </button>
      <Show when={open()}>
        <div class="ad-menu-list" role="listbox">
          <Show when={props.group}><div class="ad-option-group">{props.group}</div></Show>
          <For each={props.options.slice(0, cut())}>{row}</For>
          <Show when={cut() < props.options.length}>
            <button type="button" class="ad-option ad-option-more" onClick={() => setAll(true)}>
              <span class="ad-option-label">Show more</span>
              <IconSvg name="ui-caret-down-18-s" class="ad-chevron" />
            </button>
          </Show>
        </div>
      </Show>
    </div>
  );
}

/** Interval sections of the Interval row (no ticks or ranges). */
const INTERVAL_SECTIONS: IntervalSection[] = ["seconds", "minutes", "hours", "days"];
export const isAlertInterval = (id: string) => INTERVAL_SECTIONS.includes(sectionOf(id) as IntervalSection);
export type IntervalGroup = { id: string; title: string; items: string[] };

/** Groups of the Interval menu: the interval menu's rows (built-in and
 *  custom) by section, with `extra` (the chart's interval, the alert's own)
 *  added where missing. */
export function intervalGroups(extra: string[]): IntervalGroup[] {
  const ids = new Set<string>();
  for (const s of buildIntervalMenu().sections) for (const r of s.items) if (!r.iconName && isAlertInterval(r.id)) ids.add(r.id);
  for (const id of extra) if (isAlertInterval(id)) ids.add(id);
  const all = [...ids].sort(compareIntervals);
  return INTERVAL_SECTIONS.map((k) => ({ id: k, title: SECTION_TITLES[k], items: all.filter((id) => sectionOf(id) === k) })).filter((g) => g.items.length > 0);
}

/** Interval row of a condition: the button shows "Same as chart" with the
 *  chart's interval, or the chosen one ("1h"). Its menu: "Same as chart",
 *  then Favorites and the interval sections, folded except the one the
 *  choice was made in (or the one holding it); a row is selected in the
 *  group it was picked from only. */
export function AdIntervalMenu(props: { value: string; origin: string; chart?: string; favorites: string[]; groups: IntervalGroup[]; onPick: (id: string, origin: string) => void }) {
  const [open, setOpen] = createSignal(false);
  const [unfolded, setUnfolded] = createSignal<Record<string, boolean>>({});
  const [maxHeight, setMaxHeight] = createSignal(420);
  let btn: HTMLButtonElement | undefined;
  let list: HTMLDivElement | undefined;
  // The width of the list's scroll bar, once the rows are laid out (folding a section changes it).
  createEffect(() => {
    if (!open()) return;
    unfolded();
    queueMicrotask(() => list?.style.setProperty("--ad-iv-scrollbar", `${list.offsetWidth - list.clientWidth}px`));
  });
  const el = createPopover(undefined, { onClose: () => setOpen(false), placement: false, active: open, escape: "none" });
  const groups = (): IntervalGroup[] => [...(props.favorites.length ? [{ id: "favorites", title: "Favorites", items: props.favorites }] : []), ...props.groups];
  const toggle = () => {
    if (open()) { setOpen(false); return; }
    const init: Record<string, boolean> = {};
    for (const g of groups()) init[g.id] = g.id === "favorites" ? props.origin === "favorites" : props.origin !== "favorites" && g.items.includes(props.value);
    setUnfolded(init);
    // The list goes down to the bottom of the window at most.
    if (btn) setMaxHeight(Math.max(160, window.innerHeight - btn.getBoundingClientRect().bottom - 8));
    setOpen(true);
  };
  const pick = (id: string, origin: string) => { props.onPick(id, origin); setOpen(false); };
  const same = () => props.origin === "same-as-chart";
  return (
    <div class="ad-menu ad-menu--box ad-iv" ref={el}>
      <button type="button" class="ad-menu-btn" ref={btn} data-name="resolution-dropdown" aria-label="Interval" aria-expanded={open()} onClick={toggle}>
        <span class="ad-menu-value">{same() ? "Same as chart" : alertIntervalText(props.value, true)}</span>
        <Show when={same() && props.chart}><span class="ad-iv-hint">{longIntervalLabel(props.chart!)}</span></Show>
        <IconSvg name="ui-caret-down-18-s" class={open() ? "ad-chevron is-open" : "ad-chevron"} />
      </button>
      <Show when={open()}>
        <div class="ad-iv-menu" role="listbox" style={{ "max-height": `${maxHeight()}px` }} ref={list}>
          <div class="ad-iv-rows">
          <Show when={props.chart}>
            <button type="button" role="option" aria-selected={same()} class="ad-option" classList={{ "is-selected": same() }} onClick={() => pick(props.chart!, "same-as-chart")}>
              <span class="ad-option-main"><span class="ad-option-label">Same as chart</span></span>
              <span class="ad-option-right">{longIntervalLabel(props.chart!)}</span>
            </button>
            <div class="ad-ph-divider" role="separator" />
          </Show>
          <For each={groups()}>
            {(g, i) => (
              <>
                <button type="button" class="ad-ph-title" role="group" aria-expanded={!!unfolded()[g.id]} onClick={() => setUnfolded({ ...unfolded(), [g.id]: !unfolded()[g.id] })}>
                  <span class="ad-ph-title-text">{g.title}</span>
                  <IconSvg name={unfolded()[g.id] ? "ui-caret-up-18-xs" : "ui-caret-down-18-xs"} />
                </button>
                <Show when={unfolded()[g.id]}>
                  <For each={g.items}>
                    {(id) => {
                      const selected = () => props.value === id && props.origin === g.id;
                      return (
                        <button type="button" role="option" aria-selected={selected()} class="ad-option" classList={{ "is-selected": selected() }} disabled={!isSupportedResolution(id)} onClick={() => pick(id, g.id)}>
                          <span class="ad-option-main"><span class="ad-option-label">{longIntervalLabel(id)}</span></span>
                        </button>
                      );
                    }}
                  </For>
                </Show>
                <Show when={i() < groups().length - 1}><div class="ad-ph-divider" role="separator" /></Show>
              </>
            )}
          </For>
          </div>
        </div>
      </Show>
    </div>
  );
}

/** "Add placeholder" button of the message view and its menu: opens above the
 *  button, one foldable group per kind, a row = title + placeholder; a click
 *  adds the placeholder to the message and closes the menu. */
export function AdPlaceholders(props: { groups: PlaceholderGroup[]; onPick: (value: string) => void }) {
  const [open, setOpen] = createSignal(false);
  const [expanded, setExpanded] = createSignal(openPlaceholderGroups());
  // Escape closes the menu only (the dialog stays).
  const el = createPopover(undefined, { onClose: () => setOpen(false), placement: false, active: open });
  const toggle = (id: string) => {
    const next = { ...expanded(), [id]: !expanded()[id] };
    setExpanded(next);
    saveOpenPlaceholderGroups(next);
  };
  return (
    <div class="ad-ph" ref={el}>
      <Button size={28} textSize={14} data-name="alert-message-placeholder-button" aria-expanded={open()} onClick={() => setOpen(!open())}>
        Add placeholder
      </Button>
      <Show when={open()}>
        <div class="ad-ph-menu" role="menu" data-name="alert-placeholders-menu">
          <For each={props.groups.filter((g) => g.items.length)}>
            {(g, i) => (
              <>
                <Show when={i() > 0}><div class="ad-ph-divider" role="separator" /></Show>
                <button type="button" class="ad-ph-title" role="group" aria-expanded={!!expanded()[g.id]} onClick={() => toggle(g.id)}>
                  <span class="ad-ph-title-text">{g.title}</span>
                  <IconSvg name={expanded()[g.id] ? "ui-caret-up-18-xs" : "ui-caret-down-18-xs"} />
                </button>
                <Show when={expanded()[g.id]}>
                  <For each={g.items}>
                    {(it) => (
                      <button type="button" class="ad-ph-item" role="option" onClick={() => { props.onPick(it.value); setOpen(false); }}>
                        <span class="ad-ph-item-title">{it.title}</span>
                        <span class="ad-ph-item-value">{it.value}</span>
                      </button>
                    )}
                  </For>
                </Show>
              </>
            )}
          </For>
        </div>
      </Show>
    </div>
  );
}
