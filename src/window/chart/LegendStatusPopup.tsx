/*
 * Popup of the chart legend's status pill (reference app 3.4.1, "chart-statuses-
 * popup"): under the pill, the section icon over the pill's icon, one section
 * per status shown — Bar Replay ("Replay mode") while the chart is in replay,
 * else the market status: coloured title, description and bold countdown, the
 * session bar of the exchange day (current-time marker, bounds of the current
 * part) and the exchange time zone. Closes on a click outside, Escape, a
 * scroll or resize, or a second click on the pill.
 */
import { For, Show, createMemo, createSignal, onCleanup, onMount } from "solid-js";
import { Portal } from "solid-js/web";
import { createPopover } from "../../components/popover";
import { cachedSymbolSessions, sessionsVersion } from "../../data/session";
import {
  FOOTPRINT_ICON,
  FOOTPRINT_STATUS_TEXT,
  WARNING_ICON,
  type LegendFootprint,
  MARKET_STATUS_TEXT,
  REPLAY_STATUS_TEXT,
  STATUS_ITEMS,
  countdownText,
  marketStatusAt,
  sessionTimeline,
  type MarketStatusKind,
  type Timeline,
  type TimelineSegment,
} from "./legend-status";
import { serverNow } from "../../data/server-clock";
import { Switch } from "../../components/form";
import { alertIntervalText } from "../../data/alert-condition";
import { listText } from "../../i18n/format";
import { translate, translateWith } from "../../i18n/translator";
import { splitSymbol } from "../../data/symbol-name";

const REPLAY_PATH = "M8 13 4 9l4-4zm4 0L8 9l4-4z";

type Props = {
  /** The status pill (the popup opens under it). */
  anchor: HTMLElement;
  /** Symbol whose sessions give the market status. */
  symbol?: string;
  /** The legend's market status (shown when not in replay). */
  marketStatus?: "open" | "pre" | "post" | "closed";
  replayStatus?: "select" | "pause" | "play" | null;
  /** A Volume footprint chart's status: its section follows. */
  footprint?: LegendFootprint | null;
  onFootprintTicks?: (on: boolean) => void;
  onClose: () => void;
};

