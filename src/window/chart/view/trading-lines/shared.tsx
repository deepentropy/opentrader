/*
 * What the parts of a chart's trading lines share (the layer, trading-lines.tsx, and its rows): the layer's place on
 * the chart, the colours and the icon common to the rows, and the members of the layer a row is created with.
 */
import type { Accessor, JSX, Setter } from "solid-js";
import type { TradingAppearance } from "../../../header/chart-settings";
import type { broker } from "../../../../data/trading/broker";
import type { TradingOrder, TradingPosition } from "../../../../data/trading/types";
import { iconNode } from "../../inline-icon";
import type { plTone, withNewLevel } from "../../trading-lines-model";

export const TP_COLOR = "#089981";
export const SL_COLOR = "#ff9800";

/** A P&L text's colour, over the line's: green in profit, red in loss. */
export const toneClass = (tone: ReturnType<typeof plTone> | undefined) => ({ "is-profit": tone === "profit", "is-loss": tone === "loss" });

export type Geom = {
  plotLeft: number;
  plotRight: number;
  hostW: number;
  top: number;
  height: number;
  axisLeft: boolean;
  axisW: number;
};

export const CloseIcon = () => iconNode("glyph-x-sm-12", { "aria-hidden": "true" });
export const stop = (e: Event) => e.stopPropagation();

/** A line's exits: its levels, or its one take profit and stop loss. */
type Exits = { exitLevels?: unknown[]; takeProfit: number | null; stopLoss: number | null };

/** The members of the layer its rows are created with (each row takes the ones it reads). */
export interface LineParts {
  paneId: number;
  /** This chart's Trading settings. */
  ta: () => TradingAppearance;
  tick: () => number;
  ccy: () => string;
  /** What this chart's broker supports. */
  caps: () => ReturnType<typeof broker.capabilities>;
  positions: () => TradingPosition[];
  byId: Accessor<Map<string, TradingOrder>>;
  posById: Accessor<Map<string, TradingPosition>>;
  /** Cancel / close: asked first, unless one-click trading is on. */
  askCancel: (o: TradingOrder, run: () => void) => void;
  askClose: (p: TradingPosition, run: () => void) => void;
  /** A line being dragged: its key and price. */
  drag: Accessor<{ id: string; price: number } | null>;
  setDrag: Setter<{ id: string; price: number } | null>;
  geom: Accessor<Geom | null>;
  /** y of a price in the layer, null outside the price pane. */
  yOf: (price: number | null, g: Geom) => number | null;
  linePrice: (o: TradingOrder, limit?: boolean) => number | null;
  /** Follow a press: the price under the pointer once it moved, then its release. */
  track: (e: PointerEvent, g: Geom, onMove: (price: number) => void, onUp: (moved: boolean) => void) => void;
  onChipDown: (e: PointerEvent, o: TradingOrder, limit: boolean) => void;
  openMenu: (e: MouseEvent, order: TradingOrder | null, position?: string) => void;
  rowBox: (g: Geom) => { left: string; right: string };
  sideColor: (side: "buy" | "sell") => string;
  colorOf: (o: TradingOrder) => string;
  hasExits: (x: Exits) => boolean;
  levelRoom: (x: Exits) => boolean;
  addLevel: (qty: number, x: TradingOrder | TradingPosition, kind: "tp" | "sl", at: number, other: number | null) => ReturnType<typeof withNewLevel>;
  /** The line of a row before and after its chips. */
  Lead: () => JSX.Element;
  Tail: () => JSX.Element;
  /** The dotted TP / SL chips of a line without them. */
  BracketChips: (p: { tp: boolean; sl: boolean; set: (kind: "tp" | "sl", price: number | null) => void }) => JSX.Element;
}
