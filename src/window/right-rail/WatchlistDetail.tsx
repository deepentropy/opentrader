/*
 * WatchlistDetail — the "Details" widget below the watchlist. Feature 6a
 * port of the mock's 319-LOC panel.
 *
 * Data sources (all per-ticker, light):
 *   • reference info → get_ticker_info  (gateway tickers/<T>)
 *   • live snapshot  → get_ticker_snapshot (gateway snapshot/<T>), then
 *     moved by the live quotes the watchlist rows read (data/quotes.ts)
 *   • 52w / perf / avg vol → computed client-side from the last year of daily
 *     candles (datafeed.getLastYearDailyBars)
 *
 * No static fallback — each field shows the gateway's value or `—` while the
 * fetch is in flight / failed. A single createResource keyed on the bare
 * ticker handles staleness, so a late reply for a previously-selected row
 * can't overwrite the current one.
 */
import { createEffect, createMemo, createResource, createSignal, For, onCleanup, onMount, Show, untrack, type JSX } from "solid-js";
import {
  exchangeName,
  getLastYearDailyBars,
  getTickerInfo,
  getTickerSnapshot,
  type Snapshot,
  type TickerInfo,
} from "../../data/datafeed";
import { iconMarkup } from "../../components/Icon";
import { iconBody, iconNode } from "../chart/inline-icon";
import { computeYearRange, type YearRange } from "./ticker-stats";
import { detailQuote, widenYearRange } from "./detail-quote";
import { quoteFor } from "../../data/quotes";
import { clearSubscription, setSubscription } from "../../data/subscriptions";
import { moveText, priceText } from "./watchlist/format";
import * as kv from "../../data/kv";
import { onAppEvent } from "../../data/app-events";
import { marketSession as marketSessionOf, type MarketSession } from "../../data/market-session";
import { isEconomicSymbol, isLocalSymbol } from "../../data/datafeed";
import { abbreviatedPrice } from "../chart/price-format";
import { localNumber } from "../../i18n/format";
import { fieldText, pluginFields } from "../../data/plugin-fields";
import { createPopover } from "../../components/popover";
import { translateWith } from "../../i18n/translator";
import { lastNoteOf } from "../../data/symbol-notes";
import { AllNotesPage, NotesCard, SymbolNotesPage } from "./notes/SymbolNotes";
import { serverNow } from "../../data/server-clock";
import { tickerOf } from "../../data/symbol-name";
import { DetailClass, DetailMoves, DetailThemes } from "./DetailThemes";
import { moveSection, reviveOrder, SECTION_IDS, type SectionId, type ToggledSection } from "./detail-sections";

const DASH = "—";

/** Pre/post-market crescent-moon glyph, shown left of the
 *  "Pre-market"/"Post-market" label. */
const MOON_ICON = iconMarkup("glyph-moon-fill-14");

/** Pre-market sun glyph — a sun for the morning pre-market session, vs the
 *  moon for after-hours. */
const SUN_ICON = iconMarkup("glyph-sun-fill-14");

/** A price on `symbol`'s tick grid (2 decimals without it, or until its session resolves). */
function fmtPrice(n: number | null | undefined, symbol?: string): string {
  if (n == null || !Number.isFinite(n)) return DASH;
  return priceText(n, symbol);
}
/** A signed move of `symbol`'s price `price`, with that price's tick decimals (2 without the price). */
function fmtSignedPrice(n: number | null | undefined, symbol?: string, price?: number | null): string {
  if (n == null || !Number.isFinite(n)) return DASH;
  const abs = price == null ? Math.abs(n).toFixed(2) : moveText(n, symbol, price);
  return n < 0 ? `−${abs}` : abs;
}
function fmtSignedPercent(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return DASH;
  if (n === 0) return localNumber("0.00%");
  const abs = Math.abs(n).toFixed(2);
  return localNumber(n < 0 ? `−${abs}%` : `${abs}%`);
}
function fmtCompact(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n) || n === 0) return DASH;
  const abs = Math.abs(n);
  const sign = n < 0 ? "−" : "";
  let scaled: number;
  let suffix: string;
  if (abs >= 1e12) { scaled = abs / 1e12; suffix = "T"; }
  else if (abs >= 1e9) { scaled = abs / 1e9; suffix = "B"; }
  else if (abs >= 1e6) { scaled = abs / 1e6; suffix = "M"; }
  else if (abs >= 1e3) { scaled = abs / 1e3; suffix = "K"; }
  else return localNumber(`${sign}${abs.toFixed(2)}`);
  return localNumber(`${sign}${scaled.toFixed(2)} ${suffix}`);
}
function fmtDomain(url: string | null | undefined): string {
  if (!url) return DASH;
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url.replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "");
  }
}
function shortFromSymbol(symbol: string | undefined): string {
  if (!symbol) return "";
  return tickerOf(symbol).trim().toUpperCase();
}

