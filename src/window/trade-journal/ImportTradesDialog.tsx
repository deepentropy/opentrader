import { translate, translatePlural, translateWith } from "../../i18n/translator";
/*
 * Import trades: a CSV file read into the trade journal. The columns are
 * guessed from the header and can be changed; the preview shows the first
 * trades as they will be read, and the rows that cannot be.
 *
 * pickTradeFile opens the file picker (the panel's Import button, the tab
 * menu); ImportTradesHost, mounted with the footer panel, shows the dialog.
 */
import { For, Show, createMemo, createSignal } from "solid-js";
import { Dialog } from "../../components/Dialog";
import { SelectControl } from "../../components/form";
import {
  FIELDS,
  buildStrategyTesterTrades,
  buildTrades,
  detectDelimiter,
  effectiveOrder,
  guessMapping,
  isStrategyTesterExport,
  parseCsv,
  type DateOrder,
  type Field,
  type Mapping,
  type Stamp,
} from "../../data/trade-journal-csv";
import { tradeJournal } from "../../data/trade-journal";
import { showNotice } from "../../components/Dialogs";

type Props = {
  fileName: string;
  text: string;
  /** Symbol of every trade when the file has no symbol column (the active chart's). */
  defaultSymbol: string;
  chartTimeZone: { label: string; iana: string };
  onClose: () => void;
};

/** The file picked, waiting for the dialog. */
const [picked, setPicked] = createSignal<{ fileName: string; text: string } | null>(null);

/** Open the file picker; the file chosen opens the Import trades dialog. */
export function pickTradeFile(): void {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = ".csv,.tsv,.txt,text/csv";
  input.onchange = async () => {
    const file = input.files?.[0];
    if (file) setPicked({ fileName: file.name, text: await file.text() });
  };
  input.click();
}

/** The Import trades dialog of the picked file. */
export function ImportTradesHost(props: { defaultSymbol: string; chartTimeZone: { label: string; iana: string } }) {
  return (
    <Show when={picked()}>
      {(f) => (
        <ImportTradesDialog
          fileName={f().fileName}
          text={f().text}
          defaultSymbol={props.defaultSymbol}
          chartTimeZone={props.chartTimeZone}
          onClose={() => setPicked(null)}
        />
      )}
    </Show>
  );
}

const ORDER_LABELS: Record<DateOrder, string> = { ymd: "Year-month-day", mdy: "Month/day/year", dmy: "Day/month/year" };
const PREVIEW_ROWS = 5;

const pad2 = (n: number) => String(n).padStart(2, "0");
function stampText(s: Stamp): string {
  if (s.kind === "utc") {
    const d = new Date(s.sec * 1000);
    return `${pad2(d.getUTCDate())}/${pad2(d.getUTCMonth() + 1)}/${d.getUTCFullYear()} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())} UTC`;
  }
  const date = `${pad2(s.d)}/${pad2(s.m + 1)}/${s.y}`;
  return s.dateOnly ? date : `${date} ${pad2(s.h)}:${pad2(s.mi)}`;
}

