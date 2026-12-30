/*
 * ChartContextMenu — the menu that opens on right-clicking the chart pane.
 * Renders in the chart page DOM (not a separate window), as the app's Menu
 * (components/Menu.tsx) with 14px text. Items/order/separators/shortcuts/icons
 * are static; dynamic pieces are filled by buildChartContextMenu in ChartView.
 *
 * Purely presentational: ChartView owns open/close + supplies the node list.
 */
import { createSignal, onCleanup, onMount, type JSX } from "solid-js";
import { Menu, MenuItem, MenuSeparator } from "../../components/Menu";
import { createPopover } from "../../components/popover";
import { fitMenuRef } from "../../components/menu-fit";
import { endEdge, inlineSign } from "../../components/reading-direction";
import { Tooltip } from "../../components/Tooltip";
import { formatted } from "../../i18n/translator";
import { clipLabel } from "./clip-label";
import { contextMenuShown } from "./menu-escape";
import { iconNode } from "./inline-icon";

// ── Menu model ──
export type CtxNode =
  | { kind: "separator" }
  | {
      kind: "item";
      id: string;
      label: string;
      /** The part of the label that is a name (a symbol, a basket's formula, a study's title): shown within a width,
       *  so a long one does not stretch the menu. */
      clip?: string;
      shortcut?: string;
      icon?: JSX.Element;
      /** A function keeps the check live while the menu stays open. */
      checked?: boolean | (() => boolean);
      disabled?: boolean;
      submenu?: CtxNode[];
      onSelect?: () => void;
      /** The menu stays open after the row acts. */
      keepOpen?: boolean;
      /** A trash button on hover that removes the row's object (saved
       *  chart templates); the menu closes. */
      onRemove?: () => void;
    };

// ── Icons of the context menu's iconCell ──
export const CtxIcons = {
  reset: iconNode("glyph-menu-reset-18"),
  alert: iconNode("glyph-menu-alert-18"),
  buy: iconNode("glyph-menu-buy-18"),
  sell: iconNode("glyph-menu-sell-18"),
  order: iconNode("glyph-menu-order-18"),
  /** The drawings' "Visual order" (bring forward, send backward). */
  visualOrder: iconNode("glyph-menu-stack-18"),
  settings: iconNode("glyph-menu-settings-18"),
  // Legend More menus.
  hide: iconNode("glyph-menu-eye-slash-18"),
  show: iconNode("glyph-menu-eye-18"),
  addIndicator: iconNode("glyph-menu-add-indicator-18"),
  info: iconNode("glyph-menu-info-18"),
  favorite: iconNode("glyph-menu-star-18"),
  remove: iconNode("glyph-menu-trash-18"),
  // Alert label menu: pause, restart, edit (the settings sign).
  pause: iconNode("glyph-menu-pause-18"),
  restart: iconNode("glyph-menu-restart-18"),
  edit: iconNode("glyph-menu-settings-18"),
  // A leading checkmark for a toggled-on item (swaps the iconCell glyph).
  check: iconNode("glyph-menu-check-18"),
};

type Props = {
  x: number;
  y: number;
  /** (x, y) is the menu's end / bottom edge (a menu opened above its anchor); see fitToWindow. */
  endX?: boolean;
  endY?: boolean;
  nodes: CtxNode[];
  onClose: () => void;
};


