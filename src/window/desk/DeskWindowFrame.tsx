/*
 * The frame of a Scalping Desk window: its title bar (colour link, symbol, the kind's own controls, close), its body,
 * and the edges that resize it. A drag of the title moves it (with the windows selected with it); Ctrl, Cmd or Shift
 * with a press on the title adds it to the selection or takes it out. The frame only reports the gestures: the desk
 * snaps and keeps the places.
 */
import { For, Show, createSignal, type JSX } from "solid-js";
import { Icon } from "../../components/Icon";
import { createPopover } from "../../components/popover";
import { Tooltip } from "../../components/Tooltip";
import { tickerOf } from "../../data/symbol-name";
import { LINK_PALETTE, linkColorHex, type LinkColor } from "../shell/tab-linking";
import type { Edges, Rect } from "./desk-geometry";

/** What a press on the title bar leaves to itself: its controls and the menu of its select (drawn in the bar). */
const BAR_CONTROLS = "button, input, .cp3-menu";

/** The eight edges and corners that resize. */
const HANDLES: { name: string; edges: Edges }[] = [
  { name: "n", edges: { x: 0, y: -1 } },
  { name: "s", edges: { x: 0, y: 1 } },
  { name: "w", edges: { x: -1, y: 0 } },
  { name: "e", edges: { x: 1, y: 0 } },
  { name: "nw", edges: { x: -1, y: -1 } },
  { name: "ne", edges: { x: 1, y: -1 } },
  { name: "sw", edges: { x: -1, y: 1 } },
  { name: "se", edges: { x: 1, y: 1 } },
];

export type FrameProps = {
  rect: Rect;
  z: number;
  active: boolean;
  /** Selected with other windows: they move together. */
  selected: boolean;
  /** Name of the window kind, shown when it has no symbol of its own (a list). */
  title: string;
  /** The symbol shown, when the window has one: the title is its ticker and opens the symbol search. */
  symbol?: string;
  link?: LinkColor;
  /** The kind's own controls, in the title bar after the symbol. */
  tools?: JSX.Element;
  /** The controls are a whole toolbar (a chart's): the bar is taller, the kind's name left out. */
  toolbar?: boolean;
  children: JSX.Element;
  onActivate: () => void;
  /** Ctrl, Cmd or Shift + press on the title: in or out of the selection. */
  onToggleSelect: () => void;
  onPickSymbol?: () => void;
  onLink: (color: LinkColor | undefined) => void;
  onDuplicate: () => void;
  onClose: () => void;
  /** A gesture's steps: the pointer's move since it started, then its end (`commit` false: cancelled). */
  onMove: (dx: number, dy: number) => void;
  onResize: (edges: Edges, dx: number, dy: number) => void;
  onGestureEnd: (commit: boolean) => void;
};

/** Follow the pointer from a press until it is released: `step` with the move since the press. */
function track(e: PointerEvent, step: (dx: number, dy: number) => void, end: (commit: boolean) => void): void {
  if (e.button !== 0) return;
  const el = e.currentTarget as HTMLElement;
  const { clientX: x0, clientY: y0, pointerId } = e;
  el.setPointerCapture(pointerId);
  e.preventDefault();
  const move = (m: PointerEvent) => step(m.clientX - x0, m.clientY - y0);
  const stop = (commit: boolean) => () => {
    el.removeEventListener("pointermove", move);
    el.removeEventListener("pointerup", up);
    el.removeEventListener("pointercancel", cancel);
    if (el.hasPointerCapture(pointerId)) el.releasePointerCapture(pointerId);
    end(commit);
  };
  const up = stop(true);
  const cancel = stop(false);
  el.addEventListener("pointermove", move);
  el.addEventListener("pointerup", up);
  el.addEventListener("pointercancel", cancel);
}

