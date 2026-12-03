/*
 * Script Lab's Order log tab (#444): every order of the strategy's run, when it was placed, changed, filled,
 * cancelled or refused, and why. A row goes to its bar on the chart. Filters by event and by order id.
 */
import { For, Show, createMemo, createSignal } from "solid-js";
import type { BacktestReport } from "../../backtester/types";
import { dateText } from "../../i18n/format";
import { translate, translatePlural, translateWith } from "../../i18n/translator";
import { inspectorValue } from "./LabPanel";
import { KIND_TEXT, REASON_TEXT, orderLogRows, type OrderLogKind, type OrderLogRow } from "./order-log";

type Props = {
  report: BacktestReport | null;
  intraday: boolean;
  timeZone: string;
  onShowOnChart: (timeSec: number) => void;
};

const ROW = 28;
const KINDS: OrderLogKind[] = ["placed", "changed", "filled", "cancelled", "refused"];

export function OrderLogView(props: Props) {
  const [shownKinds, setShownKinds] = createSignal<Set<OrderLogKind>>(new Set(KINDS));
  const [query, setQuery] = createSignal("");
  const [scrollTop, setScrollTop] = createSignal(0);
  const [height, setHeight] = createSignal(400);
  let scroller!: HTMLDivElement;

  const rows = createMemo(() => (props.report ? orderLogRows(props.report) : []));
  const shown = createMemo(() => {
    const kinds = shownKinds();
    const q = query().trim().toLowerCase();
    return rows().filter((r) => kinds.has(r.kind) && (!q || r.id.toLowerCase().includes(q) || (r.comment ?? "").toLowerCase().includes(q)));
  });
  const counts = createMemo(() => {
    const c: Record<string, number> = {};
    for (const r of rows()) c[r.kind] = (c[r.kind] ?? 0) + 1;
    return c;
  });
  const windowRows = createMemo(() => {
    const first = Math.max(0, Math.floor(scrollTop() / ROW) - 10);
    const last = Math.min(shown().length, Math.ceil((scrollTop() + height()) / ROW) + 10);
    return shown()
      .slice(first, last)
      .map((r, k) => ({ r, top: (first + k) * ROW }));
  });

  const toggle = (k: OrderLogKind) => {
    const next = new Set(shownKinds());
    if (next.has(k)) next.delete(k);
    else next.add(k);
    setShownKinds(next);
  };
  const time = (ms: number) =>
    dateText(
      ms,
      props.intraday
        ? { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }
        : { year: "numeric", month: "2-digit", day: "2-digit" },
      props.timeZone,
    );
  const side = (r: OrderLogRow) => (r.buy === undefined ? "" : r.buy ? translate("Buy") : translate("Sell"));
  const price = (r: OrderLogRow) => {
    if (r.order === "exit" && r.kind !== "filled") {
      const parts = [
        r.limit != null ? translateWith("Limit {0}", inspectorValue(r.limit)) : "",
        r.stop != null ? translateWith("Stop {0}", inspectorValue(r.stop)) : "",
        r.profit != null ? translatePlural(r.profit, { one: "Profit {0} tick", other: "Profit {0} ticks" }, inspectorValue(r.profit)) : "",
        r.loss != null ? translatePlural(r.loss, { one: "Loss {0} tick", other: "Loss {0} ticks" }, inspectorValue(r.loss)) : "",
      ];
      return parts.filter(Boolean).join(", ");
    }
    if (r.price === null) return r.kind === "filled" ? "" : translate("Market");
    return r.price === undefined ? "" : inspectorValue(r.price);
  };
  const reason = (r: OrderLogRow) => {
    if (!r.reason) return r.comment ?? "";
    const t = REASON_TEXT[r.reason];
    return t.code ? translateWith(t.text, t.code) : translate(t.text);
  };

  return (
    <div class="lab-table" data-name="lab-order-log">
      <div class="lab-table__bar">
        <For each={KINDS}>
          {(k) => (
            <button
              type="button"
              class="lab-chip"
              classList={{ "is-on": shownKinds().has(k), [`is-${k}`]: true }}
              aria-pressed={shownKinds().has(k)}
              onClick={() => toggle(k)}
            >
              {translate(KIND_TEXT[k])}
              <span class="lab-chip__count ot-value">{counts()[k] ?? 0}</span>
            </button>
          )}
        </For>
        <input
          class="lab-table__search"
          type="search"
          placeholder="Order id or comment"
          value={query()}
          onInput={(e) => setQuery(e.currentTarget.value)}
        />
        <Show when={props.report?.orderLogFull}>
          <span class="lab-table__note">The log stopped at its first 20,000 events.</span>
        </Show>
      </div>
      <Show
        when={props.report}
        fallback={<div class="lab-panel__empty">Add a strategy to the chart: its orders show here.</div>}
      >
        <div class="lab-table__head lab-orders__grid" role="row">
          <span>Date</span>
          <span>Event</span>
          <span>Order</span>
          <span>Side</span>
          <span>Price</span>
          <span>Quantity</span>
          <span>Reason or comment</span>
        </div>
        <div
          class="lab-table__scroll"
          ref={(el) => {
            scroller = el;
            new ResizeObserver(() => setHeight(scroller.clientHeight)).observe(el);
          }}
          onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
        >
          <div class="lab-table__body" style={{ height: `${shown().length * ROW}px` }}>
            <For each={windowRows()}>
              {(w) => (
                <div
                  class={`lab-table__row lab-orders__grid is-${w.r.kind}`}
                  style={{ top: `${w.top}px` }}
                  role="row"
                  title="Show on chart"
                  onClick={() => props.onShowOnChart(w.r.time / 1000)}
                >
                  <span class="ot-value">{time(w.r.time)}</span>
                  <span class="lab-orders__kind">{translate(KIND_TEXT[w.r.kind])}</span>
                  <span data-no-translate>{w.r.id}</span>
                  <span>{side(w.r)}</span>
                  <span data-no-translate title={price(w.r)}>
                    {price(w.r)}
                  </span>
                  <span class="ot-value">{w.r.qty != null ? inspectorValue(w.r.qty) : ""}</span>
                  <span data-no-translate title={reason(w.r)}>
                    {reason(w.r)}
                  </span>
                </div>
              )}
            </For>
          </div>
        </div>
      </Show>
    </div>
  );
}
