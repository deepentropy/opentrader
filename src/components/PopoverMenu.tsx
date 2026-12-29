/*
 * Screener popovers: the shared rounded Menu (components/Menu.tsx) with this file's own placing, and its rows,
 * titles and dividers under the names the callers use.
 *
 * The popover opens under its anchor, start aligned (left, right in right to
 * left), with no gap, and is
 * clamped into the window. Outside press and Escape close it; a press on the
 * anchor is left to the anchor (so the anchor toggles).
 */
import { For, Show, createSignal, onCleanup, onMount, type JSX } from "solid-js";
import { Portal } from "solid-js/web";
import { Icon } from "./Icon";
import { Menu, MenuItem, MenuSeparator, MenuTitle } from "./Menu";
import { createPopover } from "./popover";
import { startAlignedLeft } from "./reading-direction";

type PopoverProps = {
  anchor: HTMLElement | undefined;
  onClose: () => void;
  class?: string;
  /** Fixed width (px); otherwise the content decides. */
  width?: number;
  /** A menu's width (px) at least, wider for longer labels (another language). */
  minWidth?: number;
  maxHeight?: number;
  /** Extra x/y offset from the anchor's bottom start corner (x toward the end side). */
  offset?: { x: number; y: number };
  children: JSX.Element;
};

export function Popover(props: PopoverProps) {
  let el!: HTMLDivElement;

  const place = () => {
    const a = props.anchor;
    if (!a || !el) return;
    const r = a.getBoundingClientRect();
    const W = document.documentElement.clientWidth;
    const H = document.documentElement.clientHeight;
    const max = props.maxHeight ?? 600;
    el.style.maxHeight = `${Math.min(max, H)}px`;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const x = startAlignedLeft(r, w, W, props.offset?.x ?? 0);
    let y = r.bottom + (props.offset?.y ?? 0);
    if (y + h > H) y = Math.max(0, Math.min(H - h, r.top - h));
    el.style.left = `${x}px`;
    el.style.top = `${Math.max(0, y)}px`;
  };

  // Nested popovers (selects) live in their own portal: presses there do not close this one.
  const popover = createPopover(() => props.anchor, {
    onClose: () => props.onClose(),
    placement: false,
    insideSelector: ".scr-popover",
    on: { target: "document", capture: true },
  });
  onMount(() => {
    place();
    const ro = new ResizeObserver(place);
    ro.observe(el);
    const onResize = () => place();
    window.addEventListener("resize", onResize);
    onCleanup(() => {
      ro.disconnect();
      window.removeEventListener("resize", onResize);
    });
  });

  return (
    <Portal mount={document.body}>
      <Menu
        ref={(node) => { el = node; popover(node); }}
        look="rounded"
        class={`scr-popover${props.class ? " " + props.class : ""}`}
        style={{ width: props.width ? `${props.width}px` : undefined, "min-width": props.minWidth ? `${props.minWidth}px` : undefined }}
        role="dialog"
      >
        {props.children}
      </Menu>
    </Portal>
  );
}

type ItemProps = {
  title: string;
  description?: string;
  icon?: string;
  /** Keep the 28 px icon column empty (menus whose other rows have icons). */
  iconSpace?: boolean;
  /** Right-side slot (counts, arrows). */
  right?: JSX.Element;
  selected?: boolean;
  disabled?: boolean;
  /** The title is data (a value of the loaded table), not interface text. */
  data?: boolean;
  onClick?: () => void;
};

/** One popover row. */
export function PopItem(props: ItemProps) {
  return (
    <MenuItem
      as="div"
      role="option"
      aria-selected={props.selected || undefined}
      aria-disabled={props.disabled || undefined}
      icon={props.icon ? <Icon name={props.icon} size={28} /> : undefined}
      iconSpace={props.iconSpace}
      description={props.description}
      trailing={props.right}
      selected={props.selected}
      onClick={() => !props.disabled && props.onClick?.()}
    >
      <Show when={props.data} fallback={props.title}>
        <span data-no-translate>{props.title}</span>
      </Show>
    </MenuItem>
  );
}

export function PopSectionTitle(props: { title: string }) {
  return <MenuTitle>{props.title}</MenuTitle>;
}

export function PopDivider() {
  return <MenuSeparator role="separator" />;
}

/** Search field of the list popovers. */
export function PopSearch(props: { value: string; onInput: (v: string) => void; autofocus?: boolean }) {
  let input!: HTMLInputElement;
  onMount(() => {
    if (props.autofocus !== false) input.focus();
  });
  return (
    <span class="scr-input">
      <input
        ref={input}
        type="text"
        placeholder="Search"
        aria-label="Search"
        spellcheck={false}
        autocomplete="off"
        value={props.value}
        onInput={(e) => props.onInput(e.currentTarget.value)}
      />
    </span>
  );
}

/** Nested list header with a back arrow ("< Market data"). */
export function PopBack(props: { title: string; onClick: () => void }) {
  return (
    <MenuItem as="div" class="scr-item-back" icon={<Icon name="scr-back" size={28} class="ot-flip-rtl" />} onClick={() => props.onClick()}>
      <span class="scr-item-title--strong">{props.title}</span>
    </MenuItem>
  );
}

/** Select-like dropdown button (manual setup, params). */
export function SelectButton(props: {
  label: string;
  icon?: string;
  options: { value: string; label: string; icon?: string; divider?: boolean }[];
  value: string;
  onChange: (v: string) => void;
  class?: string;
}) {
  let btn!: HTMLButtonElement;
  const [open, setOpen] = createSignal(false);
  return (
    <>
      <button
        ref={btn}
        type="button"
        role="combobox"
        aria-expanded={open()}
        class={`scr-select${props.class ? " " + props.class : ""}`}
        classList={{ "is-open": open() }}
        onClick={() => setOpen(!open())}
      >
        <Show when={props.icon}>
          <span class="scr-select-icon"><Icon name={props.icon!} size={18} /></span>
        </Show>
        <span class="scr-select-label">{props.label}</span>
        <span class="scr-select-caret"><Icon name="scr-caret-small" size={18} /></span>
      </button>
      <Show when={open()}>
        <Popover anchor={btn} onClose={() => setOpen(false)} width={btn.offsetWidth} offset={{ x: 0, y: 4 }} maxHeight={360}>
          <div class="scr-pop-scroll" role="listbox">
            <For each={props.options}>
              {(o) => (
                <>
                  <Show when={o.divider}><PopDivider /></Show>
                  <PopItem
                    title={o.label}
                    icon={o.icon}
                    selected={o.value === props.value}
                    onClick={() => {
                      props.onChange(o.value);
                      setOpen(false);
                    }}
                  />
                </>
              )}
            </For>
          </div>
        </Popover>
      </Show>
    </>
  );
}
