/*
 * One company in full, on the right of the Themes screen: what it is, its weights in the categories, tags,
 * micro-tags and end markets, its lines of business as its latest report gives them, the products flagged as new,
 * and the companies whose prices move with its own. The weights come with the index, so they show at once; the rest
 * with the company's file.
 */
import { createEffect, createMemo, createSignal, For, on, Show } from "solid-js";
import { SegmentedControl } from "../../components/SegmentedControl";
import { Icon } from "../../components/Icon";
import { loadThemeDetail, relation, type MovesWindow, type Neighbour, type Relation, type Share, type ThemeDetail, type Themes, type ThemeStock } from "../../data/themes";
import { translateWith } from "../../i18n/translator";
import { numberText } from "../../i18n/format";
import type { ThemeQuote } from "./theme-quotes";
import { moveClass, priceText, signedPercentText } from "../../i18n/format";
import { corrText, dayText, millionsText, rangeText, shareText } from "./themes-format";

type Props = {
  themes: Themes;
  stock: ThemeStock | undefined;
  quoteOf: (ticker: string) => ThemeQuote | undefined;
  window: MovesWindow;
  onWindow: (window: MovesWindow) => void;
  onPickGroup: (id: string) => void;
  onPickTicker: (ticker: string) => void;
  onOpenChart: (ticker: string) => void;
};

/** Weights shown per list; the rest is a trace. */
const BARS_MAX = 8;

/** How far a new product is, as the report tells it. */
function stageText(stage: string): string {
  if (stage === "commercial_early") return "Early sales";
  if (stage === "scaling") return "Scaling up";
  if (stage === "pipeline") return "In development";
  return stage.replace(/_/g, " ");
}