type Props = {
  /** Active chart symbol — "NASDAQ:INTC" or bare "INTC". */
  activeSymbol?: string;
  /** Panel height in px (driven by the rail's drag-to-resize divider).
   *  Overrides the CSS default; the body scrolls internally. */
  height?: number;
  /** The details render as an accordion widget under the list — a 48px
   *  header (chevron + logo + symbol) that collapses the body away. */
  collapsed?: boolean;
  onToggleCollapse?: () => void;
  /** Shows a symbol on the chart (a symbol picked in All notes). */
  onSymbolSelect?: (fullTicker: string) => void;
  /** Asks for at least this height (px): the box to write a note open. */
  onMinHeight?: (px: number) => void;
};

/** Height the details take while a note is written: its notes above the box, its buttons shown. */
const NOTES_WRITING_HEIGHT = 420;

type QuoteData = {
  /** The symbol these were read for: the live quote merged over them is this symbol's. */
  sym: string;
  info: TickerInfo | null;
  snap: Snapshot | null;
  /** When the snapshot was read (UNIX ms): a live quote received after it is newer. */
  readMs: number;
};

const PERIODS = ["1W", "1M", "3M", "6M", "YTD", "1Y"] as const;

// ── Detail-panel preferences (Settings header button) ──
// Settings toggles which sections show; dragging a section's heading orders them (detail-sections.ts).
const PREFS_KEY = "ot:watchlist:detail-prefs:v1";

type DetailPrefs = {
  sections: Record<ToggledSection, boolean>;
  order: SectionId[];
};
const DEFAULT_PREFS: DetailPrefs = {
  sections: { themes: true, moves: true, keyStats: true, performance: true, profile: true },
  order: reviveOrder(undefined),
};

/** The sections in the settings menu, by name. */
const SECTION_LABELS: Record<ToggledSection, string> = {
  themes: "Themes",
  moves: "Correlated stocks",
  keyStats: "Key stats",
  performance: "Performance",
  profile: "Profile",
};

function loadPrefs(): DetailPrefs {
  try {
    const raw = kv.getItem(PREFS_KEY);
    if (raw) {
      const p = JSON.parse(raw) as Partial<DetailPrefs>;
      return {
        sections: { ...DEFAULT_PREFS.sections, ...(p.sections ?? {}) },
        order: reviveOrder(p.order),
      };
    }
  } catch {
    /* malformed — fall back to defaults */
  }
  return { sections: { ...DEFAULT_PREFS.sections }, order: DEFAULT_PREFS.order };
}

/** Pointer travel (px) before a press on a section heading becomes a drag. */
const DRAG_START = 4;
/** Distance (px) from the body's top or bottom edge where a drag scrolls it. */
const DRAG_SCROLL_EDGE = 32;

/** A section being dragged: where the pointer is, the section it will land before (null: last), its heading for the
 *  ghost and its height for the placeholder. */
type SectionDrag = { id: SectionId; x: number; y: number; before: SectionId | null; label: string; height: number };

