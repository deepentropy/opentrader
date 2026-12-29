/*
 * Menu — the look of a menu and of its rows (styles/menu.css), on the shared `.ot-popover` shell and `.ot-menu-item`
 * rows (styles/popover.css, styles/menu-item.css).
 *
 *   <Menu look="flat" | "rounded" rowHeight={32 | 36} textSize={13 | 14}>
 *     flat      rows as wide as the menu, the chosen row on the grey of a row under the mouse (the default)
 *     rounded   rows drawn as pills 6 px inside the menu, 14 px text, the chosen row as an inverted pill (lists and
 *               selects)
 *   <MenuItem icon checked iconSpace shortcut trailing submenu description selected inactive danger as>label</MenuItem>
 *     icon        the 28 px cell before the label; `iconSpace` keeps it empty, for a row beside rows that have one;
 *                 `checked` puts the tick in it (false: the empty cell). A row with none of the three starts at the
 *                 menu's text margin.
 *     shortcut    the keys of the row, greyed, never translated
 *     trailing    anything else after the label: a value, a count, a switch, a remove button
 *     submenu     the chevron of a row that opens another menu
 *     description a second, smaller line under the label
 *     selected    the chosen row
 *     inactive    the look of a row that does nothing (dimmed, no fill under the mouse); a row with `disabled` or
 *                 `aria-disabled` has it too
 *     danger      a row that deletes or signs out
 *     as          "button" (the default) or "div": a row keeps the element it had, so the keys it took and its
 *                 place in the tab order do not change
 *   <MenuSeparator />, <MenuTitle>section</MenuTitle>
 *
 * The component is the look and the rows. Everything else goes to the element as it is: `class`, `classList`, `ref`,
 * `style`, `role` and the ARIA attributes (a menu sets `role="menu"` or `"listbox"` itself, a row its `role` and
 * `aria-checked` / `aria-selected`), data attributes, handlers.
 *
 * Opening, closing and placing stay with `createPopover` (popover.ts) and `fitToWindow` / `fitMenuRef`
 * (menu-fit.ts). `MenuPopover` is the shape most menus share: the menu in a portal, placed against its anchor and
 * closed on a press outside or on Escape. What a menu adds to that (closing on a window resize, the anchor's width
 * as its least width, a submenu opened under the mouse) stays where it is, through `popoverOptions`, `style` and
 * handlers.
 *
 * Keys: there is no shared helper, and none is added here. Escape and the press outside are `createPopover`'s
 * (`escape`, `press`, `on`, `keys`). Menus do not move with the arrow keys, but for the check list of a select
 * (form/Select.tsx `MultiCheckSelect`), which does it on its rows and keeps doing so: `tabIndex={0}` and `onKeyDown`
 * on each `MenuItem` (Space and Enter toggle, the arrows focus the next or the previous row), the first row focused
 * through its `ref`. Button rows take Enter and Space from the browser; a `div` row takes only what its handler
 * gives it.
 */
import { children, Show, splitProps, type JSX } from "solid-js";
import { Dynamic, Portal } from "solid-js/web";
import { IconSvg } from "./Icon";
import { createPopover, type PopoverOptions, type PopoverPoint } from "./popover";

export type MenuLook = "flat" | "rounded";

type MenuStyle = {
  look?: MenuLook;
  /** The least height of a row in px (32 by default; the header's menus have 36). */
  rowHeight?: 32 | 36;
  /** The text size of a flat menu's rows in px (13 by default); a rounded menu reads at 14. */
  textSize?: 13 | 14;
};

type OwnClasses = { class?: string; classList?: Record<string, boolean | undefined> };

/** The classes of a menu. One class list, the caller's `class` and `classList` in it: a class attribute written
 *  again when a prop changes would drop the classes a class list had switched on. */
export function menuClasses(style: MenuStyle, own?: OwnClasses): Record<string, boolean | undefined> {
  return {
    "ot-popover": true,
    "ot-menu": true,
    "ot-menu--rounded": style.look === "rounded",
    "ot-menu--rows36": style.rowHeight === 36,
    "ot-menu--text14": style.textSize === 14 && style.look !== "rounded",
    ...(own?.class ? { [own.class]: true } : {}),
    ...own?.classList,
  };
}

type RowStyle = {
  /** The row has the cell before its label (an icon, a tick or its empty place). */
  iconCell?: boolean;
  description?: boolean;
  selected?: boolean;
  inactive?: boolean;
  danger?: boolean;
};

/** The classes of a menu row. */
export function menuItemClasses(style: RowStyle, own?: OwnClasses): Record<string, boolean | undefined> {
  return {
    "ot-menu-item": true,
    "ot-menu-item--plain": !style.iconCell,
    "ot-menu-item--two-line": !!style.description,
    "ot-menu-item--current": !!style.selected,
    "ot-menu-item--disabled": !!style.inactive,
    "ot-menu-item--danger": !!style.danger,
    ...(own?.class ? { [own.class]: true } : {}),
    ...own?.classList,
  };
}

