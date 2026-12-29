/*
 * What the Community panel shows, as plain values: its source (the chart's ticker, my tickers, all posts, my private
 * ideas, or one community), the view open over the list, and the names shown for them.
 */
import { GENERAL, type Post, type Sort } from "../../../community-shared/contract";

/** "chart" (follows the chart), "following" (my tickers), "all", "private" (my private ideas), or a community id. */
export type Source = string;
export type View =
  | { kind: "list" }
  | { kind: "post"; id: string; openChart?: boolean }
  /** `body`: the text to start from (the editor's script code put in); `script`: the script tied to the post then. */
  | { kind: "edit"; post: Post; body?: string; script?: string }
  | { kind: "private"; id: string }
  | { kind: "compose" }
  | { kind: "signin" }
  | { kind: "queue" }
  | { kind: "account" }
  | { kind: "notifications" }
  | { kind: "about" };

export const WEBSITE = "https://community.opentrader.markets";

export const disclaimerText = "Posts are members' opinions, not financial advice.";

/** The source kept from the last time, when it is still one. */
export const savedSource = (saved: string | null): Source =>
  saved && (saved === "chart" || saved === "following" || saved === "all" || saved === "private" || saved === GENERAL || saved.startsWith("t:")) ? saved : "chart";

export const savedSort = (saved: string | null): Sort => (saved === "useful" ? "useful" : "new");

/** The single community a source shows, or null for a feed. `chartCommunity`: the chart symbol's, if it has one. */
export function communityOf(s: Source, chartCommunity: string | null): string | null {
  if (s === "chart") return chartCommunity;
  if (s === "following" || s === "all" || s === "private") return null;
  return s;
}

export const label = (id: string) => (id === GENERAL ? "General" : id.slice(2));

export function sourceLabel(s: Source, chartCommunity: string | null): string {
  if (s === "chart") return chartCommunity ? label(chartCommunity) : "This chart";
  if (s === "following") return "My tickers";
  if (s === "all") return "All posts";
  if (s === "private") return "My private ideas";
  return label(s);
}

export const sameSymbol = (a: string, b: string | undefined) => !!b && a.toUpperCase() === b.toUpperCase();

/** The stock tickers among `tickers`, each once (the server keeps the US stocks and ETFs). */
export const stockTickers = (tickers: string[]): string[] => [...new Set(tickers.filter((t) => /^[A-Z][A-Z0-9.\-]{0,9}$/.test(t)))];
