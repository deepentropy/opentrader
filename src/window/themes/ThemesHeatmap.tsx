/*
 * The Themes screen's heatmap: the group picked one level down (themes-heatmap.ts), each tile as large as the market
 * value it holds and coloured by the day's change. A block's title or a group's tile goes down into that group, the
 * path above goes back up; a company's tile shows its detail, a double click opens its chart.
 */
import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { Icon } from "../../components/Icon";
import { bucketOf, colorScale, LIGHT_CLASSIC, legendLabel, SCHEME_COLORS, squarify, type Placed, type Rect } from "../../data/screener-heatmap";
import type { StockFilter, ThemeGroup, Themes } from "../../data/themes";
import { numberText, signedPercentText } from "../../i18n/format";
import { translatePlural } from "../../i18n/translator";
import type { ThemeQuote } from "./theme-quotes";
import { amountText } from "./themes-format";
import { heatLevel, heatPath, type HeatBlock, type HeatTile } from "./themes-heatmap";

type Props = {
  themes: Themes;
  view: "tags" | "price";
  group: ThemeGroup | undefined;
  filter: StockFilter;
  quoteOf: (ticker: string) => ThemeQuote | undefined;
  /** Ticker of the company whose detail is shown. */
  selected: string | undefined;
  onPickGroup: (id: string | undefined) => void;
  onPickTicker: (ticker: string) => void;
  onOpenChart: (ticker: string) => void;
};

type Placed2 = { block: HeatBlock; rect: Rect; header: Rect | null; tiles: Placed<HeatTile>[] };

const FONT = '-apple-system, BlinkMacSystemFont, "Trebuchet MS", Roboto, Ubuntu, sans-serif';
const HEADER = 20;
const PAD = 3;

function ellipsize(ctx: CanvasRenderingContext2D, text: string, max: number): string {
  if (ctx.measureText(text).width <= max) return text;
  let s = text;
  while (s.length > 1 && ctx.measureText(`${s}…`).width > max) s = s.slice(0, -1);
  return `${s}…`;
}