type MenuProps = Omit<JSX.HTMLAttributes<HTMLDivElement>, "class"> & MenuStyle & { class?: string };

export function Menu(props: MenuProps) {
  const [local, rest] = splitProps(props, ["look", "rowHeight", "textSize", "class", "classList", "children"]);
  return (
    <div
      classList={menuClasses(
        { look: local.look, rowHeight: local.rowHeight, textSize: local.textSize },
        { class: local.class, classList: local.classList },
      )}
      {...rest}
    >
      {local.children}
    </div>
  );
}

type MenuPopoverProps = MenuProps & {
  /** What the menu opens from: an element, or a point of the window (a right-click). */
  anchor: () => Element | PopoverPoint | null | undefined;
  onClose: () => void;
  /** The rest of `createPopover`'s options: placement, which presses and keys close, more elements that are inside. */
  popoverOptions?: Omit<PopoverOptions, "onClose">;
  /** Where the portal goes (the document body by default). */
  mount?: Node;
};

/** A menu in a portal, placed and closed by `createPopover`. */
export function MenuPopover(props: MenuPopoverProps) {
  const [local, rest] = splitProps(props, ["anchor", "onClose", "popoverOptions", "mount", "ref"]);
  const popover = createPopover(() => local.anchor(), { ...local.popoverOptions, onClose: () => local.onClose() });
  return (
    <Portal mount={local.mount}>
      <Menu
        ref={(el) => {
          popover(el);
          (local.ref as ((el: HTMLDivElement) => void) | undefined)?.(el);
        }}
        {...rest}
      />
    </Portal>
  );
}

type MenuItemProps = Omit<JSX.ButtonHTMLAttributes<HTMLButtonElement>, "class"> & {
  as?: "button" | "div";
  icon?: JSX.Element;
  iconSpace?: boolean;
  checked?: boolean;
  shortcut?: string;
  trailing?: JSX.Element;
  submenu?: boolean;
  description?: JSX.Element;
  selected?: boolean;
  inactive?: boolean;
  danger?: boolean;
  class?: string;
};

export function MenuItem(props: MenuItemProps) {
  const [local, rest] = splitProps(props, [
    "as", "icon", "iconSpace", "checked", "shortcut", "trailing", "submenu", "description", "selected", "inactive",
    "danger", "class", "classList", "children", "type",
  ]);
  // Made once: a slot read twice (to know it is there, then to show it) would build its elements twice.
  const icon = children(() => local.icon);
  const trailing = children(() => local.trailing);
  const description = children(() => local.description);
  const button = () => local.as !== "div";
  const iconCell = () => !!icon() || !!local.iconSpace || local.checked !== undefined;
  // `disabled` and `aria-disabled` stay with the element: read here only for the look.
  const inactive = () => !!local.inactive || !!props.disabled || props["aria-disabled"] === true || props["aria-disabled"] === "true";
  return (
    // Typed as the button it is by default: a `div` row takes the same attributes, less the button's own.
    <Dynamic
      component={(local.as ?? "button") as "button"}
      type={button() ? local.type ?? "button" : undefined}
      classList={menuItemClasses(
        { iconCell: iconCell(), description: !!description(), selected: local.selected, inactive: inactive(), danger: local.danger },
        { class: local.class, classList: local.classList },
      )}
      {...rest}
    >
      <Show when={iconCell()}>
        <span class="ot-menu-item__icon" aria-hidden="true">
          <Show when={local.checked !== undefined} fallback={icon()}>
            <Show when={local.checked}><IconSvg name="glyph-menu-check-18" /></Show>
          </Show>
        </span>
      </Show>
      <Show when={description()} fallback={<span class="ot-menu-item__label">{local.children}</span>}>
        <span class="ot-menu-item__text">
          <span class="ot-menu-item__label">{local.children}</span>
          <span class="ot-menu-item__desc">{description()}</span>
        </span>
      </Show>
      <Show when={local.shortcut}>
        <span class="ot-menu-item__hotkey" data-no-translate>{local.shortcut}</span>
      </Show>
      <Show when={trailing()}>
        <span class="ot-menu-item__end">{trailing()}</span>
      </Show>
      <Show when={local.submenu}>
        <span class="ot-menu-item__chevron" aria-hidden="true"><IconSvg name="glyph-caret-right-6x10" class="ot-flip-rtl" /></span>
      </Show>
    </Dynamic>
  );
}

/** The line between two groups of rows. */
export function MenuSeparator(props: Omit<JSX.HTMLAttributes<HTMLDivElement>, "class" | "classList" | "children">) {
  return <div class="ot-popover__divider" {...props} />;
}

/** The title of a group of rows. */
export function MenuTitle(props: Omit<JSX.HTMLAttributes<HTMLDivElement>, "class" | "classList">) {
  return <div class="ot-popover__section-title" {...props} />;
}
