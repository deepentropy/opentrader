/*
 * The company's place in the Details panel: its sector and industry under its name (DetailClass), and two sections
 * under the panel's usual headings: its themes as a tree (DetailThemes), each theme with its subthemes under it and
 * every row with its purity (the share of the company's business in it, the Themes screen's figures), rows below 5% of
 * the business folded under "+N"; and the companies whose prices move with it (DetailMoves: the Themes screen's
 * neighbours, over the window picked there or here), a click on a ticker showing it on the chart. A symbol the themes
 * do not know shows neither section.
 */
import { createMemo, createResource, createSignal, For, Show } from "solid-js";
import { SegmentedControl } from "../../components/SegmentedControl";
import { Tooltip } from "../../components/Tooltip";
import { toFullSymbol } from "../../data/datafeed";
import { loadThemeDetail, loadThemes, relation, type Share, type Themes, type ThemeStock } from "../../data/themes";
import { titleCase } from "../../data/title-case";
import { translateWith } from "../../i18n/translator";
import { corrText, shareText } from "../themes/themes-format";
import { setThemesPrefs, themesPrefs } from "../themes/themes-prefs";

/** Rows below this share are folded until the "+N" is clicked. */
const FOLD_BELOW = 0.05;
/** Companies that move with it shown before the "+N". */
const MOVES_SHOWN = 5;

const DASH = "—";

type Props = {
  /** Bare ticker, as the themes index spells it. */
  ticker: string;
  /** Shows a symbol on the chart. */
  onPickSymbol?: (fullTicker: string) => void;
};

type Branch = { theme: Share; subthemes: Share[] };

/** The company's themes, largest first, each with its subthemes, largest first. */
function treeOf(themes: Themes, stock: ThemeStock): Branch[] {
  return stock.tags.map((theme) => ({
    theme,
    subthemes: stock.micros.filter(([id]) => themes.groups.get(id)?.parent === theme[0]),
  }));
}

/** Sector and industry as pills, each under its label. */
export function DetailClass(props: { sector: string | null | undefined; industry: string | null | undefined }) {
  return (
    <dl class="watchlist-detail-class">
      <dt>Sector</dt>
      <dd data-no-translate>
        <Show when={props.sector} fallback={DASH}>
          {(name) => (
            <span class="watchlist-detail-pill watchlist-detail-pill--sector" title={titleCase(name())}>
              {titleCase(name())}
            </span>
          )}
        </Show>
      </dd>
      <dt>Industry</dt>
      <dd data-no-translate>
        <Show when={props.industry} fallback={DASH}>
          {(name) => (
            <span class="watchlist-detail-pill watchlist-detail-pill--industry" title={titleCase(name())}>
              {titleCase(name())}
            </span>
          )}
        </Show>
      </dd>
    </dl>
  );
}

/** The themes as a tree, when the themes know the symbol. */
export function DetailThemes(props: { ticker: string }) {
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
      .map((b) => ({
        theme: b.theme,
        subthemes: b.subthemes.filter(([, share], i) => kept(share, i === 0)),
      })),
  );
  const folded = createMemo(() => {
    const all = tree().reduce((n, b) => n + 1 + b.subthemes.length, 0);
    return all - shown().reduce((n, b) => n + 1 + b.subthemes.length, 0);
  });

  const Node = (node: { share: Share; sub?: boolean }) => (
    <div
      class="watchlist-detail-theme"
      classList={{ "watchlist-detail-theme--sub": node.sub }}
      title={`${nameOf(node.share[0])} · ${shareText(node.share[1])}`}
      data-no-translate
    >
      <span class="watchlist-detail-theme-name">{nameOf(node.share[0])}</span>
      <span class="watchlist-detail-theme-share ot-value">{shareText(node.share[1])}</span>
    </div>
  );

  return (
    <Show when={tree().length > 0}>
      <section class="watchlist-detail-themes">
        <div class="watchlist-detail-section-heading watchlist-detail-themes-heading">
          <span>Themes</span>
          <span class="watchlist-detail-heading-unit">Purity</span>
        </div>
        <For each={shown()}>
          {(b) => (
            <div class="watchlist-detail-theme-branch">
              <Node share={b.theme} />
              <For each={b.subthemes}>{(s) => <Node share={s} sub />}</For>
            </div>
          )}
        </For>
        <Show when={open() || folded() > 0}>
          <Tooltip text={open() ? "Show less" : "Show more"} side="top">
            <button
              type="button"
              class="watchlist-detail-theme-more"
              onClick={() => setOpenFor(open() ? null : props.ticker)}
            >
              <span data-no-translate>{open() ? "−" : `+${folded()}`}</span>
            </button>
          </Tooltip>
        </Show>
      </section>
    </Show>
  );
}

