/*
 * Latest news of a chart view (Events tab): the newest headline of the symbol
 * as a lollipop on the last bar, and its card.
 */
import { Show, createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import { iconNode } from "../inline-icon";
import { NEWS_MAX_AGE_MS, NEWS_UPDATE_MS, formatAgo, formatNewsDate } from "../news-lollipop";
import { getLatestNews, isSecondResolution, type NewsItem } from "../../../data/datafeed";
import { openUrl } from "@tauri-apps/plugin-opener";
import { type ChartCx } from "./context";
import type { Accessor, JSX, Setter } from "solid-js";
import { serverNow } from "../../../data/server-clock";
import { paneSizeOf } from "../axis-width";

/** What createNews adds to the chart context. */
export interface NewsApi {
  NewsCard: () => JSX.Element;
  newsCardOpen: Accessor<boolean>;
  setNewsCardOpen: Setter<boolean>;
  toggleNewsCard: () => void;
}

type Needs = Pick<
  ChartCx,
  "appearance" | "chart" | "fullSymbol" | "hidden" | "interval" | "leftAxisWidth" | "mainPane" | "mainPaneEpoch"
  | "newsLollipop" | "onShownHooks" | "paneBoxes" | "paneRoot" | "props" | "scaleGeom"
>;

export function createNews(cx: Needs): NewsApi {
  const { appearance, fullSymbol, hidden, newsLollipop, onShownHooks, props } = cx;
  // -- Latest news (Events tab) ------------------------------------------
  // Latest updates: the newest headline of the symbol, refreshed
  // every 5 min; none if it is older than 31 days; not on seconds
  // intervals. A headline that arrives after the first load raises the red
  // "new" dot until the lollipop is clicked.
  const [news, setNews] = createSignal<NewsItem | null>(null);
  const [newsHasNew, setNewsHasNew] = createSignal(false);
  const [newsCardOpen, setNewsCardOpen] = createSignal(false);
  const newsAvailable = createMemo(() => !isSecondResolution(cx.interval()));
  createEffect(() => {
    const sym = fullSymbol();
    const on = appearance().latestNews ?? true;
    const available = newsAvailable();
    setNews(null);
    setNewsHasNew(false);
    setNewsCardOpen(false);
    if (!sym || !on || !available) return;
    let alive = true;
    let lastId: string | null | undefined;
    const load = () =>
      getLatestNews(sym, 1)
        .then((list) => {
          if (!alive) return;
          const it = list[0] ?? null;
          const fresh = it && serverNow() - it.published < NEWS_MAX_AGE_MS ? it : null;
          if (lastId !== undefined && fresh && fresh.id !== lastId) setNewsHasNew(true);
          lastId = fresh?.id ?? null;
          setNews(fresh);
        })
        .catch(() => {});
    load();
    let lastLoad = Date.now();
    const timer = setInterval(() => {
      // Not in a browser tab left in the background either: its calls would
      // keep the web version's server running with no one looking.
      if (hidden() || document.hidden) return;
      lastLoad = Date.now();
      load();
    }, NEWS_UPDATE_MS);
    const onShow = () => {
      if (Date.now() - lastLoad < NEWS_UPDATE_MS) return;
      lastLoad = Date.now();
      load();
    };
    onShownHooks.add(onShow);
    onCleanup(() => { alive = false; clearInterval(timer); onShownHooks.delete(onShow); });
  });

  // Interval change closes the card.
  createEffect(() => { void props.interval; setNewsCardOpen(false); });
  createEffect(() => {
    newsLollipop.setState({ visible: news() !== null, hasNew: newsHasNew(), active: newsCardOpen() });
  });

  function toggleNewsCard() {
    if (!newsCardOpen()) setNewsHasNew(false);
    setNewsCardOpen(!newsCardOpen());
  }
  /** Card anchor (viewport px): point = lollipop centre - 10.5 - 8, card
   *  centred on it, bottom 6 px above it (measured on the earnings card). */
  const newsCardPos = () => {
    if (!newsCardOpen() || !cx.chart || !cx.paneRoot) return null;
    void cx.scaleGeom();
    void cx.mainPaneEpoch();
    const m = cx.mainPane();
    const c = newsLollipop.center(paneSizeOf(cx.chart, m).height);
    if (!c) return null;
    const r = cx.paneRoot.getBoundingClientRect();
    const top = cx.paneBoxes().find((b) => b.index === m)?.top ?? 0;
    const x = r.left + cx.leftAxisWidth() + c.x;
    const pointY = r.top + top + c.y - 10.5 - 8;
    const width = 300;
    return {
      left: Math.max(0, Math.min(window.innerWidth - width, Math.round(x - width / 2))),
      bottom: Math.round(window.innerHeight - (pointY - 6)),
      maxHeight: Math.max(0, Math.round(pointY - 6 - 15)),
    };
  };

  function NewsCard() {
    return (
      <Show when={news() && newsCardPos()}>
        {(pos) => (
          <div
            class="ot-news-card"
            style={{ left: `${pos().left}px`, bottom: `${pos().bottom}px`, "max-height": `${pos().maxHeight}px` }}
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div class="ot-news-card-title">
              {iconNode("glyph-news-28", { class: "ot-news-card-icon", "aria-hidden": "true" })}
              <span class="ot-news-card-heading">Latest updates</span>
            </div>
            <div class="ot-news-card-main">
              {/* OT has no news view yet, so the headline opens the article
                  in the browser. */}
              <button
                type="button"
                class="ot-news-item"
                onClick={() => {
                  const url = news()?.url;
                  setNewsCardOpen(false);
                  if (url) void openUrl(url).catch((e) => console.warn("[news] open article failed", e));
                }}
              >
                <div class="ot-news-item-header">
                  <span><time title={formatNewsDate(news()!.published)}>{formatAgo(news()!.published, serverNow())}</time></span>
                  <span>{news()!.publisher}</span>
                </div>
                <div class="ot-news-item-title">{news()!.title}</div>
                {/* No "See all" footer: there is no news list view. */}
              </button>
            </div>
          </div>
        )}
      </Show>
    );
  }

  return {
    NewsCard,
    newsCardOpen,
    setNewsCardOpen,
    toggleNewsCard,
  };
}