export function ChartContextMenu(props: Props) {
  const [openSub, setOpenSub] = createSignal<string | null>(null);
  const [subPos, setSubPos] = createSignal<{ left: number; top: number }>({ left: 0, top: 0 });

  // While shown, an Escape closes the menu only (menu-escape.ts).
  onMount(() => onCleanup(contextMenuShown()));
  // "Outside" must include the SUBMENU, which renders as a sibling of the
  // root div — a plain ref.contains() check closed the menu on the capture
  // mousedown of any submenu click, before the item's onClick could fire.
  // Escape closes it in the bubble phase, after the chart has asked menu-escape.ts.
  createPopover(undefined, {
    onClose: props.onClose,
    placement: false,
    press: "mousedown",
    insideSelector: ".ot-chart-ctx-menu",
    on: { target: "window", capture: true },
    keys: { target: "window", capture: false },
    escape: "pass",
  });

  const select = (n: Extract<CtxNode, { kind: "item" }>) => {
    if (n.disabled) return;
    if (n.submenu) return; // submenu parents don't act on click
    n.onSelect?.();
    if (!n.keepOpen) props.onClose();
  };

  /** The row's text, its name part cut with an ellipsis past a width (the whole name shows as a hint when cut). The
   *  texts around it are pieces of a translated sentence: written as they are. */
  const labelOf = (n: Extract<CtxNode, { kind: "item" }>): JSX.Element => {
    const parts = clipLabel(n.label, n.clip);
    if (!parts) return n.label;
    return (
      <>
        {formatted(parts[0])}
        <span class="ot-chart-ctx-clip apply-overflow-tooltip" data-no-translate>{parts[1]}</span>
        {formatted(parts[2])}
      </>
    );
  };

  const renderItems = (list: CtxNode[], isSub: boolean) =>
    list.map((n, i) => {
      if (n.kind === "separator") return <MenuSeparator role="separator" data-sep={i} />;
      const checked = () => (typeof n.checked === "function" ? n.checked() : n.checked);
      return (
        <MenuItem
          as="div"
          role="menuitem"
          aria-disabled={n.disabled || undefined}
          aria-haspopup={n.submenu ? "menu" : undefined}
          // The icon cell is kept even when empty, so the labels stay in one column; a checked row shows the tick
          // in place of its icon. The CtxIcons are single DOM nodes: a copy per row, so rows sharing an icon (one
          // alert row per source) each show it.
          iconSpace
          icon={n.icon instanceof Node ? n.icon.cloneNode(true) : n.icon}
          checked={checked() ? true : undefined}
          shortcut={n.shortcut}
          submenu={!!n.submenu}
          inactive={n.disabled}
          selected={openSub() === n.id}
          trailing={
            n.onRemove && (
              <Tooltip text="Remove" side="top">
                <button
                  type="button"
                  class="ot-chart-ctx-remove"
                  aria-label="Remove"
                  onClick={(e) => { e.stopPropagation(); props.onClose(); n.onRemove!(); }}
                >
                  {iconNode("glyph-trash-18", { "aria-hidden": "true" })}
                </button>
              </Tooltip>
            )
          }
          onMouseEnter={(e) => {
            if (n.submenu) {
              const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
              setOpenSub(n.id);
              // Beside the row on the end side, overlapping it by 2 px.
              setSubPos({ left: endEdge(r) - 2 * inlineSign(), top: r.top - 6 });
            } else if (!isSub) {
              setOpenSub(null);
            }
          }}
          onClick={() => select(n)}
        >
          {labelOf(n)}
        </MenuItem>
      );
    });

  const subParent = (): Extract<CtxNode, { kind: "item" }> | undefined => {
    const id = openSub();
    if (!id) return undefined;
    return props.nodes.find((n) => n.kind === "item" && n.id === id) as Extract<CtxNode, { kind: "item" }> | undefined;
  };

  return (
    <>
      <Menu
        ref={fitMenuRef(() => ({ x: props.x, y: props.y, endX: props.endX, endY: props.endY }))}
        textSize={14}
        class="ot-chart-ctx-menu"
        role="menu"
        onContextMenu={(e) => e.preventDefault()}
      >
        {renderItems(props.nodes, false)}
      </Menu>
      {subParent()?.submenu && (
        <Menu
          ref={fitMenuRef(() => ({ x: subPos().left, y: subPos().top }))}
          textSize={14}
          class="ot-chart-ctx-menu ot-chart-ctx-submenu"
          role="menu"
          onContextMenu={(e) => e.preventDefault()}
        >
          {renderItems(subParent()!.submenu!, true)}
        </Menu>
      )}
    </>
  );
}