export function ThemesHeatmap(props: Props) {
  let box!: HTMLDivElement;
  let canvas!: HTMLCanvasElement;
  const [size, setSize] = createSignal({ w: 0, h: 0 });
  const [hover, setHover] = createSignal<{ block: HeatBlock; tile: HeatTile | null } | null>(null);

  const blocks = createMemo(() => heatLevel(props.themes, props.view, props.group, props.filter, props.quoteOf));
  // The automatic scale, but never finer than ±1.5 %: a few quiet companies would look like a crash or a rally.
  const scale = createMemo(() => {
    const auto = colorScale("signed", blocks().flatMap((b) => b.tiles.map((t) => t.change ?? 0)), null);
    return auto.centres.length && auto.centres[auto.centres.length - 1] < 1.5 ? colorScale("signed", [], 0.5) : auto;
  });
  const palette = () => (document.documentElement.classList.contains("theme-light") ? LIGHT_CLASSIC : SCHEME_COLORS.classic);
  const path = createMemo(() => heatPath(props.themes, props.group));

  const layout = createMemo((): Placed2[] => {
    const { w, h } = size();
    if (!w || !h) return [];
    const list = blocks();
    const titled = list.some((b) => b.group);
    const outer: Rect = { x: 2, y: 2, w: w - 4, h: h - 4 };
    const placed = list.length === 1 && !list[0].group ? [{ ...outer, item: list[0] }] : squarify(list.map((b) => ({ weight: b.weight, item: b })), outer);
    return placed.map((p) => {
      const header = titled && p.item.group && p.h > HEADER + 2 * PAD ? { x: p.x, y: p.y, w: p.w, h: HEADER } : null;
      const pad = titled ? PAD : 0;
      const inner: Rect = { x: p.x + pad, y: p.y + (header ? HEADER : pad), w: p.w - 2 * pad, h: p.h - (header ? HEADER : pad) - pad };
      return { block: p.item, rect: { x: p.x, y: p.y, w: p.w, h: p.h }, header, tiles: squarify(p.item.tiles.map((t) => ({ weight: t.weight, item: t })), inner) };
    });
  });

  const draw = () => {
    const ctx = canvas?.getContext("2d");
    if (!ctx) return;
    const { w, h } = size();
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const sc = scale();
    const colors = palette();
    const text = getComputedStyle(box).color;
    const inset = Math.max(Math.round(0.5 * dpr), 1) / dpr;
    const on = hover();
    for (const b of layout()) {
      for (const p of b.tiles) {
        const t = p.item;
        const x = p.x + inset;
        const y = p.y + inset;
        const tw = p.w - 2 * inset;
        const th = p.h - 2 * inset;
        if (tw <= 0 || th <= 0) continue;
        ctx.fillStyle = colors[bucketOf(sc, t.change)] ?? colors[3];
        ctx.fillRect(x, y, tw, th);
        if (t.kind === "stock" && t.id === props.selected) {
          ctx.strokeStyle = "#ffffff";
          ctx.lineWidth = 2;
          ctx.strokeRect(x + 1, y + 1, tw - 2, th - 2);
        } else if (on?.tile === t) {
          ctx.strokeStyle = "rgba(255,255,255,0.7)";
          ctx.lineWidth = 1;
          ctx.strokeRect(x + 0.5, y + 0.5, tw - 1, th - 1);
        }
        const m = Math.min(tw, th);
        const px = m >= 120 && tw >= 160 ? 16 : m >= 60 ? 13 : 11;
        if (tw < 36 || th < px + 6) continue;
        const showChange = th >= 2 * px + 10;
        const total = showChange ? 2 * px + 4 : px;
        let cy = y + (th - total) / 2;
        ctx.fillStyle = "#ffffff";
        ctx.textAlign = "center";
        ctx.textBaseline = "top";
        ctx.font = `${t.kind === "stock" ? "600 " : ""}${px}px ${FONT}`;
        ctx.fillText(ellipsize(ctx, t.kind === "stock" ? t.id : t.name, tw - 8), x + tw / 2, cy);
        if (showChange) {
          cy += px + 4;
          ctx.font = `${px - 1}px ${FONT}`;
          ctx.fillText(signedPercentText(t.change), x + tw / 2, cy);
        }
      }
      if (b.header && b.block.group) {
        const lit = on?.block === b.block && !on.tile;
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.font = `600 12px ${FONT}`;
        ctx.fillStyle = text;
        const label = `${b.block.group.name}  ${signedPercentText(b.block.tiles.length ? weighted(b.block) : null)}`;
        ctx.fillText(ellipsize(ctx, label, b.rect.w - 10), b.rect.x + 5, b.header.y + b.header.h / 2 + 1);
        if (lit) {
          ctx.strokeStyle = "#3179F5";
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.roundRect(b.rect.x + 1, b.rect.y + 1, b.rect.w - 2, b.rect.h - 2, 4);
          ctx.stroke();
        }
      }
    }
  };
  createEffect(() => {
    layout();
    scale();
    hover();
    void props.selected;
    draw();
  });

  onMount(() => {
    const ro = new ResizeObserver(() => setSize({ w: box.clientWidth, h: box.clientHeight }));
    ro.observe(box);
    onCleanup(() => ro.disconnect());
  });

  const at = (e: MouseEvent) => {
    const r = canvas.getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    for (const b of layout()) {
      if (x < b.rect.x || x > b.rect.x + b.rect.w || y < b.rect.y || y > b.rect.y + b.rect.h) continue;
      const tile = b.tiles.find((p) => x >= p.x && x < p.x + p.w && y >= p.y && y < p.y + p.h)?.item ?? null;
      return { block: b.block, tile };
    }
    return null;
  };
  /** What a pointer over the map tells: the name, the change, the value held and, for a group, its companies. */
  const tip = (hit: { block: HeatBlock; tile: HeatTile | null }): string => {
    const t = hit.tile;
    if (!t) return hit.block.group?.name ?? "";
    const head = t.kind === "stock" ? `${t.id} · ${t.name}` : t.name;
    const count = t.kind === "group" ? `\n${translatePlural(t.count, { one: "{0} company", other: "{0} companies" }, numberText(t.count))}` : "";
    return `${head}\n${signedPercentText(t.change)} · ${amountText(t.weight)}${count}`;
  };

  return (
    <div class="themes-heatmap">
      <div class="themes-heat-path">
        <button type="button" class="themes-heat-step" classList={{ "is-current": !props.group }} onClick={() => props.onPickGroup(undefined)}>
          <Show when={props.view === "price"} fallback={<>All categories</>}>
            All price themes
          </Show>
        </button>
        <For each={path()}>
          {(g, i) => (
            <>
              <Icon name="scr-caret-small" size={16} class="themes-heat-sep" />
              <button type="button" class="themes-heat-step" classList={{ "is-current": i() === path().length - 1 }} data-no-translate onClick={() => props.onPickGroup(g.id)}>
                {g.name}
              </button>
            </>
          )}
        </For>
      </div>
      <div class="themes-heat-box" ref={box}>
        <canvas
          ref={canvas}
          class="themes-heat-canvas"
          data-no-translate
          onMouseMove={(e) => {
            const hit = at(e);
            const prev = hover();
            if (prev?.block !== hit?.block || prev?.tile !== hit?.tile) setHover(hit);
            canvas.title = hit ? tip(hit) : "";
            canvas.style.cursor = hit && (hit.tile || hit.block.group) ? "pointer" : "default";
          }}
          onMouseLeave={() => setHover(null)}
          onClick={(e) => {
            const hit = at(e);
            if (!hit) return;
            if (hit.tile?.kind === "stock") props.onPickTicker(hit.tile.id);
            else if (hit.tile) props.onPickGroup(hit.tile.id);
            else if (hit.block.group) props.onPickGroup(hit.block.group.id);
          }}
          onDblClick={(e) => {
            const tile = at(e)?.tile;
            if (tile?.kind === "stock") props.onOpenChart(tile.id);
          }}
        />
        <Show when={blocks().length === 0}>
          <div class="themes-hint themes-heat-empty">No company of this group has a market value.</div>
        </Show>
      </div>
      <div class="themes-heat-legend">
        <span class="themes-heat-legend-title">Change of the day, weighted by market value</span>
        <For each={scale().centres}>
          {(c, i) => (
            <span class="themes-heat-legend-item">
              <span class="themes-heat-legend-swatch" style={{ background: palette()[i()] }} />
              <span class="ot-value">{legendLabel(c, true)}</span>
            </span>
          )}
        </For>
      </div>
    </div>
  );
}

/** A block's change: its tiles' changes weighted by their values. */
function weighted(b: HeatBlock): number | null {
  let moved = 0;
  let w = 0;
  for (const t of b.tiles) {
    if (t.change == null) continue;
    moved += t.change * t.weight;
    w += t.weight;
  }
  return w > 0 ? moved / w : null;
}
