/*
 * Imported series tools of Settings > Coding agents (#266): read bars given as CSV text into a "LOCAL:<NAME>"
 * symbol, list them, remove one (the same store as the symbol search's Local tab, data/local-series).
 */
import { deleteLocalSeries, importLocalSeries, localSeriesList, localSymbol } from "../data/local-series";
import { AgentError, type AgentTool } from "./mcp";

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function createSeriesTools(): AgentTool[] {
  return [
    {
      name: "import_series",
      title: "Import bars (CSV)",
      description:
        "Read bars given as CSV text into the symbol LOCAL:<name>, for charts, studies, scripts, the Strategy Tester and bar " +
        "replay, with no live data. Columns: time, open, high, low, close, volume (or time and one value), a header line " +
        "optional; times are UNIX seconds or ms, dates, \"YYYY-MM-DD HH:MM[:SS]\" or ISO with an offset. The bar size is found " +
        "from the times (seconds, minutes, day, week, month). A series holds one set of bars per bar size: bars of another " +
        "size add to the series (e.g. recent 1-minute bars and years of daily bars), bars of the same size replace those. " +
        "Each interval is built from the bar sizes that can build it, the coarsest first and the finer ones where it has no bars. " +
        "Show it with set_symbol. In scripts, request.seed(source, name, expression) reads it too.",
      inputSchema: {
        type: "object",
        properties: {
          name: { type: "string", description: "Ticker: A-Z, 0-9, '.', '_' or '-', at most 42." },
          csv: { type: "string", description: "The file's text." },
          timeZone: { type: "string", description: 'IANA zone of times written without an offset and of the days (default "UTC").' },
          description: { type: "string" },
        },
        required: ["name", "csv"],
      },
      run: async (args) => {
        if (typeof args.name !== "string" || typeof args.csv !== "string") throw new AgentError("name and csv are required strings.");
        const timeZone = typeof args.timeZone === "string" && args.timeZone.trim() ? args.timeZone.trim() : "UTC";
        try {
          new Intl.DateTimeFormat("en-US", { timeZone });
        } catch {
          throw new AgentError(`timeZone: unknown zone "${timeZone}".`);
        }
        try {
          const { series, skipped } = await importLocalSeries({
            name: args.name,
            csv: args.csv,
            timeZone,
            description: typeof args.description === "string" ? args.description : undefined,
          });
          const sizes = localSeriesList().find((s) => s.name === series.name)?.timeframes.map((f) => f.base) ?? [series.base];
          return { symbol: localSymbol(series.name), barSize: series.base, bars: series.bars, first: series.first, last: series.last, hasVolume: series.hasVolume, skippedLines: skipped, seriesBarSizes: sizes };
        } catch (e) {
          throw new AgentError(message(e));
        }
      },
    },
    {
      name: "list_series",
      title: "List imported series",
      description:
        "The imported series (LOCAL:<name> symbols): time zone and, for each bar size it holds, the bar count and first and last bar time (UNIX seconds).",
      inputSchema: { type: "object", properties: {} },
      annotations: { readOnlyHint: true },
      run: async () => ({
        series: localSeriesList().map((s) => ({
          symbol: localSymbol(s.name),
          description: s.description,
          timeZone: s.timezone,
          hasVolume: s.hasVolume,
          barSizes: s.timeframes.map((f) => ({ barSize: f.base, bars: f.bars, first: f.first, last: f.last })),
        })),
      }),
    },
    {
      name: "delete_series",
      title: "Delete an imported series",
      description: "Remove an imported series and its bars, or only its bars of one bar size (cannot be undone: ask the user first).",
      inputSchema: {
        type: "object",
        properties: {
          name: { type: "string", description: "Its name, with or without LOCAL:." },
          barSize: { type: "string", description: "One bar size of list_series (\"15\", \"1D\"…); none: the whole series." },
        },
        required: ["name"],
      },
      annotations: { destructiveHint: true },
      run: async (args) => {
        const name = typeof args.name === "string" ? args.name.trim().replace(/^LOCAL:/i, "").toUpperCase() : "";
        const series = localSeriesList().find((s) => s.name === name);
        if (!series) throw new AgentError(`No imported series "${name}": see list_series.`);
        const base = typeof args.barSize === "string" && args.barSize.trim() ? args.barSize.trim().toUpperCase() : undefined;
        if (base && !series.timeframes.some((f) => f.base === base)) throw new AgentError(`${localSymbol(name)} has no ${base} bars: see list_series.`);
        try {
          await deleteLocalSeries(name, { base });
        } catch (e) {
          throw new AgentError(message(e));
        }
        return base ? { removed: localSymbol(name), barSize: base } : { removed: localSymbol(name) };
      },
    },
  ];
}
