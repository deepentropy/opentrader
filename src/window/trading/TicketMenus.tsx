/*
 * Order ticket pop-ups: a menu anchored under a button (the type menus of
 * the field labels, the equivalent drop-downs, ⋯, the presets menu), its
 * rows (title, info icon with a tooltip, value on the right, disabled with
 * a reason), and the field buttons (label menu, ⇄, equivalent drop-down).
 * The menu and its rows are the shared rounded menu (components/Menu.tsx).
 */
import { For, Show, createSignal, onCleanup, onMount, type JSX } from "solid-js";
import { Tooltip } from "../../components/Tooltip";
import { ChevronIcon } from "./icons";
import { IconSvg } from "../../components/Icon";
import { MenuItem, MenuPopover } from "../../components/Menu";

export type MenuRow = {
  title: string;
  /** Info icon tooltip. */
  info?: string;
  /** Value right of the title (equivalent menus). */
  value?: string;
  selected?: boolean;
  /** Tooltip of a disabled row (why). */
  disabled?: string | false;
  onSelect: () => void;
};

/** A menu under `anchor` (left edges aligned, or right edges with `alignEnd`). */
export function Popup(props: { anchor: HTMLElement; alignEnd?: boolean; onClose: () => void; class?: string; label?: string; matchWidth?: boolean; children: JSX.Element }) {
  onMount(() => {
    window.addEventListener("resize", props.onClose);
    onCleanup(() => window.removeEventListener("resize", props.onClose));
  });
  return (
    <MenuPopover
      look="rounded"
      anchor={() => props.anchor}
      onClose={() => props.onClose()}
      popoverOptions={{ placement: { align: props.alignEnd ? "end" : "start", gap: 4 }, on: { target: "window", capture: true } }}
      class={props.class ? `trd-menu ${props.class}` : "trd-menu"}
      role="menu"
      aria-label={props.label}
      style={props.matchWidth ? { "min-width": `${props.anchor.offsetWidth}px` } : undefined}
    >
      {props.children}
    </MenuPopover>
  );
}

export function InfoIcon() {
  return (
    <IconSvg name="ui-info-fill-16" class="trd-info-icon" />
  );
}

export function MenuRows(props: { rows: MenuRow[]; onClose: () => void }) {
  return (
    <For each={props.rows}>
      {(r) => {
        const row = (
          <MenuItem
            role="menuitemradio"
            aria-checked={!!r.selected}
            selected={!!r.selected}
            aria-disabled={!!r.disabled}
            // After the title: the info icon, then the value.
            trailing={
              r.info || r.value != null ? (
                <>
                  <Show when={r.info}>
                    {(t) => (
                      <Tooltip text={t()} side="top">
                        <span class="trd-menu-info">
                          <InfoIcon />
                        </span>
                      </Tooltip>
                    )}
                  </Show>
                  <Show when={r.value != null}>
                    <span class="trd-menu-value">{r.value}</span>
                  </Show>
                </>
              ) : undefined
            }
            onClick={() => {
              if (r.disabled) return;
              props.onClose();
              r.onSelect();
            }}
          >
            {r.title}
          </MenuItem>
        );
        return r.disabled ? (
          <Tooltip text={r.disabled} side="end">
            {row}
          </Tooltip>
        ) : (
          row
        );
      }}
    </For>
  );
}

/** Field label that opens its type menu ("Units ▾", "Take profit price ▾"). */
export function LabelMenu(props: { label: string; rows: MenuRow[] }) {
  const [open, setOpen] = createSignal(false);
  let btn!: HTMLButtonElement;
  return (
    <>
      <button type="button" ref={btn} class="trd-tk-label trd-tk-label-btn" classList={{ "is-open": open() }} aria-haspopup="menu" aria-expanded={open()} onClick={() => setOpen(!open())}>
        {props.label}
        <ChevronIcon open={open()} />
      </button>
      <Show when={open()}>
        <Popup anchor={btn} onClose={() => setOpen(false)} class="trd-menu-types">
          <MenuRows rows={props.rows} onClose={() => setOpen(false)} />
        </Popup>
      </Show>
    </>
  );
}

export function SwapIcon() {
  return (
    <IconSvg name="ui-swap-18" />
  );
}

/** ⇄: the typed value and its equivalent change places. */
export function SwapButton(props: { onClick: () => void; disabled?: boolean }) {
  return (
    <Tooltip text="Switches values" side="top">
      <button type="button" class="trd-tk-swap" aria-label="Switches values" disabled={props.disabled} onMouseDown={(e) => e.preventDefault()} onClick={() => props.onClick()}>
        <SwapIcon />
      </button>
    </Tooltip>
  );
}

/** A field picked from a list (a broker's own choice, the time in force): the value picked in a box with a caret, the
 *  list under it as wide as the box. */
export function SelectField(props: { value: string; rows: MenuRow[]; ariaLabel: string; disabled?: boolean; noTranslate?: boolean }) {
  const [open, setOpen] = createSignal(false);
  let btn!: HTMLButtonElement;
  return (
    <>
      <button
        type="button"
        ref={btn}
        class="trd-tk-input trd-tk-select"
        classList={{ "is-open": open() }}
        disabled={props.disabled}
        aria-haspopup="menu"
        aria-expanded={open()}
        aria-label={props.ariaLabel}
        onClick={() => setOpen(!open())}
      >
        <span class="trd-tk-select-value" data-no-translate={props.noTranslate || undefined}>
          {props.value}
        </span>
        <ChevronIcon open={open()} />
      </button>
      <Show when={open()}>
        <Popup anchor={btn} matchWidth onClose={() => setOpen(false)} class="trd-menu-select" label={props.ariaLabel}>
          <MenuRows rows={props.rows} onClose={() => setOpen(false)} />
        </Popup>
      </Show>
    </>
  );
}

/** The equivalent at the right of a field ("75 ticks ▾"), its type menu. */
export function EquivButton(props: { value: string; unit: string; rows: MenuRow[]; disabled?: boolean }) {
  const [open, setOpen] = createSignal(false);
  let btn!: HTMLButtonElement;
  return (
    <>
      <Tooltip text="Changes equivalent type" side="top">
        <button
          type="button"
          ref={btn}
          class="trd-tk-equiv"
          classList={{ "is-open": open() }}
          disabled={props.disabled}
          aria-haspopup="menu"
          aria-expanded={open()}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => setOpen(!open())}
        >
          <span class="trd-tk-equiv-value">{props.value}</span>
          <small>{props.unit}</small>
          <ChevronIcon open={open()} />
        </button>
      </Tooltip>
      <Show when={open()}>
        <Popup anchor={btn} alignEnd onClose={() => setOpen(false)} class="trd-menu-equiv">
          <MenuRows rows={props.rows} onClose={() => setOpen(false)} />
        </Popup>
      </Show>
    </>
  );
}