/** The companies that move with the symbol, when the themes know it. */
export function DetailMoves(props: Props) {
  const [themes] = createResource(() => loadThemes().catch((): Themes | undefined => undefined));
  return (
    <Show when={themes()?.byTicker.get(props.ticker)} keyed>
      {(stock) => <Moves themes={themes()!} stock={stock} onPickSymbol={props.onPickSymbol} />}
    </Show>
  );
}

/** The companies whose prices move with `stock`, closest first, from its themes file. */
function Moves(props: { themes: Themes; stock: ThemeStock; onPickSymbol?: (fullTicker: string) => void }) {
  const [file] = createResource(
    () => props.stock.ticker,
    (ticker) => loadThemeDetail(ticker).catch(() => undefined),
  );
  const window = () => themesPrefs().window;
  const all = createMemo(() =>
    (file()?.moves[window()] ?? []).map((n) => {
      const other = props.themes.byTicker.get(n.ticker);
      return {
        ...n,
        name: other?.name,
        relation: other ? relation(props.stock, other) : undefined,
      };
    }),
  );
  const [open, setOpen] = createSignal(false);
  const shown = () => (open() ? all() : all().slice(0, MOVES_SHOWN));
  const pick = (ticker: string) => {
    if (!props.onPickSymbol) return;
    void toFullSymbol(ticker).then(props.onPickSymbol, () => props.onPickSymbol?.(ticker));
  };
  return (
    <Show when={file()}>
      <section class="watchlist-detail-themes">
        <div class="watchlist-detail-section-heading">{translateWith("Companies that move with {0}", props.stock.ticker)}</div>
        <div class="watchlist-detail-moves-head">
          <SegmentedControl
            class="watchlist-detail-moves-window"
            ariaLabel="Period"
            items={[
              { id: "126", label: "6 months" },
              { id: "504", label: "2 years" },
            ]}
            value={window()}
            onChange={(w) => setThemesPrefs({ window: w })}
          />
          <span class="watchlist-detail-heading-unit">Correlation</span>
        </div>
        <Show
          when={all().length > 0}
          fallback={
            <div class="watchlist-detail-moves-none">No company moved with it over this period: the stock is not traded enough, or not for long enough.</div>
          }
        >
          <For each={shown()}>
            {(n) => (
              <div class="watchlist-detail-move">
                <button
                  type="button"
                  class="watchlist-detail-move-ticker"
                  title={n.name}
                  disabled={!props.onPickSymbol}
                  onClick={() => pick(n.ticker)}
                  data-no-translate
                >
                  {n.ticker}
                </button>
                <Show when={n.relation === "micro"}>
                  <span class="watchlist-detail-move-badge watchlist-detail-move-badge--sub">same subtheme</span>
                </Show>
                <Show when={n.relation === "tag"}>
                  <span class="watchlist-detail-move-badge">same theme</span>
                </Show>
                <span class="watchlist-detail-move-corr ot-value" title="Correlation">
                  {corrText(n.corr)}
                </span>
              </div>
            )}
          </For>
          <Show when={all().length > MOVES_SHOWN}>
            <Tooltip text={open() ? "Show less" : "Show more"} side="top">
              <button type="button" class="watchlist-detail-theme-more" onClick={() => setOpen(!open())}>
                <span data-no-translate>{open() ? "−" : `+${all().length - MOVES_SHOWN}`}</span>
              </button>
            </Tooltip>
          </Show>
        </Show>
      </section>
    </Show>
  );
}