export function LegendStatusPopup(props: Props) {
  let el!: HTMLDivElement;
  const [pos, setPos] = createSignal<{ left: number; top: number } | null>(null);
  // The countdown and the time marker follow the clock.
  const [clock, setClock] = createSignal(serverNow());
  const timer = window.setInterval(() => setClock(serverNow()), 10_000);
  onCleanup(() => window.clearInterval(timer));

  onMount(() => {
    const r = props.anchor.getBoundingClientRect();
    // The section icon sits over the pill's icon (16 px section padding, 1 px item padding).
    let left = Math.round(r.left - 15);
    const w = el.offsetWidth;
    if (left + w > window.innerWidth - 4) left = Math.max(4, window.innerWidth - w - 4);
    setPos({ left, top: Math.round(r.bottom + 7) });
    const onAway = () => props.onClose();
    window.addEventListener("resize", onAway);
    window.addEventListener("wheel", onAway, { capture: true, passive: true });
    onCleanup(() => {
      window.removeEventListener("resize", onAway);
      window.removeEventListener("wheel", onAway, true);
    });
  });
  const popover = createPopover(() => props.anchor, {
    onClose: props.onClose,
    placement: false,
    press: "mousedown",
    on: { target: "window", capture: true },
    escape: "pass",
  });

  const sessions = () => {
    sessionsVersion();
    return props.symbol ? cachedSymbolSessions(props.symbol) : null;
  };
  const market = createMemo(() => {
    const sec = clock() / 1000;
    const s = sessions();
    const kind: MarketStatusKind = s ? marketStatusAt(s, sec) : props.marketStatus ?? "closed";
    return {
      kind,
      item: STATUS_ITEMS[kind],
      text: MARKET_STATUS_TEXT[kind],
      countdown: s ? countdownText(s, sec) : null,
      timeline: s ? sessionTimeline(s, sec) : null,
    };
  });
  const replay = () => (props.replayStatus ? REPLAY_STATUS_TEXT[props.replayStatus === "select" ? "select" : "on"] : null);

  return (
    <Portal>
      <div
        ref={(node) => { el = node; popover(node); }}
        class="ot-lsp"
        data-qa-id="chart-statuses-popup"
        role="dialog"
        style={pos() ? { left: `${pos()!.left}px`, top: `${pos()!.top}px` } : { left: "-9999px", top: "-9999px" }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <Show
          when={replay()}
          fallback={
            <div class="ot-lsp-section">
              <span class="ot-lsp-icon ot-legend-status-item" style={{ color: market().item.color, "--status-overlay": market().item.overlay }} aria-hidden="true">
                <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 18 18" width="18" height="18"><path fill="currentColor" d={market().item.path} /></svg>
              </span>
              <div class="ot-lsp-desc">
                <span class="ot-lsp-title" style={{ color: market().text.color }}>{market().text.title}</span>
                <p class="ot-lsp-text">
                  <span class="ot-lsp-item">{market().text.description}</span>
                  <Show when={market().countdown}>
                    <span class="ot-lsp-item is-bold">{market().countdown}</span>
                  </Show>
                </p>
                <Show when={market().timeline}>{(t) => <SessionTimelineView t={t()} />}</Show>
              </div>
            </div>
          }
        >
          {(r) => (
            <div class="ot-lsp-section">
              <span
                class={`ot-lsp-icon ot-legend-status-item is-replay ${props.replayStatus === "select" ? "is-replay-select" : "is-replay-on"}`}
                aria-hidden="true"
              >
                <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 18 18" width="18" height="18"><path fill="currentColor" d={REPLAY_PATH} /></svg>
              </span>
              <div class="ot-lsp-desc">
                <span class="ot-lsp-title" style={{ color: r().color }}>{r().title}</span>
                <p class="ot-lsp-text">
                  <span class="ot-lsp-item">{r().text}</span>
                </p>
              </div>
            </div>
          )}
        </Show>
        <Show when={props.footprint}>{(fp) => <FootprintSections fp={fp()} onTicks={props.onFootprintTicks} />}</Show>
      </div>
    </Portal>
  );
}

/** The footprint sections: how buys and sells are told apart, the data the footprints are built from, the
 *  tick-based calculation switch; the incomplete tick data warning. */
function FootprintSections(props: { fp: LegendFootprint; onTicks?: (on: boolean) => void }) {
  const t = FOOTPRINT_STATUS_TEXT;
  const data = () => listText(props.fp.intervals.map((i) => (i === "1T" ? translate("ticks") : alertIntervalText(i, true))));
  return (
    <>
      <div class="ot-lsp-section">
        <span class="ot-lsp-icon ot-legend-status-item is-footprint" aria-hidden="true">
          <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 18 18" width="18" height="18"><path fill="currentColor" d={FOOTPRINT_ICON} /></svg>
        </span>
        <div class="ot-lsp-desc">
          <span class="ot-lsp-title" classList={{ "is-footprint-ticks": props.fp.ticks, "is-footprint-bars": !props.fp.ticks }}>{t.title}</span>
          <p class="ot-lsp-text">
            <span class="ot-lsp-item">{props.fp.ticks ? t.ticks : t.bars}</span>
          </p>
          <Show
            when={props.fp.intervals.length}
            fallback={<p class="ot-lsp-text ot-lsp-note">There is no data finer than this interval: the bars show as candles.</p>}
          >
            <p class="ot-lsp-text ot-lsp-note">{translateWith("Intrabar data: {0}.", data())}</p>
          </Show>
          <Show when={props.fp.ticksSupported && props.onTicks}>
            <div class="ot-lsp-switch">
              <Switch on={props.fp.tickData} label={translate(t.tickCalculation)} onChange={(on) => props.onTicks!(on)} />
              <span class="ot-lsp-switch-label">{t.tickCalculation}</span>
              <span class="ot-lsp-info" title={translate(t.tickTooltip)} aria-hidden="true">
                <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 18 18" width="18" height="18"><path fill="currentColor" d="M9 17A8 8 0 1 0 9 1a8 8 0 0 0 0 16Zm1-12a1 1 0 1 1-2 0 1 1 0 0 1 2 0ZM8.5 9.5H7V8h3v6H8.5V9.5Z" /></svg>
              </span>
            </div>
          </Show>
        </div>
      </div>
      <Show when={props.fp.incomplete}>
        <div class="ot-lsp-section">
          <span class="ot-lsp-icon ot-legend-status-item is-warning" aria-hidden="true">
            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 18 18" width="18" height="18"><path fill="currentColor" fill-rule="evenodd" d={WARNING_ICON} /></svg>
          </span>
          <div class="ot-lsp-desc">
            <span class="ot-lsp-title is-warning">{t.incompleteTitle}</span>
            <p class="ot-lsp-text">
              <span class="ot-lsp-item">
                {translateWith("Tick data for {0} doesn't cover the full session. Calculations start from the first available tick, so session totals and footprints may differ from other sources.", splitSymbol(props.fp.symbol).ticker)}
              </span>
            </p>
          </div>
        </div>
      </Show>
    </>
  );
}

/** The session bar (also the symbol info dialog's): a row per day, the
 *  current-time line across them, the bounds of the current part under them
 *  and the exchange time zone. `class` / `zoneClass` style it per host. */
export function SessionTimelineView(props: { t: Timeline; class?: string; zoneClass?: string }) {
  const pct = (v: number) => `${v * 100}%`;
  // Hover tooltip of a part (shown at once, 8 px above it, centred).
  const [hover, setHover] = createSignal<{ seg: TimelineSegment; x: number; y: number } | null>(null);
  const enter = (seg: TimelineSegment, e: MouseEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    setHover({ seg, x: r.left + r.width / 2, y: r.top - 8 });
  };
  return (
    <div class={`ot-lsp-timeline ${props.class ?? ""}`}>
      <div class="ot-lsp-days">
        <For each={props.t.days}>
          {(d) => (
            <div class="ot-lsp-day" classList={{ "is-active": d.active }}>
              <div class="ot-lsp-weekday">{d.weekday}</div>
              <div class="ot-lsp-segments">
                <For each={d.segments}>
                  {(s) => (
                    <div
                      class={`ot-lsp-segment is-${s.type}`}
                      classList={{ "is-start": s.start, "is-end": s.end, "is-small": s.to - s.from < 0.03 }}
                      style={{ left: pct(s.from), width: `calc(${pct(s.to - s.from)} + ${s.to - s.from < 0.03 ? 2 : 0}px)` }}
                      onMouseEnter={(e) => enter(s, e)}
                      onMouseLeave={() => setHover(null)}
                    />
                  )}
                </For>
              </div>
            </div>
          )}
        </For>
        <div class="ot-lsp-now-wrap">
          <div class="ot-lsp-now" style={{ left: pct(props.t.now) }} />
        </div>
      </div>
      <Show when={props.t.marks}>
        {(m) => (
          <div class="ot-lsp-day">
            <div class="ot-lsp-weekday" />
            <div class="ot-lsp-marks">
              <div class="ot-lsp-mark-seg" classList={{ "is-ends": m().alignEnds }} style={{ left: pct(m().left), width: pct(m().width) }}>
                <For each={m().titles}>{(title) => <div class="ot-lsp-mark">{title}</div>}</For>
              </div>
            </div>
          </div>
        )}
      </Show>
      <div class={`ot-lsp-zone ${props.zoneClass ?? ""}`}>{props.t.zone}</div>
      <Show when={hover()}>
        {(h) => (
          <Portal>
            <div class="ot-tooltip ot-tooltip-top ot-tooltip-normal ot-lsp-tip" role="tooltip" style={{ left: `${h().x}px`, top: `${h().y}px` }}>
              <span class={`ot-lsp-tip-title is-${h().seg.type}`}>{h().seg.tip.title}</span>{" "}
              <span class="ot-lsp-tip-time">{h().seg.tip.time}</span>
            </div>
          </Portal>
        )}
      </Show>
    </div>
  );
}
