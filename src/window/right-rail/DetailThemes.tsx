/*
 * The company's place in the Details panel, under its name: its sector and industry, then its themes as a tree, each
 * theme with its subthemes under it and every row with its purity (the share of the company's business in it, the
 * Themes screen's figures). Rows below 5% of the business fold under "+N" so the tree stays short; a symbol the
 * themes do not know shows no tree.
 */
import { createMemo, createResource, createSignal, For, Show } from "solid-js";
import { loadThemes, type Share, type Themes, type ThemeStock } from "../../data/themes";
import { titleCase } from "../../data/title-case";
import { shareText } from "../themes/themes-format";

/** Rows below this share are folded until the "+N" is clicked. */
const FOLD_BELOW = 0.05;

const DASH = "—";

type Props = {
  /** Bare ticker, as the themes index spells it. */
  ticker: string;
  sector: string | null | undefined;
  industry: string | null | undefined;
};

type Branch = { theme: Share; subthemes: Share[] };

/** The company's themes, largest first, each with its subthemes, largest first. */
function treeOf(themes: Themes, stock: ThemeStock): Branch[] {
  return stock.tags.map((theme) => ({
    theme,
    subthemes: stock.micros.filter(([id]) => themes.groups.get(id)?.parent === theme[0]),
  }));
}

export function DetailThemes(props: Props) {
  // The index is the Themes screen's, loaded once and kept an hour; without it (offline) the tree is left out.
  const [themes] = createResource(() => loadThemes().catch((): Themes | undefined => undefined));
  const tree = createMemo((): Branch[] => {
    const t = themes();
    const stock = t?.byTicker.get(props.ticker);
    return t && stock ? treeOf(t, stock) : [];
  });
  const nameOf = (id: string) => themes()?.groups.get(id)?.name ?? id;

  // Opened per company: a new symbol starts folded.
  const [openFor, setOpenFor] = createSignal<string | null>(null);
  const open = () => openFor() === props.ticker;
  const kept = (share: number, first: boolean) => open() || share >= FOLD_BELOW || first;
  const shown = createMemo(() =>
    tree()
      // A company that is only traces still shows its largest theme.
      .filter((b, i) => kept(b.theme[1], i === 0))
      .map((b) => ({ theme: b.theme, subthemes: b.subthemes.filter(([, share], i) => kept(share, i === 0)) })),
  );
  const folded = createMemo(() => {
    const all = tree().reduce((n, b) => n + 1 + b.subthemes.length, 0);
    return all - shown().reduce((n, b) => n + 1 + b.subthemes.length, 0);
  });

  const Node = (node: { share: Share; sub?: boolean }) => (
    <div class="watchlist-detail-theme" classList={{ "watchlist-detail-theme--sub": node.sub }} title={`${nameOf(node.share[0])} · ${shareText(node.share[1])}`} data-no-translate>
      <span class="watchlist-detail-theme-name">{nameOf(node.share[0])}</span>
      <span class="watchlist-detail-theme-share ot-value">{shareText(node.share[1])}</span>
    </div>
  );

  return (
    <dl class="watchlist-detail-class">
      <dt>Sector</dt>
      <dd data-no-translate>
        <Show when={props.sector} fallback={DASH}>
          {(name) => <span class="watchlist-detail-pill watchlist-detail-pill--sector" title={titleCase(name())}>{titleCase(name())}</span>}
        </Show>
      </dd>
      <dt>Industry</dt>
      <dd data-no-translate>
        <Show when={props.industry} fallback={DASH}>
          {(name) => <span class="watchlist-detail-pill watchlist-detail-pill--industry" title={titleCase(name())}>{titleCase(name())}</span>}
        </Show>
      </dd>
      <Show when={tree().length > 0}>
        <dt class="watchlist-detail-themes-title">Themes</dt>
        <dd class="watchlist-detail-themes">
          <For each={shown()}>
            {(b) => (
              <div class="watchlist-detail-theme-branch">
                <Node share={b.theme} />
                <For each={b.subthemes}>{(s) => <Node share={s} sub />}</For>
              </div>
            )}
          </For>
          <Show when={open() || folded() > 0}>
            <button type="button" class="watchlist-detail-theme-more" title={open() ? "Show less" : "Show more"} onClick={() => setOpenFor(open() ? null : props.ticker)}>
              <span data-no-translate>{open() ? "−" : `+${folded()}`}</span>
            </button>
          </Show>
        </dd>
      </Show>
    </dl>
  );
}
