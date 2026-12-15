/*
 * Pieces of the symbol search: highlighted text, row flags, filter chips and the empty-list art.
 */
import { createSignal, For, Show, type JSX } from "solid-js";
import { createPopover } from "../../../components/popover";
import { countryOfExchange, flagUrl } from "../../../data/country-flags";
import { IconSvg } from "../../../components/Icon";

/** Flag of a row: its own flag, else its country's (search data, else the
 *  exchange). */
export function rowFlag(row: { flagSrc?: string; country?: string; exchange?: string }): string | undefined {
  return row.flagSrc ?? flagUrl(row.country ?? countryOfExchange(row.exchange));
}

/** Split `text` so the matched `[a, b)` range renders inside an <em>. */
export function renderHighlighted(text: string, range: [number, number] | null): JSX.Element {
  if (!range) return text;
  const [a, b] = range;
  return (
    <>
      {text.slice(0, a)}
      <em>{text.slice(a, b)}</em>
      {text.slice(b)}
    </>
  );
}

export const caretIcon = () => (
  <IconSvg name="ui-caret-down-fill-12" class="symbol-search-filter-caret" />
);

/** A filter chip with its drop-down list (first option = no filter), or
 *  `onOpen` for a chip that opens its own panel. Set, it turns into a light
 *  pill with a reset button. */
export function FilterChip(props: {
  /** Shown while nothing is picked ("All sources"), and the menu's first row. */
  placeholder: string;
  value: string | null;
  options: string[];
  /** The options are data (agencies), not interface words: not translated. */
  dataOptions?: boolean;
  /** The sense of the options' words (`data-i18n-sense`): "Money" is a category of economic series here. */
  sense?: string;
  onPick: (v: string | null) => void;
  label?: string;
  icon?: string;
  onOpen?: () => void;
}) {
  const [open, setOpen] = createSignal(false);
  // The wrapper holds the button and its menu (capture phase: before the dialog stops the press).
  const wrap = createPopover(undefined, { onClose: () => setOpen(false), placement: false, active: open, press: "mousedown", escape: "none" });
  const pick = (v: string | null) => {
    props.onPick(v);
    setOpen(false);
  };
  const toggle = () => (props.onOpen ? props.onOpen() : setOpen((o) => !o));
  return (
    <div class="symbol-search-filter-wrap" ref={wrap}>
      <Show
        when={props.value}
        fallback={
          <button type="button" class="symbol-search-filter" aria-haspopup="listbox" aria-expanded={open()} onClick={toggle}>
            <span>{props.placeholder}</span>
            {caretIcon()}
          </button>
        }
      >
        <div class="symbol-search-filter-pill">
          <button type="button" class="symbol-search-filter-pill-main" aria-haspopup="listbox" aria-expanded={open()} onClick={toggle}>
            <Show when={props.icon}>
              <span class="symbol-search-filter-flag" aria-hidden="true"><img src={props.icon} alt="" /></span>
            </Show>
            <span data-no-translate={(props.dataOptions && !props.label) || undefined} data-i18n-sense={props.sense}>{props.label ?? props.value}</span>
          </button>
          <button type="button" class="symbol-search-filter-reset" aria-label="Reset" onClick={() => pick(null)}>
            <IconSvg name="ui-x-14-8" />
          </button>
        </div>
      </Show>
      <Show when={open()}>
        <div class="symbol-search-type-menu symbol-search-filter-menu" role="listbox" data-i18n-sense={props.sense}>
          <button type="button" role="option" aria-selected={!props.value} class={"symbol-search-type-option" + (!props.value ? " selected" : "")} onClick={() => pick(null)}>
            {props.placeholder}
          </button>
          <For each={props.options}>
            {(o) => (
              <button type="button" role="option" aria-selected={o === props.value} class={"symbol-search-type-option" + (o === props.value ? " selected" : "")} data-no-translate={props.dataOptions || undefined} onClick={() => pick(o)}>
                {o}
              </button>
            )}
          </For>
        </div>
      </Show>
    </div>
  );
}

/** Illustration of "No symbols match your criteria": a magnifying glass over
 *  an empty list (glyphs of the open icon set, placed in a 120 px box). */
export function NoSymbolsArt() {
  return (
    <svg class="symbol-search-none-icon" width="120" height="120" viewBox="0 0 120 120" aria-hidden="true">
      <path fill="var(--ot-text-muted)" transform="translate(13.04 20.04) scale(0.32)" d="M216,44H40A12,12,0,0,0,28,56V200a12,12,0,0,0,12,12H216a12,12,0,0,0,12-12V56A12,12,0,0,0,216,44Zm4,156a4,4,0,0,1-4,4H40a4,4,0,0,1-4-4V56a4,4,0,0,1,4-4H216a4,4,0,0,1,4,4ZM180,96a4,4,0,0,1-4,4H80a4,4,0,0,1,0-8h96A4,4,0,0,1,180,96Zm0,32a4,4,0,0,1-4,4H80a4,4,0,0,1,0-8h96A4,4,0,0,1,180,128Zm0,32a4,4,0,0,1-4,4H80a4,4,0,0,1,0-8h96A4,4,0,0,1,180,160Z" />
      <circle cx="78" cy="76" r="17" fill="var(--ot-surface-raised)" />
      <g fill="var(--ot-text)">
        <path transform="translate(54.2 52.2) scale(0.2125)" d="M229.66,218.34l-50.07-50.06a88.11,88.11,0,1,0-11.31,11.31l50.06,50.07a8,8,0,0,0,11.32-11.32ZM40,112a72,72,0,1,1,72,72A72.08,72.08,0,0,1,40,112Z" />
        <path transform="translate(67.38 65.38) scale(0.083)" d="M208.49,191.51a12,12,0,0,1-17,17L128,145,64.49,208.49a12,12,0,0,1-17-17L111,128,47.51,64.49a12,12,0,0,1,17-17L128,111l63.51-63.52a12,12,0,0,1,17,17L145,128Z" />
      </g>
    </svg>
  );
}
