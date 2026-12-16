/*
 * The company's tags and micro-tags in the Details panel, under its sector and industry, each with its purity: the
 * share of the company's business in that group (the Themes screen's figures). A trace of business is folded under
 * "+N" so the rows stay short; a symbol the themes do not know shows nothing.
 */
import { createMemo, createResource, createSignal, For, Show } from "solid-js";
import { loadThemes, type Share, type Themes } from "../../data/themes";
import { shareText } from "../themes/themes-format";

/** Shares below this are folded until the "+N" is clicked. */
const FOLD_BELOW = 0.05;

type Props = {
  /** Bare ticker, as the themes index spells it. */
  ticker: string;
};

export function DetailThemes(props: Props) {
  // The index is the Themes screen's, loaded once and kept an hour; without it (offline) the rows are left out.
  const [themes] = createResource(() => loadThemes().catch((): Themes | undefined => undefined));
  const stock = createMemo(() => themes()?.byTicker.get(props.ticker));
  const nameOf = (id: string) => themes()?.groups.get(id)?.name ?? id;

  const Row = (row: { label: string; list: readonly Share[] }) => {
    const [open, setOpen] = createSignal(false);
    const kept = () => {
      const big = row.list.filter(([, share]) => share >= FOLD_BELOW);
      // A company that is only traces still shows its largest one.
      return big.length ? big : row.list.slice(0, 1);
    };
    const shown = () => (open() ? row.list : kept());
    const folded = () => row.list.length - kept().length;
    return (
      <Show when={row.list.length > 0}>
        <div class="watchlist-detail-themes-row">
          <span class="watchlist-detail-themes-label">{row.label}</span>
          <div class="watchlist-detail-themes-chips">
            <For each={shown()}>
              {([id, share]) => (
                <span class="watchlist-detail-theme" title={`${nameOf(id)} · ${shareText(share)}`} data-no-translate>
                  <span class="watchlist-detail-theme-name">{nameOf(id)}</span>
                  <span class="watchlist-detail-theme-share ot-value">{shareText(share)}</span>
                </span>
              )}
            </For>
            <Show when={folded() > 0}>
              <button type="button" class="watchlist-detail-theme-more" title={open() ? "Show less" : "Show more"} onClick={() => setOpen(!open())}>
                <span data-no-translate>{open() ? "−" : `+${folded()}`}</span>
              </button>
            </Show>
          </div>
        </div>
      </Show>
    );
  };

  return (
    <Show when={stock()} keyed>
      {(s) => (
        <div class="watchlist-detail-themes">
          <Row label="Tag" list={s.tags} />
          <Row label="Micro-tag" list={s.micros} />
        </div>
      )}
    </Show>
  );
}