/** The colours to pick from, under the button `anchor`: `current` is marked, "No link" picks none. */
export function DeskLinkMenu(props: { anchor: () => HTMLElement | undefined; title: string; current: LinkColor | undefined; onPick: (color: LinkColor | undefined) => void; onClose: () => void }) {
  const popover = createPopover(props.anchor, { onClose: props.onClose, placement: { gap: 4 } });
  const pick = (color: LinkColor | undefined) => {
    props.onPick(color);
    props.onClose();
  };
  return (
    <div ref={popover} class="desk-link-menu ot-popover" role="menu">
      <div class="desk-link-menu-title">{props.title}</div>
      <div class="desk-link-colors">
        <For each={LINK_PALETTE}>
          {(p) => (
            <Tooltip text={p.color} side="top">
              <button
                type="button"
                class="desk-link-color"
                classList={{ "is-current": props.current === p.color }}
                style={{ "background-color": p.backgroundColor }}
                aria-label={p.color}
                onClick={() => pick(p.color)}
              />
            </Tooltip>
          )}
        </For>
      </div>
      <button type="button" class="desk-link-none" disabled={!props.current} onClick={() => pick(undefined)}>
        No link
      </button>
    </div>
  );
}

export function DeskWindowFrame(props: FrameProps) {
  const [linkMenu, setLinkMenu] = createSignal(false);
  let linkButton: HTMLButtonElement | undefined;

  return (
    <div
      class="desk-window"
      classList={{ "is-active": props.active, "is-selected": props.selected }}
      style={{ left: `${props.rect.x}px`, top: `${props.rect.y}px`, width: `${props.rect.w}px`, height: `${props.rect.h}px`, "z-index": props.z }}
      onPointerDown={() => props.onActivate()}
    >
      <div
        class="desk-window-title"
        classList={{ "has-toolbar": props.toolbar }}
        onPointerDown={(e) => {
          // A press on a control of the bar, or on a select's open menu, is that control's.
          if ((e.target as HTMLElement).closest(BAR_CONTROLS)) return;
          if (e.ctrlKey || e.metaKey || e.shiftKey) {
            // Not a plain press: the window's own activation would leave only it selected.
            e.stopPropagation();
            props.onToggleSelect();
            return;
          }
          track(e, props.onMove, props.onGestureEnd);
        }}
        onDblClick={(e) => {
          if (!(e.target as HTMLElement).closest(BAR_CONTROLS)) props.onPickSymbol?.();
        }}
      >
        <Tooltip text="Colour link" side="top">
          <button
            ref={linkButton}
            type="button"
            class="desk-link"
            classList={{ "is-linked": !!props.link }}
            style={props.link ? { "background-color": linkColorHex(props.link) } : undefined}
            aria-label="Colour link"
            onClick={() => setLinkMenu((open) => !open)}
          />
        </Tooltip>
        <Show when={props.symbol !== undefined} fallback={<span class="desk-window-name">{props.title}</span>}>
          <Tooltip text="Change symbol" side="bottom">
            <button type="button" class="desk-symbol" onClick={() => props.onPickSymbol?.()}>
              <span data-no-translate>{props.symbol ? tickerOf(props.symbol) : "—"}</span>
            </button>
          </Tooltip>
          <span class="desk-window-kind">{props.title}</span>
        </Show>
        <span class="desk-window-tools">{props.tools}</span>
        <Tooltip text="Duplicate window" side="bottom">
          <button type="button" class="desk-title-button" aria-label="Duplicate window" onClick={() => props.onDuplicate()}>
            <Icon name="desk-duplicate" size={16} />
          </button>
        </Tooltip>
        <Tooltip text="Close window" side="bottom">
          <button type="button" class="desk-title-button" aria-label="Close window" onClick={() => props.onClose()}>
            <Icon name="desk-close" size={16} />
          </button>
        </Tooltip>
      </div>
      <div class="desk-window-body">{props.children}</div>
      <For each={HANDLES}>
        {(h) => (
          <div
            class={`desk-resize desk-resize-${h.name}`}
            onPointerDown={(e) => {
              e.stopPropagation();
              props.onActivate();
              track(e, (dx, dy) => props.onResize(h.edges, dx, dy), props.onGestureEnd);
            }}
          />
        )}
      </For>
      <Show when={linkMenu()}>
        <DeskLinkMenu
          anchor={() => linkButton}
          title="Windows of one colour show the same symbol"
          current={props.link}
          onPick={(color) => props.onLink(color)}
          onClose={() => setLinkMenu(false)}
        />
      </Show>
    </div>
  );
}
