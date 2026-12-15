/*
 * The Scalping Desk: level 1 windows placed freely on a desk. Each window is a quote, a time and sales tape, a small
 * chart or a quote list; windows of one colour show the same symbol, with the chart tabs linked to that colour (in
 * every window of the app). The tab keeps the windows; a move or a resize is kept when the gesture ends.
 *
 * A typed letter opens the symbol search for the window in use (as a chart does), so a ticker and Enter changes its
 * symbol; on a quote list it adds rows. A quote list shows its own rows or one of the user's watchlists (edited in
 * the watchlist panel).
 */
import { For, Match, Show, Switch, createEffect, createMemo, createSignal, on, onCleanup, onMount } from "solid-js";
import { Icon } from "../../components/Icon";
import { translate, translateWith } from "../../i18n/translator";
import { SymbolSearchDialog } from "../header/SymbolSearchDialog";
import { isFullSymbol } from "../../data/symbol-name";
import { toFullSymbol } from "../../data/datafeed";
import { linkGroup } from "../../data/link-groups";
import { setLevel1 } from "../../data/level1";
import { clearSubscription, setSubscription } from "../../data/subscriptions";
import { realtimeActive } from "../../data/paid/plan";
import type { ScreenHost } from "../screens/ScreenTabView";
import { claimPanes, setScreenChartFocused } from "../screens/screen-charts";
import type { LinkColor } from "../shell/tab-linking";
import { DEFAULT_SYMBOL, makeTab, newPaneId, type PaneChart } from "../shell/tabs";
import type { DeskState, DeskWindow, DeskWindowKind } from "./desk-state";
import { added, closed, deskSymbols, duplicated, placed, raised, tiled, withDrawingsClosed, withLink, withPanes, withRow, withSymbol, withWatchlist, withoutRow } from "./desk-actions";
import { watchlistStore } from "../../data/watchlist-store";
import { snapMove, snapResize, type Edges, type Rect } from "./desk-geometry";
import { DeskWindowFrame } from "./DeskWindowFrame";
import { QuoteWindow } from "./QuoteWindow";
import { TapeWindow } from "./TapeWindow";
import { DeskChartWindow } from "./DeskChartWindow";
import { ListWindow } from "./ListWindow";
import "../../styles/desk.css";
import { trackScreenAction } from "../../data/screen-telemetry";

export type DeskScreenProps = ScreenHost & {
  tabId: string;
  state: DeskState;
  /** The tab's charts (one per chart window) and the one in focus. */
  panes: PaneChart[];
  activePane: number;
  onChange: (next: DeskState) => void;
};

const KIND_TITLE: Record<DeskWindowKind, string> = { quote: "Quote", tape: "Time and sales", chart: "Chart", list: "Quote list" };
/** Height of a window's title bar (styles/desk.css): a tape draws the rows that fit under it. */
const TITLE_H = 28;

const rectOf = (w: DeskWindow): Rect => ({ x: w.x, y: w.y, w: w.w, h: w.h });

