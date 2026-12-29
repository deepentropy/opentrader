import { translateWith } from "../../../i18n/translator";
import { monthName } from "../../../i18n/format";
/*
 * Events of a chart view (Events tab): the Dividends / Splits / Earnings
 * lollipops along the bottom of the price pane, and the card a click on one
 * opens.
 *
 * Card (dark theme): 300 px wide, #1F1F1F, radius 10, padding 16 16 16 20,
 * a 4 px stripe of the marker colour on its left edge. Title row: 28 px icon
 * in the marker colour + 18 px / 600 title, 12 px under it. Rows: two 132 px
 * columns, 14 px text on 21 px lines; groups (Earnings, Revenue) under an
 * 11 px uppercase #8C8C8C title, 12 px above it, on 22 px lines. The card
 * sits centred over the marker, 8 px above its top. The reference card's
 * links to the company's financials page are left out (no such page here).
 */
import { For, Show, createEffect, createMemo, createResource, createSignal, untrack, type Accessor, type JSX, type Setter } from "solid-js";
import { aggregateUnitFor, getEvents, type ChartEvent } from "../../../data/datafeed";
import { iconMarkup } from "../../../components/Icon";
import { iconBody } from "../inline-icon";
import { formatChartTime } from "../time-format";
import { volumeFormat } from "../../../data/volume-format";
import { EVENT_STYLES } from "../event-markers";
import { eventsRevision } from "../../../data/plugin-events";
import { type ChartCx } from "./context";
import { paneSizeOf } from "../axis-width";

/** What createEvents adds to the chart context. */
export interface EventsApi {
  EventCard: () => JSX.Element;
  /** Index of the marker whose card is open, or null. */
  eventCard: Accessor<number | null>;
  setEventCard: Setter<number | null>;
  /** Click on a marker: toggles its card. */
  toggleEventCard: (index: number) => void;
  /** The markers of the symbol (time-ascending). */
  chartEvents: Accessor<ChartEvent[] | undefined>;
}

const MINUS = "−";
/** A value rounded to 3 decimals, minus sign U+2212. */
function third(v: number): string {
  const r = Math.round(v * 1000) / 1000;
  return (r < 0 ? MINUS : "") + String(Math.abs(r));
}

/** "Jun '25" of a period end (UNIX s, 00:00 UTC). */
function monthYear(sec: number): string {
  const d = new Date(sec * 1000);
  return `${monthName(d.getUTCMonth() + 1)} '${String(d.getUTCFullYear()).slice(-2)}`;
}

/** The card's icon by event kind (28 × 28, names of src/assets/icons). */
const ICONS: Record<string, string> = {
  dividend: "glyph-event-dividend-28",
  split: "glyph-event-split-28",
  earnings: "glyph-event-earnings-28",
};
/** After the close / before the open (18 × 18). */
const SESSION_ICONS = {
  amc: { icon: "glyph-status-post-18", title: "After market close" },
  bmo: { icon: "glyph-status-pre-18", title: "Before market open" },
};

type Row = { name: string; value: string; icon?: keyof typeof SESSION_ICONS };
type Group = { title: string; rows: Row[] };
type Card = { title: string; kind: ChartEvent["kind"]; rows: Row[]; groups: Group[] };

type Needs = Pick<
  ChartCx,
  "appearance" | "chart" | "eventMarkers" | "interval" | "leftAxisWidth" | "mainPane" | "mainPaneEpoch"
  | "paneBoxes" | "paneRoot" | "props" | "scaleGeom"
>;