export function CompanyDetail(props: Props) {
  const [detail, setDetail] = createSignal<{ ticker: string; detail?: ThemeDetail; error?: string } | null>(null);
  createEffect(
    on(
      () => props.stock?.ticker,
      (ticker) => {
        setDetail(null);
        if (!ticker) return;
        loadThemeDetail(ticker).then(
          (d) => props.stock?.ticker === ticker && setDetail({ ticker, detail: d }),
          (e) => props.stock?.ticker === ticker && setDetail({ ticker, error: e instanceof Error ? e.message : String(e) }),
        );
      },
    ),
  );
  const file = () => detail()?.detail;
  const nameOf = (id: string) => props.themes.groups.get(id)?.name ?? id;

  /** A list of weights as bars; a row picks its group when it is one. */
  const Bars = (bars: { title: string; list: readonly Share[]; nameOf: (id: string) => string; pick?: boolean }) => (
    <Show when={bars.list.length > 0}>
      <section class="themes-section">
        <h3>{bars.title}</h3>
        <For each={bars.list.slice(0, BARS_MAX)}>
          {([id, share]) => (
            <button type="button" class="themes-weight" classList={{ "is-plain": !bars.pick }} disabled={!bars.pick} onClick={() => props.onPickGroup(id)}>
              <span class="themes-weight-name" data-no-translate title={bars.nameOf(id)}>
                {bars.nameOf(id)}
              </span>
              <span class="themes-bar">
                <span class="themes-bar-fill" style={{ width: `${Math.min(100, share * 100)}%` }} />
              </span>
              <span class="themes-weight-share ot-value">{shareText(share)}</span>
            </button>
          )}
        </For>
      </section>
    </Show>
  );

  return (
    <div class="themes-detail">
      <Show when={props.stock} fallback={<div class="themes-hint">Pick a company to see its business and the companies that move with it.</div>}>
        {(stock) => {
          const quote = () => props.quoteOf(stock().ticker);
          const neighbours = createMemo((): (Neighbour & { stock?: ThemeStock; relation?: Relation })[] =>
            (file()?.moves[props.window] ?? []).map((n) => {
              const other = props.themes.byTicker.get(n.ticker);
              return { ...n, stock: other, relation: other ? relation(stock(), other) : undefined };
            }),
          );
          const related = (r: Relation) => neighbours().filter((n) => n.relation === r).length;
          return (
            <>
              <header class="themes-detail-head">
                <div class="themes-detail-id">
                  <span class="themes-detail-ticker" data-no-translate>
                    {stock().ticker}
                  </span>
                  <button type="button" class="themes-button" onClick={() => props.onOpenChart(stock().ticker)}>
                    <Icon name="desk-open-chart" size={18} />
                    <span>Open chart</span>
                  </button>
                </div>
                <div class="themes-detail-name" data-no-translate>
                  {stock().name}
                </div>
                <div class="themes-detail-industry" data-no-translate>
                  {[file()?.sector, file()?.industry || stock().industry].filter(Boolean).join(" · ")}
                </div>
              </header>
              <dl class="themes-facts themes-facts--row">
                <div>
                  <dt>Last</dt>
                  <dd class="ot-value">
                    {priceText(quote()?.last ?? stock().price)}
                    <Show when={quote()?.change != null}>
                      <span class={`themes-facts-move ${moveClass(quote()?.change)}`}>{signedPercentText(quote()?.change)}</span>
                    </Show>
                  </dd>
                </div>
                <div>
                  <dt>Float</dt>
                  <dd class="ot-value">{millionsText(stock().float)}</dd>
                </div>
                <div>
                  <dt title="Average traded value over 20 sessions, in dollars">ADV</dt>
                  <dd class="ot-value">{millionsText(stock().adv)}</dd>
                </div>
                <div>
                  <dt title="Average daily range over 20 sessions">ADR</dt>
                  <dd class="ot-value">{rangeText(stock().adr)}</dd>
                </div>
              </dl>
              <Show when={file()?.description}>
                <p class="themes-detail-description" data-no-translate>
                  {file()!.description}
                </p>
              </Show>
              <Show when={file()}>
                {(f) => <p class="themes-detail-report">{translateWith("From the report for the period to {0}, public on {1}.", dayText(f().report.periodEnd), dayText(f().report.available))}</p>}
              </Show>
              <Show when={stock().priceTheme}>
                {(id) => (
                  <section class="themes-section">
                    <h3>Price theme</h3>
                    <div class="themes-price-link">
                      <button type="button" class="themes-chip themes-chip--pick" data-no-translate title={nameOf(id())} onClick={() => props.onPickGroup(id())}>
                        <span class="themes-chip-name">{nameOf(id())}</span>
                      </button>
                      <Show when={stock().attached}>
                        <span class="themes-badge themes-badge--attached" title="None of its subthemes is in the price theme: its price moves with it">
                          attached by price
                        </span>
                      </Show>
                      <Show when={file()?.priceTheme?.corrOwn != null}>
                        <span class="themes-price-corr">{translateWith("correlation {0}", corrText(file()!.priceTheme!.corrOwn))}</span>
                      </Show>
                    </div>
                    <Show when={file()?.priceTheme?.bestOther && props.themes.groups.has(file()!.priceTheme!.bestOther!)}>
                      <div class="themes-price-link">
                        <span class="themes-price-label">Closest other theme</span>
                        <button
                          type="button"
                          class="themes-chip themes-chip--pick"
                          data-no-translate
                          title={nameOf(file()!.priceTheme!.bestOther!)}
                          onClick={() => props.onPickGroup(file()!.priceTheme!.bestOther!)}
                        >
                          <span class="themes-chip-name">{nameOf(file()!.priceTheme!.bestOther!)}</span>
                        </button>
                        <span class="themes-price-corr">{translateWith("correlation {0}", corrText(file()!.priceTheme!.corrBestOther))}</span>
                      </div>
                    </Show>
                  </section>
                )}
              </Show>
              <Bars title="Categories" list={stock().categories} nameOf={nameOf} pick />
              <Bars title="Themes" list={stock().tags} nameOf={nameOf} pick />
              <Bars title="Subthemes" list={stock().micros} nameOf={nameOf} pick />
              <Bars title="End markets" list={file()?.markets ?? []} nameOf={(id) => props.themes.markets.get(id) ?? id.replace(/_/g, " ")} />
              <Show when={file()?.lines.length}>
                <section class="themes-section">
                  <h3>Lines of business</h3>
                  <For each={file()!.lines}>
                    {(line) => (
                      <div class="themes-line" title={line.placedBecause || undefined} data-no-translate>
                        <span class="themes-line-share ot-value">{shareText(line.share)}</span>
                        <span class="themes-line-label">{line.label}</span>
                        <button type="button" class="themes-line-micro" title={nameOf(line.micro)} onClick={() => props.onPickGroup(line.micro)}>
                          {nameOf(line.micro)}
                        </button>
                      </div>
                    )}
                  </For>
                </section>
              </Show>
              <Show when={file()?.products.length}>
                <section class="themes-section">
                  <h3>New products</h3>
                  <For each={file()!.products}>
                    {(product) => (
                      <div class="themes-product">
                        <span class="themes-product-name" data-no-translate>
                          {product.name}
                        </span>
                        <span class="themes-badge">{stageText(product.stage)}</span>
                      </div>
                    )}
                  </For>
                </section>
              </Show>
              <Show when={(file()?.history.length ?? 0) > 1}>
                <section class="themes-section">
                  <h3>Earlier reports</h3>
                  <For each={[...file()!.history].reverse()}>
                    {(h) => (
                      <div class="themes-history">
                        <span class="themes-history-day ot-value">{dayText(h.periodEnd)}</span>
                        <span class="themes-history-micros" data-no-translate>
                          {h.micros
                            .slice(0, 3)
                            .map(([id, share]) => `${nameOf(id)} ${shareText(share)}`)
                            .join(" · ")}
                        </span>
                      </div>
                    )}
                  </For>
                </section>
              </Show>
              <section class="themes-section">
                <div class="themes-section-head">
                  <h3>{translateWith("Companies that move with {0}", stock().ticker)}</h3>
                  <SegmentedControl
                    class="themes-window"
                    ariaLabel="Period"
                    items={[
                      { id: "126", label: "6 months" },
                      { id: "504", label: "2 years" },
                    ]}
                    value={props.window}
                    onChange={props.onWindow}
                  />
                </div>
                <Show when={file()} fallback={<Show when={detail()?.error} fallback={<div class="themes-hint">Loading…</div>}>{(error) => <div class="themes-hint" data-no-translate>{error()}</div>}</Show>}>
                  <Show
                    when={neighbours().length > 0}
                    fallback={<div class="themes-hint">No company moved with it over this period: the stock is not traded enough, or not for long enough.</div>}
                  >
                    <div class="themes-relations">
                      <span class="themes-badge themes-badge--micro">{translateWith("{0} same subtheme", numberText(related("micro")))}</span>
                      <span class="themes-badge themes-badge--tag">{translateWith("{0} same theme", numberText(related("tag")))}</span>
                      <span class="themes-badge">{translateWith("{0} other", numberText(related("other")))}</span>
                    </div>
                    <For each={neighbours()}>
                      {(n) => (
                        <button type="button" class="themes-neighbour" disabled={!n.stock} onClick={() => props.onPickTicker(n.ticker)}>
                          <span class="themes-neighbour-ticker" data-no-translate>
                            {n.ticker}
                          </span>
                          <span class="themes-neighbour-name" data-no-translate title={n.stock?.name}>
                            {n.stock?.name ?? ""}
                          </span>
                          <Show when={n.relation === "micro"}>
                            <span class="themes-badge themes-badge--micro">same subtheme</span>
                          </Show>
                          <Show when={n.relation === "tag"}>
                            <span class="themes-badge themes-badge--tag">same theme</span>
                          </Show>
                          <span class="themes-bar themes-bar--corr">
                            <span class="themes-bar-fill" style={{ width: `${Math.max(0, Math.min(1, n.corr)) * 100}%` }} />
                          </span>
                          <span class="themes-neighbour-corr ot-value">{corrText(n.corr)}</span>
                        </button>
                      )}
                    </For>
                  </Show>
                </Show>
              </section>
            </>
          );
        }}
      </Show>
    </div>
  );
}
