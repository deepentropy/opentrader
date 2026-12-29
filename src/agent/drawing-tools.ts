/*
 * The drawing tools: the drawings of the focused chart, listed, added, changed and removed through the drawing store
 * (each change is an undo step).
 */
import { emitAppEvent, type AppEvents } from "../data/app-events";
import { chartBars } from "../data/chart-state-registry";
import { OVERLAY_SPECS, defaultStyleFor } from "lightweight-charts-drawing/core/specs";
import type { Drawing, DrawingKind, NewDrawing } from "lightweight-charts-drawing/core/types";
import { obj, str } from "./args";
import { focusedChart, num, type AgentHost } from "./focused-chart";
import { AgentError, type AgentTool } from "./mcp";

export function createDrawingTools(host: AgentHost): AgentTool[] {
  const { pane, tab, drawingKey } = focusedChart(host);
  /** Throws when a drawing's prices are far from every price of the chart (a guess, not read from get_bars: the
   *  drawing would be off screen); a vertical line has no price. Gives a note when no point is in view. */
  function checkPlacement(kind: string, points: { time: number; price: number }[]): { note?: string } {
    const p = pane();
    const bars = chartBars(p.symbol, p.interval, p.session);
    if (!bars?.length) return {};
    if (kind !== "vertical-line") {
      let lo = Infinity;
      let hi = -Infinity;
      for (const b of bars) {
        lo = Math.min(lo, b.low);
        hi = Math.max(hi, b.high);
      }
      const margin = Math.max(hi - lo, hi * 0.05);
      const off = points.find((q) => q.price < lo - margin || q.price > hi + margin);
      if (off) {
        throw new AgentError(
          `Price ${off.price} is far from ${p.symbol}'s prices on this chart (${num(lo)} to ${num(hi)}): the drawing would be off screen. Read the prices with get_bars.`,
        );
      }
    }
    const q: AppEvents["chart-view-query"] = { ranges: {} };
    emitAppEvent("chart-view-query", q);
    const view = q.ranges[tab().activePane];
    // A horizontal line spans every date.
    if (view && kind !== "horizontal-line" && points.every((x) => x.time < view.from || x.time > view.to + (view.to - view.from))) {
      return { note: `Not in view: the chart shows ${view.from} to ${view.to} (UNIX seconds); set_visible_range shows the drawing's dates.` };
    }
    return {};
  }

  return [
    {
      name: "list_drawings",
      title: "List drawings",
      description: "The drawings on the focused chart: id, kind, points (time in UNIX seconds, price), text, style.",
      inputSchema: { type: "object", properties: {} },
      annotations: { readOnlyHint: true },
      run: async () => host.drawings.drawingsFor(drawingKey()),
    },
    {
      name: "add_drawing",
      title: "Add drawing",
      description:
        'Draw on the focused chart. kind: a drawing tool ("trend-line", "horizontal-line", "rectangle", "fib-retracement", "text", "long-position"… see the opentrader://drawings/tools resource for each kind and its point count). points: [{time (UNIX seconds of a bar), price}]. style: overrides of the default style (color, width, lineStyle…).',
      inputSchema: {
        type: "object",
        properties: {
          kind: { type: "string" },
          points: {
            type: "array",
            items: { type: "object", properties: { time: { type: "number" }, price: { type: "number" } }, required: ["time", "price"] },
          },
          text: { type: "string" },
          style: { type: "object" },
        },
        required: ["kind", "points"],
      },
      run: async (args) => {
        const kind = str(args, "kind") as DrawingKind;
        const spec = OVERLAY_SPECS[kind];
        if (!spec) throw new AgentError(`Unknown drawing kind "${kind}". See the opentrader://drawings/tools resource.`);
        const points = parsePoints(args.points);
        if (points.length < spec.pointCount) throw new AgentError(`"${kind}" needs ${spec.pointCount} point(s), got ${points.length}.`);
        const placed = checkPlacement(kind, points);
        const style = obj(args, "style");
        const text = str(args, "text", false);
        const d = {
          kind,
          points,
          ...(text ? { text } : {}),
          ...(style ? { style: { ...defaultStyleFor(kind), ...style } } : {}),
        } as unknown as NewDrawing;
        const id = host.drawings.addDrawingToSymbol(drawingKey(), d);
        return { drawingId: id, ...placed };
      },
    },
    {
      name: "update_drawing",
      title: "Update drawing",
      description: "Move a drawing (points), change its text or its style (merged into the current style).",
      inputSchema: {
        type: "object",
        properties: {
          drawingId: { type: "string" },
          points: { type: "array", items: { type: "object", properties: { time: { type: "number" }, price: { type: "number" } } } },
          text: { type: "string" },
          style: { type: "object" },
        },
        required: ["drawingId"],
      },
      run: async (args) => {
        const key = drawingKey();
        const id = str(args, "drawingId");
        const cur = host.drawings.drawingsFor(key).find((d) => d.id === id);
        if (!cur) throw new AgentError(`No drawing "${id}" on the focused chart. Call list_drawings.`);
        const next = { ...cur } as Drawing & { text?: string };
        if (args.points !== undefined) {
          const points = parsePoints(args.points);
          if (points.length !== cur.points.length) throw new AgentError(`"${cur.kind}" has ${cur.points.length} point(s).`);
          checkPlacement(cur.kind, points);
          (next as { points: unknown }).points = points;
        }
        if (typeof args.text === "string") next.text = args.text;
        const style = obj(args, "style");
        if (style) next.style = { ...cur.style, ...style } as Drawing["style"];
        host.drawings.updateDrawingForSymbol(key, next, `change ${cur.kind}`);
        return { drawingId: id };
      },
    },
    {
      name: "remove_drawing",
      title: "Remove drawing",
      description: "Remove a drawing from the focused chart. The user can undo it.",
      inputSchema: { type: "object", properties: { drawingId: { type: "string" } }, required: ["drawingId"] },
      annotations: { destructiveHint: true },
      run: async (args) => {
        const id = str(args, "drawingId");
        if (!host.drawings.drawingsFor(drawingKey()).some((d) => d.id === id)) throw new AgentError(`No drawing "${id}". Call list_drawings.`);
        host.drawings.removeDrawingForSymbol(drawingKey(), id);
        return { removed: id };
      },
    },
  ];
}

function parsePoints(v: unknown): { time: number; price: number }[] {
  if (!Array.isArray(v) || v.length === 0) throw new AgentError('"points" must be a non-empty array of {time, price}.');
  return v.map((p, i) => {
    const time = Number((p as { time?: unknown })?.time);
    const price = Number((p as { price?: unknown })?.price);
    if (!Number.isFinite(time) || !Number.isFinite(price)) throw new AgentError(`Point ${i + 1} needs a numeric time (UNIX seconds) and price.`);
    // Milliseconds given by mistake.
    return { time: time > 1e11 ? Math.floor(time / 1000) : time, price };
  });
}