export default function DeskScreen(props: DeskScreenProps) {
  let canvas: HTMLDivElement | undefined;
  const [active, setActive] = createSignal<string | null>(props.state.windows[props.state.windows.length - 1]?.id ?? null);
  /** The window being moved or resized: where the gesture started and where it is. */
  const [gesture, setGesture] = createSignal<{ id: string; from: Rect; rect: Rect } | null>(null);
  /** The symbol search, for the window `id`; `seed` is the letter that opened it. */
  const [search, setSearch] = createSignal<{ id: string; seed: string | null } | null>(null);
  const [room, setRoom] = createSignal({ w: 1280, h: 720 });

  const windowOf = (id: string) => props.state.windows.find((w) => w.id === id);
  /** The symbol a window shows: its colour's when it is linked and the colour has one, else its own. */
  const shown = (w: DeskWindow): string | undefined => (w.link ? (linkGroup(w.link)?.symbol ?? w.symbol) : w.symbol);
  /** The watchlist a list window shows, while it exists. */
  const followed = (w: DeskWindow) => (w.watchlist ? watchlistStore.lists().find((l) => l.id === w.watchlist) : undefined);
  /** A list window's rows: its watchlist's symbols (sections left out), else its own. */
  const rowsOf = (w: DeskWindow): readonly string[] => {
    const list = followed(w);
    return list ? [...list.extras, ...list.groups.flatMap((g) => g.rows)].map((r) => r.ticker) : (w.symbols ?? []);
  };

  // One window = one view, whatever changes in it: the list is its ids, in a steady order (the stacking order is
  // the state's, drawn with z-index, so raising a window moves no element).
  const ids = createMemo(() => props.state.windows.map((w) => w.id).sort(), undefined, { equals: (a, b) => a.length === b.length && a.every((x, i) => x === b[i]) });

  // Level 1 of every symbol on the desk; the same symbols are quoted (last, change, volume) like a watchlist's.
  const feed = `desk:${props.tabId}`;
  createEffect(() => {
    const symbols = deskSymbols(props.state, shown, rowsOf);
    setLevel1(feed, symbols);
    setSubscription(feed, symbols);
  });
  onCleanup(() => {
    setLevel1(feed, []);
    clearSubscription(feed);
  });

  // Each chart window shows a chart of the tab: a new window (or a copy) gets its pane, a closed one's goes.
  createEffect(() => {
    const charts = props.charts;
    if (!charts) return;
    const claims = props.state.windows
      .filter((w) => w.kind === "chart")
      .map((w) => ({ id: w.id, pane: w.pane, symbol: shown(w) ?? DEFAULT_SYMBOL, interval: w.interval ?? "1" }));
    const r = claimPanes(props.panes, props.activePane, claims, (seed) => makeTab({ symbol: seed.symbol, interval: seed.interval, session: "ETH" }).panes[0], newPaneId);
    if (!r.changed && !Object.keys(r.assign).length) return;
    const assigned = Object.keys(r.assign).length > 0;
    charts.update(props.tabId, { panes: r.panes, activePane: r.activePane, ...(assigned ? { screen: { kind: "desk", desk: withPanes(props.state, r.assign) } } : {}) });
  });
  const paneOf = (w: DeskWindow) => (w.pane ? props.panes.find((p) => p.id === w.pane) : undefined);
  /** Put a chart window's chart in focus (the app's chart actions act on the tab's active pane). */
  const focusChart = (w: DeskWindow) => {
    const i = w.pane ? props.panes.findIndex((p) => p.id === w.pane) : -1;
    if (i >= 0 && i !== props.activePane) props.charts?.update(props.tabId, { activePane: i });
  };
  createEffect(() => {
    const id = active();
    const w = id ? windowOf(id) : undefined;
    setScreenChartFocused(!!props.charts && w?.kind === "chart");
  });
  onCleanup(() => setScreenChartFocused(false));

  onMount(() => {
    if (!canvas) return;
    const measure = () => setRoom({ w: canvas!.clientWidth, h: canvas!.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(canvas);
    onCleanup(() => observer.disconnect());
  });

  // A letter typed with no field in use starts a symbol search for the window in use.
  onMount(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.key.length !== 1 || !/[a-zA-Z]/.test(e.key)) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
      if (document.querySelector('[role="dialog"]')) return;
      const id = active();
      const w = id ? windowOf(id) : undefined;
      // A list showing a watchlist takes its rows from there; a chart takes the app's symbol search, as on a chart tab.
      if (!id || !w || (w.kind === "list" && followed(w)) || (w.kind === "chart" && props.charts)) return;
      e.preventDefault();
      setSearch({ id, seed: e.key });
    };
    document.addEventListener("keydown", onKey);
    onCleanup(() => document.removeEventListener("keydown", onKey));
  });

  const activate = (id: string) => {
    setActive(id);
    const w = windowOf(id);
    if (w?.kind === "chart") focusChart(w);
    const next = raised(props.state, id);
    if (next !== props.state) props.onChange(next);
  };

  const others = (id: string) => props.state.windows.filter((w) => w.id !== id).map(rectOf);
  const move = (id: string) => (dx: number, dy: number) => {
    const w = windowOf(id);
    if (!w) return;
    const from = gesture()?.id === id ? gesture()!.from : rectOf(w);
    setGesture({ id, from, rect: snapMove(from, from.x + dx, from.y + dy, others(id)) });
  };
  const resize = (id: string) => (edges: Edges, dx: number, dy: number) => {
    const w = windowOf(id);
    if (!w) return;
    const from = gesture()?.id === id ? gesture()!.from : rectOf(w);
    setGesture({ id, from, rect: snapResize(from, edges, dx, dy, others(id)) });
  };
  const endGesture = (commit: boolean) => {
    const g = gesture();
    setGesture(null);
    if (commit && g) props.onChange(placed(props.state, g.id, g.rect));
  };

  /** A symbol picked for a window: its own, and its colour's when it is linked. */
  const setSymbol = (id: string, full: string) => {
    const w = windowOf(id);
    if (!w) return;
    props.onChange(withSymbol(props.state, id, full));
    if (w.link) props.onLinkSymbol(w.link, full);
  };
  /** A name from the symbol search as a full symbol, then `use`. */
  const resolved = (picked: string, use: (full: string) => void) => {
    if (isFullSymbol(picked)) use(picked.toUpperCase());
    else void toFullSymbol(picked).then(use, (e) => console.warn(`[desk] ${picked}: ${e}`));
  };
  const setLink = (id: string, color: LinkColor | undefined) => {
    const w = windowOf(id);
    if (!w) return;
    const symbol = shown(w);
    props.onChange(withLink(props.state, id, color, symbol));
    // A colour without a symbol yet takes this window's.
    if (color && symbol && !linkGroup(color)?.symbol) props.onLinkSymbol(color, symbol);
  };
  const add = (kind: DeskWindowKind) => {
    const like = active() ? windowOf(active()!) : undefined;
    const symbol = (like && shown(like)) ?? props.state.windows.map(shown).find((s) => !!s) ?? DEFAULT_SYMBOL;
    const next = added(props.state, kind, room().w, like, symbol);
    props.onChange(next);
    setActive(next.windows[next.windows.length - 1].id);
    trackScreenAction("desk", "window_added", { window: kind });
  };

  /** The desk's extent: the windows' reach, so the desk scrolls to a window placed beyond the view. */
  const extent = createMemo(() => {
    let w = 0;
    let h = 0;
    for (const win of props.state.windows) {
      const r = gesture()?.id === win.id ? gesture()!.rect : win;
      w = Math.max(w, r.x + r.w + 8);
      h = Math.max(h, r.y + r.h + 8);
    }
    return { w, h };
  });

  return (
    <div class="desk">
      <div class="desk-toolbar">
        <span class="desk-toolbar-label">Add window</span>
        <For each={["quote", "tape", "chart", "list"] as DeskWindowKind[]}>
          {(kind) => (
            <button type="button" class="desk-toolbar-button" title={translateWith("Add a {0} window", translate(KIND_TITLE[kind]))} onClick={() => add(kind)}>
              <Icon name={`desk-kind-${kind}`} size={18} />
              <span>{KIND_TITLE[kind]}</span>
            </button>
          )}
        </For>
        <span class="desk-toolbar-gap" />
        <button
          type="button"
          class="desk-toolbar-button"
          disabled={!props.state.windows.length}
          title="Lay the windows out side by side"
          onClick={() => props.onChange(tiled(props.state, room().w, room().h))}
        >
          <Icon name="screen-desk" size={16} />
          <span>Tile windows</span>
        </button>
        <span class="desk-toolbar-spacer" />
        <span class="desk-tier" classList={{ "is-live": realtimeActive() }}>
          {realtimeActive() ? "Real-time data" : "Data delayed by 15 minutes"}
        </span>
      </div>
      <div class="desk-canvas" ref={canvas}>
        <div class="desk-extent" style={{ width: `${extent().w}px`, height: `${extent().h}px` }} />
        <Show when={!props.state.windows.length}>
          <div class="desk-empty desk-empty-desk">The desk is empty. Add a window from the bar above.</div>
        </Show>
        <For each={ids()}>
          {(id) => {
            const win = createMemo(() => windowOf(id));
            const rect = () => (gesture()?.id === id ? gesture()!.rect : win() ? rectOf(win()!) : { x: 0, y: 0, w: 0, h: 0 });
            const symbol = () => (win() ? shown(win()!) : undefined);
            const slot = `desk-${props.tabId}-${id}`;
            return (
              <Show when={win()}>
                {(w) => (
                  <DeskWindowFrame
                    rect={rect()}
                    z={props.state.windows.findIndex((x) => x.id === id) + 1}
                    active={active() === id}
                    title={KIND_TITLE[w().kind]}
                    symbol={w().kind === "list" ? undefined : (symbol() ?? "")}
                    link={w().link}
                    onActivate={() => activate(id)}
                    onPickSymbol={() => setSearch({ id, seed: null })}
                    onLink={(color) => setLink(id, color)}
                    onDuplicate={() => props.onChange(duplicated(props.state, id, room().w))}
                    onClose={() => props.onChange(closed(props.state, id))}
                    onMove={move(id)}
                    onResize={resize(id)}
                    onGestureEnd={endGesture}
                    tools={
                      <>
                        <Show when={w().kind === "list"}>
                          <select
                            class="desk-list-source"
                            title="Symbols of the list"
                            aria-label="Symbols of the list"
                            onChange={(e) => props.onChange(withWatchlist(props.state, id, e.currentTarget.value || undefined))}
                          >
                            <option value="" selected={!followed(w())}>
                              Own symbols
                            </option>
                            <For each={watchlistStore.shownLists()}>
                              {(l) => (
                                <option value={l.id} selected={followed(w())?.id === l.id} data-no-translate>
                                  {l.emoji ? `${l.emoji} ${l.name}` : l.name}
                                </option>
                              )}
                            </For>
                          </select>
                          <Show when={!followed(w())}>
                            <button type="button" class="desk-title-button" title="Add symbols" aria-label="Add symbols" onClick={() => setSearch({ id, seed: null })}>
                              <Icon name="desk-add" size={16} />
                            </button>
                          </Show>
                        </Show>
                        <Show when={w().kind !== "list" && symbol()}>
                          <button
                            type="button"
                            class="desk-title-button"
                            title="Open on a chart tab"
                            aria-label="Open on a chart tab"
                            onClick={() => props.onOpenChart(symbol()!)}
                          >
                            <Icon name="desk-open-chart" size={16} />
                          </button>
                        </Show>
                      </>
                    }
                  >
                    <Switch>
                      <Match when={w().kind === "quote"}>
                        <QuoteWindow symbol={symbol()} slot={slot} />
                      </Match>
                      <Match when={w().kind === "tape"}>
                        <TapeWindow symbol={symbol()} slot={slot} height={rect().h - TITLE_H} />
                      </Match>
                      <Match when={w().kind === "chart" && props.charts && paneOf(w())}>
                        {(pane) => {
                          // The chart follows the window's symbol (its colour's), and the window the chart's (a
                          // symbol picked on the chart itself: legend, search, watchlist).
                          createEffect(
                            on(symbol, (s) => {
                              const p = pane();
                              if (!s || p.symbol === s) return;
                              props.charts!.update(props.tabId, { panes: props.panes.map((x) => (x.id === p.id ? { ...x, symbol: s } : x)) });
                            }),
                          );
                          createEffect(
                            on(
                              () => pane().symbol,
                              (s) => {
                                if (s && s !== symbol()) setSymbol(id, s);
                              },
                              { defer: true },
                            ),
                          );
                          return (
                            <DeskChartWindow
                              charts={props.charts!}
                              tabId={props.tabId}
                              pane={pane()}
                              paneIndex={props.panes.indexOf(pane())}
                              active={active() === id}
                              drawingsOpen={!w().drawingsClosed}
                              onToggleDrawings={() => props.onChange(withDrawingsClosed(props.state, id, !w().drawingsClosed))}
                              onFocus={() => focusChart(w())}
                            />
                          );
                        }}
                      </Match>
                      <Match when={w().kind === "list"}>
                        <ListWindow
                          symbols={rowsOf(w())}
                          readOnly={!!followed(w())}
                          current={w().link ? linkGroup(w().link!)?.symbol : undefined}
                          onPick={(s) => {
                            if (w().link) props.onLinkSymbol(w().link!, s);
                          }}
                          onOpenChart={props.onOpenChart}
                          onRemove={(s) => props.onChange(withoutRow(props.state, id, s))}
                        />
                      </Match>
                    </Switch>
                  </DeskWindowFrame>
                )}
              </Show>
            );
          }}
        </For>
      </div>
      <Show when={search()}>
        {(s) => {
          const target = () => windowOf(s().id);
          const isList = () => target()?.kind === "list";
          const has = (name: string) => (target()?.symbols ?? []).some((x) => x.toUpperCase() === name.toUpperCase());
          return (
            <SymbolSearchDialog
              activeSymbol={target() && !isList() ? shown(target()!) : undefined}
              seedQuery={s().seed}
              onSelect={(name) => {
                // Read before the search closes: once closed, `s` has no value to give.
                const id = s().id;
                const list = isList();
                setSearch(null);
                if (!list) resolved(name, (full) => setSymbol(id, full));
              }}
              onClose={() => setSearch(null)}
              watchlist={
                isList()
                  ? {
                      has,
                      add: (name) => {
                        // The window is read now: the symbol is resolved after the search may have closed.
                        const id = s().id;
                        resolved(name, (full) => props.onChange(withRow(props.state, id, full)));
                      },
                      addMany: (names) => {
                        const id = s().id;
                        // One after the other: each is added to the rows the one before left.
                        void names.reduce(
                          (done, name) => done.then(() => toFullSymbol(name).then((full) => props.onChange(withRow(props.state, id, full)), () => undefined)),
                          Promise.resolve(),
                        );
                      },
                      remove: (name) => props.onChange(withoutRow(props.state, s().id, target()?.symbols?.find((x) => x.toUpperCase() === name.toUpperCase()) ?? name)),
                      goTo: (name) => resolved(name, (full) => props.onOpenChart(full)),
                    }
                  : undefined
              }
            />
          );
        }}
      </Show>
    </div>
  );
}
