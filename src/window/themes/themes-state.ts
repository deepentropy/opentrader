/*
 * What a Themes tab keeps: the group shown and the company picked in it, how it is shown and the categories folded,
 * so the tab comes back as it was left.
 */
export type ThemesState = {
  /** The list on the left: the tags by category, or the weekly price themes. */
  view?: "tags" | "price";
  /** Id of the selected group (a tag, a micro-tag or a price theme). */
  group?: string;
  /** Ticker of the company whose detail is shown. */
  ticker?: string;
  /** The groups shown as a table of companies, or as a heatmap. */
  display?: "list" | "heatmap";
  /** Ids of the categories folded in the list of tags. */
  collapsed?: string[];
};

export function reviveThemes(raw: unknown): ThemesState {
  const r = raw as ThemesState | null | undefined;
  if (!r || typeof r !== "object") return {};
  return {
    view: r.view === "price" || r.view === "tags" ? r.view : undefined,
    group: typeof r.group === "string" ? r.group : undefined,
    ticker: typeof r.ticker === "string" ? r.ticker : undefined,
    display: r.display === "heatmap" ? "heatmap" : undefined,
    collapsed: Array.isArray(r.collapsed) && r.collapsed.length ? r.collapsed.filter((id): id is string => typeof id === "string") : undefined,
  };
}
