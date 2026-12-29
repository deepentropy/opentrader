/*
 * The Scalping Desk: level 1 windows placed freely on a desk. Each window is a quote, a time and sales tape, a small
 * chart, a quote list, or the connected broker's positions, orders or past trades; windows of one colour show the same symbol, with the chart tabs linked to that colour (in
 * every window of the app). The tab keeps the windows; a move or a resize is kept when the gesture ends.
 *
 * A typed letter opens the symbol search for the window in use (as a chart does), so a ticker and Enter changes its
 * symbol; on a quote list it adds rows. A quote list shows its own rows or one of the user's watchlists (edited in
 * the watchlist panel), with its sections. A chart window shows one chart or several in a layout, all of its symbol.
 *
 * Windows are selected together with Ctrl, Cmd or Shift + a press on their title, or with a rectangle drawn on the
 * desk; a drag of one of them moves them all. The desk's colour, picked in its bar, is the one its actions go to:
 * new windows join it, the selected windows take it when it is picked, and a quote list without a colour of its own
 * sends its symbols to it.
 */
import { For, Match, Show, Switch, createEffect, createMemo, createSignal, on, onCleanup, onMount } from "solid-js";
import { Button } from "../../components/Button";
import { Icon } from "../../components/Icon";
import { Tooltip } from "../../components/Tooltip";
import { translate, translateWith } from "../../i18n/translator";
import { SelectControl } from "../../components/form";
import { SymbolSearchDialog } from "../header/SymbolSearchDialog";
import { isFullSymbol } from "../../data/symbol-name";
import { toFullSymbol } from "../../data/datafeed";
import { linkGroup } from "../../data/link-groups";
import { setLevel1 } from "../../data/level1";
import { clearSubscription, setSubscription } from "../../data/subscriptions";
import { realtimeActive } from "../../data/paid/plan";
import type { ScreenHost } from "../screens/ScreenTabView";
import { claimPanes, setScreenChartFocused } from "../screens/screen-charts";
import { LINK_PALETTE, type LinkColor } from "../shell/tab-linking";
import { DEFAULT_SYMBOL, makeTab, newPaneId, type PaneChart } from "../shell/tabs";
import { paneCount } from "../chart/layouts";
import { tickerOf } from "../../data/symbol-name";
import { DESK_KINDS, hasSymbol, type DeskState, type DeskWindow, type DeskWindowKind } from "./desk-state";
import {
  added,
  cellClaimId,
  closed,
  deskSymbols,
  duplicated,
  placedMany,
  raised,
  tiled,
  withDeskLink,
  withDrawingsClosed,
  withLayout,
  withLink,
  withPanes,
  withRow,
  withSizes,
  withSymbol,
  withWatchlist,
  withoutRow,
  withRowOrder,
} from "./desk-actions";
import { watchlistStore } from "../../data/watchlist-store";
import { snapMoveGroup, snapResize, touchedBy, type Edges, type Rect } from "./desk-geometry";
import { DeskWindowFrame } from "./DeskWindowFrame";
import { QuoteWindow } from "./QuoteWindow";
import { TapeWindow } from "./TapeWindow";
import { DeskChartToolbar, DeskChartWindow } from "./DeskChartWindow";
import { ListWindow, type ListSection } from "./ListWindow";
import { AccountPnl, AccountWindow, type AccountKind } from "./AccountWindow";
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

const KIND_TITLE: Record<DeskWindowKind, string> = {
  quote: "Quote",
  tape: "Time and sales",
  chart: "Chart",
  list: "Quote list",
  positions: "Positions",
  orders: "Orders",
  trades: "Trades",
};
const isAccount = (kind: DeskWindowKind): kind is AccountKind => kind === "positions" || kind === "orders" || kind === "trades";
/** Height of a window's title bar (styles/desk.css): a tape draws the rows that fit under it. */
const TITLE_H = 28;

const rectOf = (w: DeskWindow): Rect => ({ x: w.x, y: w.y, w: w.w, h: w.h });

