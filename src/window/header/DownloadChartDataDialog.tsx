/*
 * "Download chart data" dialog (Manage layouts menu), as the reference app's
 * export dialog: a description, the Chart select (the charts of the layout,
 * the active one first selected; disabled with one chart) and the
 * "Time format (<zone>)" select (ISO time / UNIX timestamp, remembered,
 * UNIX by default). Download saves the chart's CSV (chart-export.ts).
 */
import { createSignal } from "solid-js";
import { SelectControl } from "../../components/form";
import {
  buildChartCsv,
  exportableCharts,
  exportFileName,
  exportZoneLabel,
  type ExportTimeFormat,
} from "../chart/chart-export";
import { persisted } from "../../data/persisted";
import { Button } from "../../components/Button";
import { Dialog } from "../../components/Dialog";
import { translate, translateWith } from "../../i18n/translator";
import { saveFile } from "../../data/save-file";

const FORMAT_KEY = "ot:export-time-format";
const FORMAT_LABEL: Record<ExportTimeFormat, string> = { iso: "ISO time", unix: "UNIX timestamp" };

export function DownloadChartDataDialog(props: { onClose: () => void }) {
  const charts = exportableCharts();
  const [chartId, setChartId] = createSignal(
    String((charts.find((c) => c.source.active()) ?? charts[0])?.id ?? ""),
  );
  const [format, setFormat] = persisted<ExportTimeFormat>(FORMAT_KEY, { parse: (raw) => (raw === "iso" ? "iso" : "unix"), format: String, default: "unix" });
  const chart = () => charts.find((c) => String(c.id) === chartId()) ?? null;

  const submit = () => {
    const c = chart();
    if (!c) return;
    void saveFile(exportFileName(c.source), buildChartCsv(c.source, format()));
    props.onClose();
  };


  return (
    <Dialog
      look="form"
      layerClass="layout-name-backdrop"
      backdrop="close-self"
      class="ot-popover layout-name-dialog chart-export-dialog"
      data-name="chart-export-dialog"
      title="Download chart data"
      onClose={props.onClose}
      onEnter={(e) => { e.preventDefault(); submit(); }}
    >
      <div class="chart-export-content">
        <div class="chart-export-description">
          All information from the selected chart, including the symbol &amp; indicators will be saved to a CSV file.
        </div>
        <div class="chart-export-row">
          <div class="chart-export-title">Chart</div>
          <SelectControl
            value={chartId()}
            options={charts.map((c) => String(c.id))}
            labelOf={(id) => charts.find((c) => String(c.id) === id)?.source.title() ?? id}
            width={360}
            disabled={charts.length < 2}
            onPick={setChartId}
          />
        </div>
        <div class="chart-export-row">
          <div class="chart-export-title">
            {translateWith("Time format ({0})", translate(exportZoneLabel(format(), chart()?.source.timeZone() ?? "UTC")))}
          </div>
          <SelectControl
            value={format()}
            options={["iso", "unix"]}
            labelOf={(f) => FORMAT_LABEL[f as ExportTimeFormat]}
            width={360}
            onPick={(f) => setFormat(f as ExportTimeFormat)}
          />
        </div>
      </div>
      <div class="layout-name-footer">
        <Button size={28} textSize={14} onClick={() => props.onClose()}>Cancel</Button>
        <Button
          size={28}
          textSize={14}
          tone="primary"
          data-name="download"
          disabled={!chart()}
          onClick={submit}
        >
          Download
        </Button>
      </div>
    </Dialog>
  );
}