export function createEvents(cx: Needs): EventsApi {
  const { appearance, eventMarkers, props } = cx;
  const [eventCard, setEventCard] = createSignal<number | null>(null);

  // Markers, fetched once per symbol (independent of the interval), and again when its data plugin changes them.
  const [events] = createResource(
    // A text key: another symbol's change leaves it equal, so this chart doesn't ask again.
    () => {
      const symbol = props.symbol ?? "";
      return symbol ? `${eventsRevision(symbol)}|${symbol}` : "";
    },
    (key) => {
      const symbol = key.slice(key.indexOf("|") + 1);
      return symbol ? getEvents(symbol).catch(() => []) : Promise.resolve([] as ChartEvent[]);
    },
  );
  createEffect(() => {
    const a = appearance();
    // Dividends, Splits and Earnings default ON, Earnings breaks OFF.
    const show = { dividend: a.eventsDividends ?? true, split: a.eventsSplits ?? true, earnings: a.eventsEarnings ?? true };
    const list = events() ?? [];
    eventMarkers.setData(list, show, a.earningsBreaks ?? false);
    // The card of a kind turned off closes.
    const open = untrack(eventCard);
    if (open !== null && !show[list[open]?.kind ?? "dividend"]) setEventCard(null);
  });
  createEffect(() => eventMarkers.setTheme(props.theme !== "light"));
  createEffect(() => eventMarkers.setCoarseBars(aggregateUnitFor(cx.interval()) !== null));
  // A new symbol or interval closes the card.
  createEffect(() => { void props.symbol; void props.interval; setEventCard(null); });
  createEffect(() => {
    const i = eventCard();
    eventMarkers.setActive(i);
  });

  function toggleEventCard(index: number) {
    setEventCard(eventCard() === index ? null : index);
  }

  const dateText = (sec: number) => {
    const a = appearance();
    return formatChartTime(sec, props.timeZone ?? "UTC", false, false, { dateFormat: a.dateFormat, dayOfWeek: a.dayOfWeek });
  };

  const card = createMemo<Card | null>(() => {
    const i = eventCard();
    const m = i === null ? undefined : eventMarkers.marker(i);
    if (!m) return null;
    if (m.kind === "dividend") {
      const rows: Row[] = [{ name: "Ex-dividend date", value: dateText(m.time) }];
      if (m.amount != null) rows.push({ name: "Amount", value: third(m.amount) });
      if (m.payDate != null) rows.push({ name: "Payment date", value: dateText(m.payDate) });
      return { title: "Dividends", kind: m.kind, rows, groups: [] };
    }
    if (m.kind === "split") {
      const title = m.to != null && m.from != null ? translateWith("Split: {0}/{1}", m.to, m.from) : "Split";
      return { title, kind: m.kind, rows: [{ name: dateText(m.time), value: "" }], groups: [] };
    }
    const rows: Row[] = [{ name: "Date", value: dateText(m.time), icon: m.session ?? undefined }];
    if (m.periodEnd != null) rows.push({ name: "Period Ending", value: monthYear(m.periodEnd) });
    const groups: Group[] = [];
    if (m.eps != null) groups.push({ title: "Earnings", rows: [{ name: "Reported", value: third(m.eps) }] });
    if (m.revenue != null) groups.push({ title: "Revenue", rows: [{ name: "Reported", value: volumeFormat(m.revenue) }] });
    return { title: m.revenue != null ? "Earnings & Revenue" : "Earnings", kind: m.kind, rows, groups };
  });

  /** Card anchor (viewport px): centred over the marker, 8 px above its top. */
  const cardPos = () => {
    const i = eventCard();
    if (i === null || !cx.chart || !cx.paneRoot) return null;
    void cx.scaleGeom();
    void cx.mainPaneEpoch();
    const m = cx.mainPane();
    const p = eventMarkers.placed(paneSizeOf(cx.chart, m).height).find((q) => q.index === i);
    if (!p) return null;
    const r = cx.paneRoot.getBoundingClientRect();
    const top = cx.paneBoxes().find((b) => b.index === m)?.top ?? 0;
    const x = r.left + cx.leftAxisWidth() + p.cx;
    const pointY = r.top + top + p.cy - p.size / 2 - 8;
    const width = 300;
    return {
      left: Math.max(0, Math.min(window.innerWidth - width, Math.round(x - width / 2))),
      bottom: Math.round(window.innerHeight - pointY),
      maxHeight: Math.max(0, Math.round(pointY - 15)),
    };
  };

  function EventCard() {
    return (
      <Show when={card()}>
        {(c) => (
          <Show when={cardPos()}>
            {(pos) => {
              const color = () => {
                const st = EVENT_STYLES[c().kind];
                return props.theme === "light" ? st.color.light : st.color.dark;
              };
              return (
                <div
                  class="ot-event-card"
                  style={{ left: `${pos().left}px`, bottom: `${pos().bottom}px`, "max-height": `${pos().maxHeight}px`, "--ot-event-color": color() }}
                  onMouseDown={(e) => e.stopPropagation()}
                >
                  <div class="ot-event-card-title">
                    <svg class="ot-event-card-icon" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" aria-hidden="true" innerHTML={iconBody(ICONS[c().kind])} />
                    <span class="ot-event-card-heading">{c().title}</span>
                  </div>
                  <div class="ot-event-card-rows">
                    <For each={c().rows}>{(row) => <EventRow row={row} />}</For>
                  </div>
                  <For each={c().groups}>
                    {(g) => (
                      <div class="ot-event-card-group">
                        <div class="ot-event-card-group-title">{g.title}</div>
                        <For each={g.rows}>{(row) => <EventRow row={row} />}</For>
                      </div>
                    )}
                  </For>
                </div>
              );
            }}
          </Show>
        )}
      </Show>
    );
  }

  return { EventCard, eventCard, setEventCard, toggleEventCard, chartEvents: events };
}

function EventRow(props: { row: Row }) {
  return (
    <div class="ot-event-card-row">
      <div class="ot-event-card-cell">{props.row.name}</div>
      <Show when={props.row.value}>
        <div class="ot-event-card-cell">
          {props.row.value}
          <Show when={props.row.icon}>
            {(k) => (
              <span class={`ot-event-card-session is-${k()}`} title={SESSION_ICONS[k()].title} innerHTML={iconMarkup(SESSION_ICONS[k()].icon)} />
            )}
          </Show>
        </div>
      </Show>
    </div>
  );
}