export function ImportTradesDialog(props: Props) {
  const delimiter = detectDelimiter(props.text);
  const rows = parseCsv(props.text, delimiter);
  const headers = rows[0] ?? [];
  const body = rows.slice(1);
  const stExport = isStrategyTesterExport(headers);

  const [mapping, setMapping] = createSignal<Mapping>(guessMapping(headers));
  const [name, setName] = createSignal(props.fileName.replace(/\.[^.]+$/, "") || "Trades");
  const [dest, setDest] = createSignal<string>("new");
  const [symbol, setSymbol] = createSignal(props.defaultSymbol.split(":").pop() ?? "");
  const [order, setOrder] = createSignal<DateOrder | "auto">("auto");
  const [zone, setZone] = createSignal<string>("exchange");
  const [decimalComma, setDecimalComma] = createSignal(delimiter === ";");
  const [busy, setBusy] = createSignal(false);

  const detected = createMemo(() => effectiveOrder(body, mapping(), null));
  const result = createMemo(() =>
    stExport
      ? buildStrategyTesterTrades(headers, body, symbol())
      : buildTrades(body, mapping(), { order: order() === "auto" ? null : (order() as DateOrder), symbol: symbol(), decimalComma: decimalComma() }),
  );
  const needsSymbol = () => stExport || mapping().symbol === undefined;
  const missing = createMemo(() => {
    if (headers.length === 0) return "The file is empty.";
    if (stExport) return symbol().trim() ? null : "Enter the symbol of these trades.";
    const m = mapping();
    if (m.entry === undefined) return "Choose the entry date column.";
    if (m.exit === undefined) return "Choose the exit date column.";
    if (m.symbol === undefined && !symbol().trim()) return "Choose the symbol column or enter a symbol.";
    return null;
  });
  const canImport = () => !busy() && !missing() && result().trades.length > 0;

  const setField = (f: Field, v: string) => {
    const next = { ...mapping() };
    if (v === "") delete next[f];
    else next[f] = Number(v);
    setMapping(next);
  };

  async function submit() {
    if (!canImport()) return;
    setBusy(true);
    try {
      const into = dest() === "new" ? undefined : dest();
      const r = await tradeJournal.importTrades(result().trades, { name: name().trim() || "Trades", zone: zone(), into });
      props.onClose();
      const notes: string[] = [];
      if (r.unknown.length) notes.push(translateWith("Unknown symbols, kept without values: {0}.", r.unknown.join(", ")));
      if (r.dropped) notes.push(translatePlural(r.dropped, { one: "{0} trade left out: exit before entry.", other: "{0} trades left out: exit before entry." }));
      if (result().errors.length) notes.push(translatePlural(result().errors.length, { one: "{0} row could not be read.", other: "{0} rows could not be read." }));
      if (notes.length) showNotice({ title: translatePlural(r.added, { one: "{0} trade imported", other: "{0} trades imported" }), text: notes.join(" ") });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog look="prompt" layerClass="ot-dlg-layer" backdrop="block" class="ot-dlg tj-import" title="Import trades" onClose={props.onClose}>
      <div class="ot-dlg-content tj-import-body">
        <div class="tj-form">
          <label class="tj-form-label">Add to</label>
          <SelectControl
            value={dest()}
            options={["new", ...tradeJournal.journals().map((j) => j.id)]}
            class="tj-select-ctl is-fill"
            data
            labelOf={(v) => (v === "new" ? translate("New journal") : (tradeJournal.journals().find((j) => j.id === v)?.name ?? v))}
            onPick={setDest}
          />
          <Show when={dest() === "new"}>
            <label class="tj-form-label">Name</label>
            <input class="tj-input" type="text" value={name()} maxLength={64} onInput={(e) => setName(e.currentTarget.value)} />
          </Show>
          <Show when={needsSymbol()}>
            <label class="tj-form-label">{stExport ? "Symbol" : "Symbol of every trade"}</label>
            <input class="tj-input" type="text" value={symbol()} onInput={(e) => setSymbol(e.currentTarget.value.toUpperCase())} />
          </Show>
          <label class="tj-form-label">Times are in</label>
          <SelectControl
            value={zone()}
            options={["exchange", "UTC", ...(props.chartTimeZone.iana !== "UTC" ? [props.chartTimeZone.iana] : [])]}
            class="tj-select-ctl is-fill"
            data
            labelOf={(v) =>
              v === "exchange" ? translate("Exchange time zone") : v === "UTC" ? "UTC" : translateWith("Chart time zone ({0})", props.chartTimeZone.label)
            }
            onPick={setZone}
          />
          <Show when={!stExport}>
            <label class="tj-form-label">Dates</label>
            <SelectControl
              value={order()}
              options={["auto", ...Object.keys(ORDER_LABELS)]}
              class="tj-select-ctl is-fill"
              data
              labelOf={(v) => (v === "auto" ? translateWith("Detect ({0})", translate(ORDER_LABELS[detected()])) : translate(ORDER_LABELS[v as DateOrder]))}
              onPick={(v) => setOrder(v as DateOrder | "auto")}
            />
            <label class="tj-form-label">Decimal separator</label>
            <SelectControl
              value={decimalComma() ? "," : "."}
              options={[".", ","]}
              class="tj-select-ctl is-fill"
              data
              labelOf={(v) => translate(v === "," ? "Comma (1234,50)" : "Point (1234.50)")}
              onPick={(v) => setDecimalComma(v === ",")}
            />
          </Show>
        </div>

        <Show
          when={!stExport}
          fallback={<div class="tj-import-note">Strategy Tester list of trades: entries and exits are paired by trade number.</div>}
        >
          <div class="tj-section-title" data-i18n-sense="table">Columns</div>
          <div class="tj-mapping">
            <For each={FIELDS}>
              {(f) => (
                <>
                  <label class="tj-form-label">
                    {f.label}
                    <Show when={f.required}>
                      <span class="tj-required">*</span>
                    </Show>
                  </label>
                  <SelectControl
                    value={String(mapping()[f.id] ?? "")}
                    options={["", ...headers.map((_, i) => String(i))]}
                    class="tj-select-ctl is-fill"
                    data
                    labelOf={(v) => (v === "" ? "—" : headers[Number(v)] || translateWith("Column {0}", Number(v) + 1))}
                    onPick={(v) => setField(f.id, v)}
                  />
                </>
              )}
            </For>
          </div>
        </Show>

        <div class="tj-section-title">
          Preview <span class="tj-muted">{translatePlural(result().trades.length, { one: "{0} trade", other: "{0} trades" })}</span>
        </div>
        <div class="tj-preview">
          <div class="tj-preview-row tj-preview-head">
            <span>Symbol</span>
            <span>Side</span>
            <span>Entry</span>
            <span>Exit</span>
            <span class="is-end">Qty</span>
            <span class="is-end">Entry price</span>
            <span class="is-end">Exit price</span>
          </div>
          <For each={result().trades.slice(0, PREVIEW_ROWS)}>
            {(t) => (
              <div class="tj-preview-row">
                <span>{t.symbol}</span>
                <span class={t.side === "long" ? "st-side-long" : "st-side-short"}>{t.side === "long" ? "Long" : "Short"}</span>
                <span>{stampText(t.entry)}</span>
                <span>{stampText(t.exit)}</span>
                <span class="is-end">{t.qty ?? "—"}</span>
                <span class="is-end">{t.entryPrice ?? "—"}</span>
                <span class="is-end">{t.exitPrice ?? "—"}</span>
              </div>
            )}
          </For>
        </div>
        <Show when={result().errors.length > 0}>
          <div class="tj-import-errors">
            {translatePlural(result().errors.length, { one: "{0} row will be left out:", other: "{0} rows will be left out:" })}{" "}
            {result()
              .errors.slice(0, 3)
              .map((e) => (e.row ? translateWith("row {0}: {1}", e.row, e.message) : e.message))
              .join("; ")}
            {result().errors.length > 3 ? "…" : ""}
          </div>
        </Show>
        <Show when={missing()}>
          <div class="tj-import-errors">{missing()}</div>
        </Show>
      </div>
      <div class="ot-dlg-footer">
        <button type="button" class="ot-dlg-btn is-secondary" onClick={props.onClose}>
          Cancel
        </button>
        <button
          type="button"
          class="ot-dlg-btn is-main is-neutral"
          data-name="submit-button"
          aria-disabled={!canImport()}
          disabled={!canImport()}
          onClick={() => void submit()}
        >
          {busy() ? "Importing…" : "Import"}
        </button>
      </div>
    </Dialog>
  );
}