export default function DeskScreen(props: DeskScreenProps) {
  let canvas: HTMLDivElement | undefined;
  const [active, setActive] = createSignal<string | null>(props.state.windows[props.state.windows.length - 1]?.id ?? null);
  /** The windows selected together (a drag of one moves them all). A plain press on a window outside it ends it. */
  const [selected, setSelected] = createSignal<readonly string[]>([]);
  const isSelected = (id: string) => selected().includes(id);
  /** The windows being moved or resized: where the gesture started and where they are. */
  const [gesture, setGesture] = createSignal<{ from: Record<string, Rect>; rects: Record<string, Rect> } | null>(null);
  /** The rectangle drawn on the desk to select windows, in desk pixels. */
  const [marquee, setMarquee] = createSignal<Rect | null>(null);
  /** The symbol search, for the window `id`; `seed` is the letter that opened it. */
  const [search, setSearch] = createSignal<{ id: string; seed: string | null } | null>(null);
  const [room, setRoom] = createSignal({ w: 1280, h: 720 });

  const windowOf = (id: string) => props.state.windows.find((w) => w.id === id);
  /** The symbol a window shows: its colour's when it is linked and the colour has one, else its own. */
  const shown = (w: DeskWindow): string | undefined => (w.link ? (linkGroup(w.link)?.symbol ?? w.symbol) : w.symbol);
  /** The watchlist a list window shows, while it exists. */
  const followed = (w: DeskWindow) => (w.watchlist ? watchlistStore.lists().find((l) => l.id === w.watchlist) : undefined);
  /** A list window's rows by section: its watchlist's (the rows before the first section, then each section), else
   *  its own. */
  const sectionsOf = (w: DeskWindow): ListSection[] => {
    const list = followed(w);
    if (!list) return [{ name: null, symbols: w.symbols ?? [] }];
    const head: ListSection[] = list.extras.length ? [{ name: null, symbols: list.extras.map((r) => r.ticker) }] : [];
    return [...head, ...list.groups.map((g) => ({ name: g.name, symbols: g.rows.map((r) => r.ticker) }))];
  };
  const rowsOf = (w: DeskWindow): readonly string[] => sectionsOf(w).flatMap((sec) => sec.symbols);
  /** The colour a list's or an account window's row goes to: its own, else the desk's. */
  const listColor = (w: DeskWindow): LinkColor | undefined => w.link ?? props.state.link;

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

  // Each chart window shows charts of the tab, one per cell of its layout: a new window (or a copy, or a cell added by
  // a layout) gets its panes, a new cell a copy of the window's first chart; a closed one's go.
  createEffect(() => {
    const charts = props.charts;
    if (!charts) return;
    const claims = props.state.windows
      .filter((w) => w.kind === "chart")
      .flatMap((w) =>
        Array.from({ length: paneCount(w.layout ?? "s") }, (_, i) => ({
          id: cellClaimId(w.id, i),
          pane: w.panes?.[i] ?? w.panes?.[0],
          symbol: shown(w) ?? DEFAULT_SYMBOL,
          interval: w.interval ?? "1",
        })),
      );
    const r = claimPanes(props.panes, props.activePane, claims, (seed) => makeTab({ symbol: seed.symbol, interval: seed.interval, session: "ETH" }).panes[0], newPaneId);
    if (!r.changed && !Object.keys(r.assign).length) return;
    const assigned = Object.keys(r.assign).length > 0;
    charts.update(props.tabId, { panes: r.panes, activePane: r.activePane, ...(assigned ? { screen: { kind: "desk", desk: withPanes(props.state, r.assign) } } : {}) });
  });
  /** A chart window's charts, in its cells' order. */
  const panesOf = (w: DeskWindow): PaneChart[] => (w.panes ?? []).map((id) => props.panes.find((p) => p.id === id)).filter((p): p is PaneChart => !!p);
  /** Put the chart of a chart window's `cell` in focus (the app's chart actions act on the tab's active pane); no
   *  cell: the one in focus when it is the window's, else its first. */
  const focusChart = (w: DeskWindow, cell?: number) => {
    const own = panesOf(w);
    const current = own.findIndex((p) => p.id === props.panes[props.activePane]?.id);
    const pane = own[cell ?? (current >= 0 ? current : 0)];
    const i = pane ? props.panes.indexOf(pane) : -1;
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

  // A letter typed with no field in use starts a symbol search for the window in use; Escape clears the selection.
  onMount(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && selected().length && !document.querySelector('[role="dialog"], [role="menu"]')) {
        setSelected([]);
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey || e.key.length !== 1 || !/[a-zA-Z]/.test(e.key)) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
      if (document.querySelector('[role="dialog"]')) return;
      const id = active();
      const w = id ? windowOf(id) : undefined;
      // A list showing a watchlist takes its rows from there; a chart takes the app's symbol search, as on a chart tab.
      if (!id || !w || (w.kind === "list" && followed(w)) || (w.kind === "chart" && props.charts) || isAccount(w.kind)) return;
      e.preventDefault();
      setSearch({ id, seed: e.key });
    };
    document.addEventListener("keydown", onKey);
    onCleanup(() => document.removeEventListener("keydown", onKey));
  });

  /** Put the chart of a chart window's `cell` in focus, the window being the one in use. */
  const focusCell = (w: DeskWindow) => (cell: number) => {
    if (active() !== w.id) activate(w.id);
    focusChart(w, cell);
  };
  /** A plain press on a window: it is the one in use, on top; a press outside the selection ends it. */
  const activate = (id: string) => {
    setActive(id);
    if (!selected().includes(id)) setSelected([]);
    const w = windowOf(id);
    if (w?.kind === "chart") focusChart(w);
    const next = raised(props.state, id);
    if (next !== props.state) props.onChange(next);
  };
  /** Ctrl, Cmd or Shift + a press on a title: the window joins the selection (with the one in use), or leaves it. */
  const toggleSelect = (id: string) => {
    const cur = selected().length ? selected() : active() && active() !== id ? [active()!] : [];
    const next = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id];
    setSelected(next);
    if (next.includes(id)) {
      setActive(id);
      const raisedState = raised(props.state, id);
      if (raisedState !== props.state) props.onChange(raisedState);
    }
  };

  /** The place of a window, the gesture's while one runs. */
  const placeOf = (w: DeskWindow): Rect => gesture()?.rects[w.id] ?? rectOf(w);
  /** The windows a drag of `id` moves: the selection when it is in it, else itself. */
  const groupOf = (id: string): string[] => (isSelected(id) ? selected().filter((x) => windowOf(x)) : [id]);
  const move = (id: string) => (dx: number, dy: number) => {
    const g = gesture();
    const ids = g ? Object.keys(g.from) : groupOf(id);
    const from = g?.from ?? Object.fromEntries(ids.map((x) => [x, rectOf(windowOf(x)!)]));
    const others = props.state.windows.filter((w) => !(w.id in from)).map(rectOf);
    const to = snapMoveGroup(ids.map((x) => from[x]), dx, dy, others);
    setGesture({ from, rects: Object.fromEntries(ids.map((x, i) => [x, to[i]])) });
  };
  const resize = (id: string) => (edges: Edges, dx: number, dy: number) => {
    const w = windowOf(id);
    if (!w) return;
    const from = gesture()?.from[id] ?? rectOf(w);
    const others = props.state.windows.filter((o) => o.id !== id).map(rectOf);
    setGesture({ from: { [id]: from }, rects: { [id]: snapResize(from, edges, dx, dy, others) } });
  };
  const endGesture = (commit: boolean) => {
    const g = gesture();
    setGesture(null);
    if (commit && g) props.onChange(placedMany(props.state, g.rects));
  };

  // A press on the desk itself draws a rectangle: the windows it touches are selected; a click ends the selection.
  const startMarquee = (e: PointerEvent) => {
    if (e.button !== 0 || !canvas || (e.target !== canvas && !(e.target as HTMLElement).classList.contains("desk-empty-desk"))) return;
    const el = canvas;
    const box = el.getBoundingClientRect();
    const at = (m: PointerEvent) => ({ x: m.clientX - box.left + el.scrollLeft, y: m.clientY - box.top + el.scrollTop });
    const start = at(e);
    const keep = e.ctrlKey || e.metaKey || e.shiftKey ? selected() : [];
    el.setPointerCapture(e.pointerId);
    e.preventDefault();
    const onMove = (m: PointerEvent) => {
      const p = at(m);
      const area = { x: Math.min(start.x, p.x), y: Math.min(start.y, p.y), w: Math.abs(p.x - start.x), h: Math.abs(p.y - start.y) };
      if (area.w < 3 && area.h < 3 && !marquee()) return;
      setMarquee(area);
      const hit = touchedBy(area, props.state.windows).map((w) => w.id);
      setSelected([...keep, ...hit.filter((x) => !keep.includes(x))]);
    };
    const onUp = () => {
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerup", onUp);
      el.removeEventListener("pointercancel", onUp);
      if (!marquee() && !keep.length) setSelected([]);
      setMarquee(null);
      const last = selected()[selected().length - 1];
      if (last) setActive(last);
    };
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerup", onUp);
    el.addEventListener("pointercancel", onUp);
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
  /** The desk's colour picked: its actions go to it from now on, and the windows selected take it. */
  const setDeskLink = (color: LinkColor | undefined) => {
    let next = withDeskLink(props.state, color);
    for (const id of selected()) {
      const w = windowOf(id);
      if (!w) continue;
      const symbol = shown(w);
      next = withLink(next, id, color, symbol);
      if (color && symbol && !linkGroup(color)?.symbol) props.onLinkSymbol(color, symbol);
    }
    props.onChange(next);
  };
  const deskColorHint = () =>
    selected().length
      ? translate("Colour of the desk: new windows and the selected ones take it; picked again, the desk has none")
      : translate("Colour of the desk: new windows take it; picked again, the desk has none");
  const add = (kind: DeskWindowKind) => {
    const like = active() ? windowOf(active()!) : undefined;
    // A new window of the desk's colour shows its symbol.
    const deskSymbol = props.state.link ? linkGroup(props.state.link)?.symbol : undefined;
    const symbol = deskSymbol ?? (like && shown(like)) ?? props.state.windows.map(shown).find((s) => !!s) ?? DEFAULT_SYMBOL;
    const next = added(props.state, kind, room().w, like, symbol);
    props.onChange(next);
    setActive(next.windows[next.windows.length - 1].id);
    setSelected([]);
    trackScreenAction("desk", "window_added", { window: kind });
  };

  /** The desk's extent: the windows' reach, so the desk scrolls to a window placed beyond the view. */
  const extent = createMemo(() => {
    let w = 0;
    let h = 0;
    for (const win of props.state.windows) {
      const r = placeOf(win);
      w = Math.max(w, r.x + r.w + 8);
      h = Math.max(h, r.y + r.h + 8);
    }
    return { w, h };
  });

  return (
    <div class="desk">
      <div class="desk-toolbar">
        <span class="desk-toolbar-label">Add window</span>
        <For each={DESK_KINDS}>
          {(kind) => (
            <>
              <Show when={kind === "positions"}>
                <span class="desk-toolbar-gap" />
              </Show>
              <Tooltip text={translateWith("Add a {0} window", translate(KIND_TITLE[kind]))} side="bottom">
                <Button
                  size={28}
                  textSize={12}
                  tone="ghost"
                  icon={<Icon name={`desk-kind-${kind}`} size={18} />}
                  onClick={() => add(kind)}
                >
                  {KIND_TITLE[kind]}
                </Button>
              </Tooltip>
            </>
          )}
        </For>
        <span class="desk-toolbar-gap" />
        <Tooltip text="Lay the windows out side by side" side="bottom">
          <Button
            size={28}
            textSize={12}
            tone="ghost"
            icon={<Icon name="screen-desk" size={16} />}
            disabled={!props.state.windows.length}
            onClick={() => props.onChange(tiled(props.state, room().w, room().h))}
          >
            Tile windows
          </Button>
        </Tooltip>
        <span class="desk-toolbar-gap" />
        <div class="desk-toolbar-colors" role="radiogroup" aria-label="Colour of the desk" title={deskColorHint()}>
          <span class="desk-toolbar-label">Colour</span>
          <For each={LINK_PALETTE}>
            {(p) => {
              const on = () => props.state.link === p.color;
              // The symbol the desk's windows of this colour show (the colour's, else their own), and the desk's colour's.
              const sym = () => {
                const own = props.state.windows.find((w) => w.link === p.color && hasSymbol(w.kind) && w.symbol)?.symbol;
                return on() || own ? (linkGroup(p.color)?.symbol ?? own) : undefined;
              };
              return (
                <button
                  type="button"
                  role="radio"
                  class="desk-toolbar-color"
                  classList={{ "is-current": on() }}
                  aria-checked={on()}
                  aria-label={p.color}
                  title={sym() ? `${p.color} · ${tickerOf(sym()!)}` : p.color}
                  // The colour in use, picked again: the desk has none.
                  onClick={() => setDeskLink(on() ? undefined : p.color)}
                >
                  <span class="desk-toolbar-swatch is-linked" style={{ "background-color": p.backgroundColor }} />
                  <Show when={sym()}>
                    {(s) => (
                      <span class="desk-toolbar-symbol" data-no-translate>
                        {tickerOf(s())}
                      </span>
                    )}
                  </Show>
                </button>
              );
            }}
          </For>
        </div>
        <span class="desk-toolbar-spacer" />
        <span class="desk-tier" classList={{ "is-live": realtimeActive() }}>
          {realtimeActive() ? "Real-time data" : "Data delayed by 15 minutes"}
        </span>
      </div>
      <div class="desk-canvas" ref={canvas} onPointerDown={startMarquee}>
        <div class="desk-extent" style={{ width: `${extent().w}px`, height: `${extent().h}px` }} />
        <Show when={!props.state.windows.length}>
          <div class="desk-empty desk-empty-desk">The desk is empty. Add a window from the bar above.</div>
        </Show>
        <For each={ids()}>
          {(id) => {
            const win = createMemo(() => windowOf(id));
            const rect = () => (win() ? placeOf(win()!) : { x: 0, y: 0, w: 0, h: 0 });
            const symbol = () => (win() ? shown(win()!) : undefined);
            const slot = `desk-${props.tabId}-${id}`;
            // A chart window's charts, and the one of them in focus (-1: none, its window is not the one in use).
            const panes = createMemo(() => (win()?.kind === "chart" ? panesOf(win()!) : []));
            const activeCell = () => (active() === id ? panes().findIndex((p) => p.id === props.panes[props.activePane]?.id) : -1);
            const hasCharts = () => win()?.kind === "chart" && !!props.charts && panes().length > 0;
            return (
              <Show when={win()}>
                {(w) => (
                  <DeskWindowFrame
                    rect={rect()}
                    z={props.state.windows.findIndex((x) => x.id === id) + 1}
                    active={active() === id}
                    selected={isSelected(id)}
                    title={KIND_TITLE[w().kind]}
                    symbol={hasSymbol(w().kind) ? (symbol() ?? "") : undefined}
                    link={w().link}
                    onActivate={() => activate(id)}
                    onToggleSelect={() => toggleSelect(id)}
                    onPickSymbol={isAccount(w().kind) ? undefined : () => setSearch({ id, seed: null })}
                    onLink={(color) => setLink(id, color)}
                    onDuplicate={() => props.onChange(duplicated(props.state, id, room().w))}
                    onClose={() => {
                      setSelected((cur) => cur.filter((x) => x !== id));
                      props.onChange(closed(props.state, id));
                    }}
                    onMove={move(id)}
                    onResize={resize(id)}
                    onGestureEnd={endGesture}
                    toolbar={hasCharts()}
                    tools={
                      <>
                        <Show when={hasCharts()}>
                          <DeskChartToolbar
                            charts={props.charts!}
                            layout={w().layout ?? "s"}
                            panes={panes()}
                            activeCell={activeCell()}
                            onLayout={(layout) => {
                              props.onChange(withLayout(props.state, id, layout));
                              trackScreenAction("desk", "chart_layout", { layout });
                            }}
                            onSession={(paneId, session) => {
                              props.charts!.update(props.tabId, { panes: props.panes.map((x) => (x.id === paneId ? { ...x, session } : x)) });
                              trackScreenAction("desk", "chart_session", { session });
                            }}
                            onFocus={focusCell(w())}
                          />
                        </Show>
                        <Show when={w().kind === "list"}>
                          <SelectControl
                            class="desk-list-source"
                            title="Symbols of the list"
                            ariaLabel="Symbols of the list"
                            value={followed(w())?.id ?? ""}
                            options={["", ...watchlistStore.shownLists().map((l) => l.id)]}
                            data
                            labelOf={(v) => {
                              const l = v ? watchlistStore.lists().find((x) => x.id === v) : undefined;
                              return !l ? translate("Own symbols") : l.emoji ? `${l.emoji} ${l.name}` : l.name;
                            }}
                            onPick={(v) => props.onChange(withWatchlist(props.state, id, v || undefined))}
                          />
                          <Show when={!followed(w())}>
                            <Tooltip text="Add symbols" side="bottom">
                              <button type="button" class="desk-title-button" aria-label="Add symbols" onClick={() => setSearch({ id, seed: null })}>
                                <Icon name="desk-add" size={16} />
                              </button>
                            </Tooltip>
                          </Show>
                        </Show>
                        <Show when={isAccount(w().kind) && (w().kind as AccountKind)}>
                          {(kind) => <AccountPnl kind={kind()} />}
                        </Show>
                        <Show when={hasSymbol(w().kind) && symbol()}>
                          <Tooltip text="Open on a chart tab" side="bottom">
                            <button
                              type="button"
                              class="desk-title-button"
                              aria-label="Open on a chart tab"
                              onClick={() => props.onOpenChart(symbol()!)}
                            >
                              <Icon name="desk-open-chart" size={16} />
                            </button>
                          </Tooltip>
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
                      <Match when={hasCharts()}>
                        {(_) => {
                          // The charts follow the window's symbol (its colour's), and the window a chart's (a symbol
                          // picked on one of them: legend, search, watchlist), which the others then take.
                          createEffect(
                            on(symbol, (s) => {
                              if (!s || panes().every((p) => p.symbol === s)) return;
                              const own = new Set(panes().map((p) => p.id));
                              props.charts!.update(props.tabId, { panes: props.panes.map((x) => (own.has(x.id) && x.symbol !== s ? { ...x, symbol: s } : x)) });
                            }),
                          );
                          createEffect(
                            on(
                              () => panes().map((p) => p.symbol),
                              (now, before) => {
                                const picked = now.find((s, i) => s !== before?.[i] && s !== symbol());
                                if (picked) setSymbol(id, picked);
                              },
                              { defer: true },
                            ),
                          );
                          return (
                            <DeskChartWindow
                              charts={props.charts!}
                              tabId={props.tabId}
                              layout={w().layout ?? "s"}
                              panes={panes()}
                              paneIndexes={panes().map((p) => props.panes.indexOf(p))}
                              activeCell={activeCell()}
                              sizes={w().sizes}
                              onSizes={(sizes) => props.onChange(withSizes(props.state, id, sizes))}
                              drawingsOpen={!w().drawingsClosed}
                              onToggleDrawings={() => props.onChange(withDrawingsClosed(props.state, id, !w().drawingsClosed))}
                              onFocus={focusCell(w())}
                            />
                          );
                        }}
                      </Match>
                      <Match when={w().kind === "list"}>
                        <ListWindow
                          sections={sectionsOf(w())}
                          source={followed(w())?.id ?? ""}
                          folded={followed(w())?.collapsed}
                          readOnly={!!followed(w())}
                          current={listColor(w()) ? linkGroup(listColor(w())!)?.symbol : undefined}
                          onPick={(s) => {
                            const color = listColor(w());
                            if (color) props.onLinkSymbol(color, s);
                          }}
                          onOpenChart={props.onOpenChart}
                          onRemove={(s) => props.onChange(withoutRow(props.state, id, s))}
                          onReorder={(order) => props.onChange(withRowOrder(props.state, id, order))}
                        />
                      </Match>
                      <Match when={isAccount(w().kind) && (w().kind as AccountKind)}>
                        {(kind) => (
                          <AccountWindow
                            kind={kind()}
                            onPick={(s) => {
                              const color = listColor(w());
                              if (color) props.onLinkSymbol(color, s);
                            }}
                          />
                        )}
                      </Match>
                    </Switch>
                  </DeskWindowFrame>
                )}
              </Show>
            );
          }}
        </For>
        <Show when={marquee()}>
          {(m) => <div class="desk-marquee" style={{ left: `${m().x}px`, top: `${m().y}px`, width: `${m().w}px`, height: `${m().h}px` }} />}
        </Show>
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