export function WatchlistDetail(props: Props) {
  const short = () => shortFromSymbol(props.activeSymbol);
  /** Full name ("NASDAQ:AAPL"): reference / snapshot / bars lookups and the
   *  note key (the provider tells listings apart). */
  const full = () => (props.activeSymbol ?? "").split(",")[0].trim().toUpperCase();

  // Header-button state: persisted prefs and the open settings popover.
  const [prefs, setPrefs] = createSignal<DetailPrefs>(loadPrefs());
  const [openPanel, setOpenPanel] = createSignal<"settings" | null>(null);
  // The notes pages shown in place of the details (#301): the symbol's notes or all notes; `allFrom`: where All
  // notes goes back to. `compose` changes when the box to write a note takes the cursor.
  const [notesView, setNotesView] = createSignal<"symbol" | "all" | null>(null);
  const [allFrom, setAllFrom] = createSignal<"symbol" | null>(null);
  const [compose, setCompose] = createSignal(0);
  const openNotes = (write: boolean) => {
    if (props.collapsed) props.onToggleCollapse?.();
    setOpenPanel(null);
    setNotesView("symbol");
    if (write) setCompose((n) => n + 1);
  };
  createEffect(() => {
    try {
      kv.setItem(PREFS_KEY, JSON.stringify(prefs()));
    } catch {
      /* best-effort */
    }
  });
  // Live cross-window sync for prefs (raw signal setter; the persist effect
  // above then re-writes an identical string, which kv dedups).
  onCleanup(kv.onExternalChange(PREFS_KEY, () => setPrefs(loadPrefs())));

  const hasNotes = () => !!lastNoteOf(full());
  // A data plugin's instrument values (circuit limits…), under the plugin's name (#383).
  const plugin = pluginFields(full);
  const togglePanel = (p: "settings") => {
    const opening = openPanel() !== p;
    setOpenPanel(opening ? p : null);
    // Header popovers drop BELOW the 48px header; while collapsed the pane clips
    // them (overflow:hidden), so expand first. Collapse state lives in RightRail
    // — we only ever expand here (guarded on props.collapsed), never collapse.
    if (opening && props.collapsed) props.onToggleCollapse?.();
  };
  const toggleSection = (k: ToggledSection) =>
    setPrefs((p) => ({ ...p, sections: { ...p.sections, [k]: !p.sections[k] } }));

  // Dragging a section by its heading: the section leaves the flow, a placeholder of its height shows where it lands.
  let bodyEl: HTMLDivElement | undefined;
  const [drag, setDrag] = createSignal<SectionDrag | null>(null);
  let stopDrag: (() => void) | null = null;
  onCleanup(() => stopDrag?.());
  /** The order shown: while dragging, the dragged section where it would land. */
  const shownOrder = () => {
    const d = drag();
    return d ? moveSection(prefs().order, d.id, d.before) : prefs().order;
  };
  function onSectionPointerDown(e: PointerEvent, id: SectionId) {
    const heading = (e.target as HTMLElement).closest(".watchlist-detail-section-heading");
    if (e.button !== 0 || !heading || (e.target as HTMLElement).closest("button, a, input") || !bodyEl) return;
    e.preventDefault();
    const body = bodyEl;
    const x0 = e.clientX;
    const y0 = e.clientY;
    let started = false;
    let lastY = y0;
    let scrollTop0 = 0;
    let frame = 0;
    // The other sections' middles with the dragged one out of the flow, in body-scroll terms.
    let slots: { id: SectionId; mid: number }[] = [];
    const place = (y: number): SectionId | null => {
      const at = y + body.scrollTop - scrollTop0;
      return slots.find((s) => s.mid > at)?.id ?? null;
    };
    const update = (x: number, y: number) => setDrag((d) => (d ? { ...d, x, y, before: place(y) } : d));
    // Near the body's top or bottom, the body scrolls while the pointer stays.
    const scroll = () => {
      const r = body.getBoundingClientRect();
      const step = lastY < r.top + DRAG_SCROLL_EDGE ? -8 : lastY > r.bottom - DRAG_SCROLL_EDGE ? 8 : 0;
      if (step) {
        body.scrollTop += step;
        const d = drag();
        if (d) update(d.x, lastY);
      }
      frame = requestAnimationFrame(scroll);
    };
    const onMove = (ev: PointerEvent) => {
      lastY = ev.clientY;
      if (!started) {
        if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < DRAG_START) return;
        started = true;
        const blocks = [...body.querySelectorAll<HTMLElement>("[data-section]")];
        const own = blocks.find((b) => b.dataset.section === id);
        const height = own?.getBoundingClientRect().height ?? 0;
        const ownTop = own?.getBoundingClientRect().top ?? 0;
        scrollTop0 = body.scrollTop;
        slots = blocks
          .filter((b) => b !== own && b.getBoundingClientRect().height > 0)
          .map((b) => {
            const r = b.getBoundingClientRect();
            const top = r.top > ownTop ? r.top - height : r.top;
            return { id: b.dataset.section as SectionId, mid: top + r.height / 2 };
          });
        document.body.style.cursor = "grabbing";
        setDrag({ id, x: ev.clientX, y: ev.clientY, before: place(ev.clientY), label: (heading.firstElementChild ?? heading).textContent ?? "", height });
        frame = requestAnimationFrame(scroll);
        return;
      }
      update(ev.clientX, ev.clientY);
    };
    const finish = (commit: boolean) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("keydown", onKey, true);
      cancelAnimationFrame(frame);
      stopDrag = null;
      const d = drag();
      setDrag(null);
      if (!started) return;
      document.body.style.cursor = "";
      if (commit && d) setPrefs((p) => ({ ...p, order: moveSection(p.order, d.id, d.before) }));
    };
    const onUp = () => finish(true);
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape" || !started) return;
      ev.stopPropagation();
      finish(false);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("keydown", onKey, true);
    stopDrag = () => finish(false);
  }

  // Outside-click / Esc closes any open header popover.
  const actionsEl = createPopover(undefined, {
    onClose: () => setOpenPanel(null),
    placement: false,
    active: () => !!openPanel(),
    escape: "pass",
    on: { target: "window", capture: false },
  });
  onMount(() => {
    // Watchlist rows ("Add note for …" in their menu, their notes mark) select
    // the row, then ask this pane for the symbol's notes.
    const offOpenNote = onAppEvent("wl-open-note", (d) => openNotes(d?.write ?? true));
    onCleanup(offOpenNote);
  });

  // Fast path: reference info + live snapshot, in parallel — these populate the
  // header, price, company, range and key-stats almost immediately. (An empty
  // `short` is falsy, so the resource simply doesn't fetch.)
  const [quote, { refetch: refetchQuote }] = createResource<QuoteData, string>(full, async (sym) => {
    const [info, snap] = await Promise.allSettled([
      getTickerInfo(sym),
      getTickerSnapshot(sym, () => untrack(full) === sym),
    ]);
    return {
      sym,
      info: info.status === "fulfilled" ? info.value : null,
      snap: snap.status === "fulfilled" ? snap.value : null,
      readMs: Date.now(),
    };
  });

  // Slow path: a separate resource for the 52w range / performance / avg volume
  // derived from daily candles (S3 flat files — cold-cache slow). Kept apart so
  // the rest of the panel never waits on it; these fields fill in when it lands.
  const [yr, { refetch: refetchYear }] = createResource<YearRange | null, string>(full, async (sym) => {
    try {
      return computeYearRange(await getLastYearDailyBars(sym, () => untrack(full) === sym));
    } catch {
      return null;
    }
  });
  // A shown imported series re-imported or synced: its new last bar (#437).
  onCleanup(
    onAppEvent("local-series-changed", ({ names }) => {
      const sym = untrack(full);
      if (!isLocalSymbol(sym) || !names.includes(sym.replace(/^LOCAL:/i, "").toUpperCase())) return;
      void refetchQuote();
      void refetchYear();
    }),
  );

  const i = () => quote()?.info ?? null;
  // Prices on the symbol's own tick grid, as the chart's "Default" precision (EURUSD 1.08646, a US stock 189.84);
  // a change keeps the decimals of the price it moved.
  const price = (n: number | null | undefined) => fmtPrice(n, full());
  const move = (n: number | null | undefined, from: number | null | undefined) => fmtSignedPrice(n, full(), from);
  // An economic series (reference): name, source agency and "Economy", its value and change abbreviated (no
  // percentage), no session, ranges, stats or profile.
  // An imported series (data/local-series) shows the same, with "Imported", its prices on its own grid and the
  // percentage.
  const local = () => isLocalSymbol(full());
  const econ = () => isEconomicSymbol(full()) || local();
  const econValue = (n: number | null | undefined) =>
    n == null || !Number.isFinite(n) ? DASH : localNumber(local() ? price(n) : abbreviatedPrice(n, fmtPrice));
  const econChange = (n: number | null | undefined) => {
    if (n == null || !Number.isFinite(n)) return DASH;
    if (local()) return localNumber(`${n > 0 ? "+" : n < 0 ? "−" : ""}${price(Math.abs(n))}`);
    return localNumber(n > 0 ? `+${abbreviatedPrice(n, fmtPrice)}` : abbreviatedPrice(n, fmtSignedPrice));
  };
  // The symbol's live quote moves the snapshot, as it moves its watchlist row. A symbol in no list gets one through
  // its own slot of the shared subscription (data/subscriptions.ts), released when the symbol changes. Economic and
  // imported series have no live feed: they keep the value read.
  createEffect(() => setSubscription("details", full() && !econ() ? [full()] : []));
  onCleanup(() => clearSubscription("details"));
  const s = createMemo(() => {
    const q = quote();
    if (!q) return null;
    return detailQuote(q.snap, econ() ? undefined : quoteFor(q.sym), q.readMs);
  });
  const y = () => widenYearRange(yr() ?? null, econ() ? null : s());

  const changeSign = () => {
    const c = s()?.change;
    if (c == null) return "";
    return c < 0 ? " down" : c > 0 ? " up" : "";
  };

  // Extended-hours (pre/post-market) price, derived from the regular close +
  // the ext move %: `last` is the regular close, `extChangePercent` is the
  // latest extended trade vs that close. price = close·(1+ext%); change = the
  // absolute delta. Used for the secondary pre/post-market price line.
  const extPrice = () => {
    const snap = s();
    if (!snap || snap.last == null || snap.extChangePercent == null) return null;
    return snap.last * (1 + snap.extChangePercent / 100);
  };
  const extChange = () => {
    const snap = s();
    if (!snap || snap.last == null || snap.extChangePercent == null) return null;
    return snap.last * (snap.extChangePercent / 100);
  };
  const extSign = () => {
    const e = s()?.extChangePercent;
    return e == null ? "" : e < 0 ? " down" : e > 0 ? " up" : "";
  };

  // Live clock tick (60s) so the session label flips at session boundaries
  // without a symbol change — the detail panel updates the label in place.
  const [now, setNow] = createSignal(new Date(serverNow()));
  onMount(() => {
    const id = window.setInterval(() => setNow(new Date(serverNow())), 60_000);
    onCleanup(() => window.clearInterval(id));
  });

  // Current session of the symbol's own market, matching the detail-panel
  // states. Pre/Post render in accent-blue; Open/Closed in grey
  // ("Post-market" = rgb(41,98,255); "Market closed" = rgb(140,140,140)).
  const marketSession = (): MarketSession | null => marketSessionOf(props.activeSymbol ?? "", now());
  const SESSION_LABEL: Record<MarketSession, string> = {
    open: "Market open",
    pre: "Pre-market",
    post: "Post-market",
    closed: "Market closed",
  };
  const marketState = () => {
    const sx = marketSession();
    return s() && sx ? SESSION_LABEL[sx] : "";
  };
  /** Pre/Post are the "extended" sessions — rendered in accent blue. */
  const sessionActive = () => {
    const sx = marketSession();
    return sx === "pre" || sx === "post";
  };

  const lastUpdate = () => {
    const snap = s();
    if (!snap || snap.updatedMs <= 0) return "";
    // Local time + the GMT offset (e.g. "21:59 GMT+2"), as in
    // "Last update at HH:MM GMT±X".
    const parts = new Intl.DateTimeFormat([], {
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
      timeZoneName: "shortOffset",
    }).formatToParts(new Date(snap.updatedMs));
    const hh = parts.find((p) => p.type === "hour")?.value ?? "";
    const mm = parts.find((p) => p.type === "minute")?.value ?? "";
    // "GMT+2" — strip the ":00" some platforms append.
    const tz = (parts.find((p) => p.type === "timeZoneName")?.value ?? "").replace(/:00$/, "");
    return translateWith("Last update at {0}", `${hh}:${mm} ${tz}`.trimEnd());
  };

  /** One section of the body (detail-sections.ts), nothing when hidden or empty. */
  const sectionView = (id: SectionId): JSX.Element => {
    switch (id) {
      case "themes":
        return <Show when={prefs().sections.themes}><DetailThemes ticker={short()} /></Show>;
      case "moves":
        return <Show when={prefs().sections.moves}><DetailMoves ticker={short()} onPickSymbol={props.onSymbolSelect} /></Show>;
      case "keyStats":
        return (
          <Show when={prefs().sections.keyStats}>
            <div class="watchlist-detail-section-heading">Key stats</div>
            <div class="watchlist-detail-stat-row">
              <span class="watchlist-detail-stat-label">Volume</span>
              <span class="watchlist-detail-stat-value">{fmtCompact(s()?.dayVolume)}</span>
            </div>
            <div class="watchlist-detail-stat-row">
              <span class="watchlist-detail-stat-label">Average Volume (30D)</span>
              <span class="watchlist-detail-stat-value">{fmtCompact(y()?.avgVolume30d)}</span>
            </div>
            <div class="watchlist-detail-stat-row">
              <span class="watchlist-detail-stat-label">Market capitalization</span>
              <span class="watchlist-detail-stat-value">{fmtCompact(i()?.marketCap)}</span>
            </div>
          </Show>
        );
      case "plugin":
        return (
          <Show when={plugin()}>
            {(p) => (
              <>
                <div class="watchlist-detail-section-heading" data-no-translate>{p().pluginName}</div>
                <For each={p().fields}>
                  {(f) => (
                    <div class="watchlist-detail-stat-row" data-no-translate>
                      <span class="watchlist-detail-stat-label">{f.name}</span>
                      <span class="watchlist-detail-stat-value">{fieldText(f.value)}</span>
                    </div>
                  )}
                </For>
              </>
            )}
          </Show>
        );
      case "performance":
        return (
          <Show when={prefs().sections.performance}>
            <div class="watchlist-detail-section-heading">Performance</div>
            <div class="watchlist-detail-perf-grid">
              <For each={PERIODS}>
                {(period) => {
                  const value = () => y()?.performance[period] ?? null;
                  const cls = () => {
                    const v = value();
                    return v == null ? "" : v < 0 ? " down" : v > 0 ? " up" : "";
                  };
                  return (
                    <div class="watchlist-detail-perf-cell">
                      <span class={`watchlist-detail-perf-value${cls()}`}>
                        {value() == null ? DASH : fmtSignedPercent(value())}
                      </span>
                      <span class="watchlist-detail-perf-period">{period}</span>
                    </div>
                  );
                }}
              </For>
            </div>
          </Show>
        );
      case "profile":
        return (
          <Show when={prefs().sections.profile}>
            <div class="watchlist-detail-section-heading">Profile</div>
            <div class="watchlist-detail-stat-row">
              <span class="watchlist-detail-stat-label">Website</span>
              <Show
                when={i()?.homepageUrl}
                fallback={<span class="watchlist-detail-stat-value">{DASH}</span>}
              >
                <a
                  class="watchlist-detail-stat-value watchlist-detail-link-strong"
                  data-no-translate
                  href={i()!.homepageUrl!}
                  target="_blank"
                  rel="noreferrer"
                >
                  {fmtDomain(i()!.homepageUrl)}
                </a>
              </Show>
            </div>
            <div class="watchlist-detail-stat-row">
              <span class="watchlist-detail-stat-label">Employees (FY)</span>
              <span class="watchlist-detail-stat-value">{fmtCompact(i()?.totalEmployees)}</span>
            </div>
            <div class="watchlist-detail-stat-row">
              <span class="watchlist-detail-stat-label">FIGI</span>
              <span class="watchlist-detail-stat-value watchlist-detail-mono">
                {i()?.figi ?? DASH}
                <Show when={i()?.figi}>
                  <button
                    type="button"
                    class="watchlist-detail-copy"
                    title="Copy FIGI"
                    aria-label="Copy FIGI"
                    onClick={() => void navigator.clipboard?.writeText(i()!.figi!).catch(() => {})}
                  >
                    {iconNode("glyph-copy-14", { "aria-hidden": "true" })}
                  </button>
                </Show>
              </span>
            </div>
            <Show when={i()?.description}>
              <p class="watchlist-detail-description" data-no-translate>{i()!.description}</p>
            </Show>
          </Show>
        );
    }
  };

  return (
    <aside
      class="watchlist-detail"
      classList={{ "is-collapsed": !!props.collapsed }}
      aria-label="Ticker details"
      data-test-id-widget-type="detail"
      style={props.collapsed ? undefined : props.height != null ? { height: `${props.height}px` } : undefined}
    >
      <Show when={notesView() === "symbol" && !props.collapsed}>
        <SymbolNotesPage
          symbol={full()}
          logoUrl={quote()?.info?.iconUrl}
          compose={compose()}
          onWriting={() => props.onMinHeight?.(NOTES_WRITING_HEIGHT)}
          onBack={() => setNotesView(null)}
          onAllNotes={() => {
            setAllFrom("symbol");
            setNotesView("all");
          }}
        />
      </Show>
      <Show when={notesView() === "all" && !props.collapsed}>
        <AllNotesPage
          onBack={() => setNotesView(allFrom())}
          onOpen={(symbol) => {
            if (symbol !== full()) props.onSymbolSelect?.(symbol);
            setNotesView("symbol");
          }}
        />
      </Show>
      <Show when={!notesView() || props.collapsed}>
      <header
        class="watchlist-detail-header"
        onClick={() => props.onToggleCollapse?.()}
      >
        <Show when={props.onToggleCollapse}>
          <button
            type="button"
            class="watchlist-detail-collapse"
            aria-label={props.collapsed ? "Expand details" : "Collapse details"}
            aria-expanded={!props.collapsed}
          >
            <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true" style={{ transform: props.collapsed ? "rotate(-90deg)" : undefined }} innerHTML={iconBody("glyph-caret-down-fill-12")} />
          </button>
        </Show>
        <Show
          when={quote()?.info?.iconUrl}
          fallback={
            <span class="ot-ticker-logo ot-ticker-logo--md watchlist-detail-logo" aria-hidden="true">
              {short().charAt(0) || DASH}
            </span>
          }
        >
          {(url) => (
            <img class="watchlist-detail-logo-img" src={url()} alt="" width="24" height="24" loading="lazy" />
          )}
        </Show>
        <span class="watchlist-detail-title" data-qa-id="details-element-symbol">
          {short() || DASH}
        </span>
        <div class="watchlist-detail-actions" ref={actionsEl} onClick={(e) => e.stopPropagation()}>
          <button
            type="button"
            class="watchlist-detail-action"
            classList={{ "is-active": hasNotes() }}
            data-name="details-add-note-button"
            title="Add note"
            aria-label="Add note"
            onClick={() => openNotes(true)}
          >
            {iconNode("glyph-note-pencil-22", { "aria-hidden": "true" })}
          </button>
          <button
            type="button"
            class="watchlist-detail-action"
            classList={{ "is-active": openPanel() === "settings" }}
            data-name="details-settings-button"
            title="Settings"
            aria-label="Settings"
            aria-haspopup="menu"
            aria-expanded={openPanel() === "settings"}
            onClick={() => togglePanel("settings")}
          >
            {iconNode("glyph-more-22", { "aria-hidden": "true" })}
          </button>

          {/* Settings popover — choose which sections appear. */}
          <Show when={openPanel() === "settings"}>
            <div class="watchlist-detail-popover" role="menu">
              <div class="watchlist-detail-popover-title">Sections</div>
              {/* In the panel's order. */}
              <For each={prefs().order.filter((id): id is ToggledSection => id !== "plugin")}>
                {(id) => (
                  <label class="watchlist-detail-check">
                    <input type="checkbox" checked={prefs().sections[id]} onChange={() => toggleSection(id)} />
                    <span>{SECTION_LABELS[id]}</span>
                  </label>
                )}
              </For>
            </div>
          </Show>
        </div>
      </header>

      <Show when={!props.collapsed}>
      <div class="watchlist-detail-body" ref={bodyEl}>
        {/* Company name · exchange — inline, dot-separated, with the MIC mapped
            to its common name (XNAS → NASDAQ): name link · dot · exchange
            span. */}
        <Show when={econ()}>
          <div class="watchlist-detail-row">
            <span class="watchlist-detail-company" data-no-translate>{i()?.name ?? DASH}</span>
          </div>
          <div class="watchlist-detail-row">
            <span class="watchlist-detail-exchange">{i()?.exchange ?? DASH}</span>
          </div>
          <div class="watchlist-detail-row watchlist-detail-tags">
            <span class="watchlist-detail-link watchlist-detail-link--disabled">{local() ? "Imported" : "Economy"}</span>
          </div>
          <div class="watchlist-detail-price-row">
            <span class="watchlist-detail-price">{econValue(s()?.last)}</span>
            <span class="watchlist-detail-currency" data-no-translate>{i()?.currency ?? ""}</span>
            <span class={`watchlist-detail-change${changeSign()}`}>{econChange(s()?.change)}</span>
            <Show when={local()}>
              <span class={`watchlist-detail-change${changeSign()}`}>{fmtSignedPercent(s()?.changePercent)}</span>
            </Show>
          </div>
          <NotesCard symbol={full()} onOpen={() => openNotes(false)} />
        </Show>
        <Show when={!econ()}>
        <div class="watchlist-detail-row">
          <span class="watchlist-detail-company" data-no-translate>{i()?.name ?? DASH}</span>
          <Show when={i()?.exchange}>
            <span class="watchlist-detail-dot" aria-hidden="true">·</span>
            <span class="watchlist-detail-exchange">{exchangeName(i()?.exchange)}</span>
          </Show>
        </div>
        <DetailClass sector={i()?.sector} industry={i()?.industry} />

        {/* Price line — big 28px price, then currency, ±change and ±change% all
            inline and left-packed at the price's baseline. (No realtime "R"
            badge: our data is delayed.) */}
        <div class="watchlist-detail-price-row">
          <span class="watchlist-detail-price">{localNumber(price(s()?.last))}</span>
          <span class="watchlist-detail-currency" data-no-translate>{i()?.currency ?? ""}</span>
          <span class={`watchlist-detail-change${changeSign()}`}>{localNumber(move(s()?.change, s()?.last))}</span>
          <span class={`watchlist-detail-change${changeSign()}`}>{fmtSignedPercent(s()?.changePercent)}</span>
        </div>

        {/* Session state + last update on ONE row, in this order:
            "— Market closed  Last update at …". Closed gets a dash glyph;
            pre/post keep their sun/moon icons. */}
        <Show when={marketState() || lastUpdate()}>
          <div class="watchlist-detail-market-state">
            <span
              class="watchlist-detail-state"
              classList={{ "is-extended": sessionActive(), "is-pre": marketSession() === "pre" }}
            >
              <Show when={sessionActive()}>
                <span
                  class="watchlist-detail-state-icon"
                  aria-hidden="true"
                  innerHTML={marketSession() === "pre" ? SUN_ICON : MOON_ICON}
                />
              </Show>
              <Show when={marketState() === "Market closed"}>
                <span class="watchlist-detail-state-dash" aria-hidden="true">—</span>
              </Show>
              {marketState()}
            </span>
            <Show when={lastUpdate()}>
              <span class="watchlist-detail-regular-update">{lastUpdate()}</span>
            </Show>
          </div>
        </Show>

        {/* Secondary pre/post-market price line — only during an extended
            session: the extended price + currency + its move (no icon; the
            session icon lives on the state row above). */}
        <Show when={sessionActive() && extPrice() != null}>
          <div class="watchlist-detail-ext-row">
            <span class="watchlist-detail-ext-price">{localNumber(price(extPrice()))}</span>
            <span class="watchlist-detail-currency" data-no-translate>{i()?.currency ?? ""}</span>
            <span class={`watchlist-detail-change${extSign()}`}>{localNumber(move(extChange(), extPrice()))}</span>
            <span class={`watchlist-detail-change${extSign()}`}>{fmtSignedPercent(s()?.extChangePercent)}</span>
          </div>
        </Show>

        <NotesCard symbol={full()} onOpen={() => openNotes(false)} />

        <div class="watchlist-detail-range">
          <span class="watchlist-detail-range-low">{localNumber(price(s()?.dayLow))}</span>
          <span class="watchlist-detail-range-label">Day's Range</span>
          <span class="watchlist-detail-range-high">{localNumber(price(s()?.dayHigh))}</span>
        </div>
        <div class="watchlist-detail-range">
          <span class="watchlist-detail-range-low">{localNumber(price(y()?.low))}</span>
          <span class="watchlist-detail-range-label">52wk Range</span>
          <span class="watchlist-detail-range-high">{localNumber(price(y()?.high))}</span>
        </div>

        {/* The sections, in the user's order (detail-sections.ts); a section's heading drags it. */}
        <div class="watchlist-detail-blocks" classList={{ "is-dragging": !!drag() }}>
          <For each={[...SECTION_IDS]}>
            {(id) => (
              <div
                class="watchlist-detail-block"
                classList={{ "is-dragged": drag()?.id === id }}
                data-section={id}
                style={{ order: shownOrder().indexOf(id) }}
                onPointerDown={(e) => onSectionPointerDown(e, id)}
              >
                {sectionView(id)}
              </div>
            )}
          </For>
          <Show when={drag()}>
            {(d) => (
              <div
                class="watchlist-detail-block-placeholder"
                style={{ order: shownOrder().indexOf(d().id), height: `${d().height}px` }}
                aria-hidden="true"
              />
            )}
          </Show>
        </div>
        <Show when={drag()}>
          {(d) => (
            <div class="watchlist-detail-block-ghost" style={{ left: `${d().x + 12}px`, top: `${d().y - 12}px` }} aria-hidden="true">
              {d().label}
            </div>
          )}
        </Show>
        </Show>
      </div>
      </Show>
      </Show>
    </aside>
  );
}
