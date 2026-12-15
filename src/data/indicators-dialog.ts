/*
 * Indicators, metrics, and strategies dialog — data model.
 *
 * The chrome is static data: sidebar groups, icons, the Fundamentals metric
 * tree.  The indicator lists are NOT fabricated: Built-In → Technicals and
 * Community come from the real indicator library
 *   github.com/deepentropy/lightweight-charts-indicators
 * (via ../window/chart/indicators/registry.ts), so every listed indicator is
 * one the chart can actually compute.  Those rows carry the registry
 * `indicatorId`; clicking one adds the study to the chart.
 *
 * Sidebar uses data-qa-id="indicator-sidebar-item-<id>".  Each tab's
 * content is one of:
 *   rows         — NAME (+ optional indicatorId) · AUTHOR
 *   filtered     — round type tabs (Indicators / Strategies / ...) over rows
 *   empty        — empty-state
 *   placeholder  — empty list note (Invite-only; My scripts until the
 *                  user saves an OakScript script, then its rows)
 *   fundamentals — 4 sub-tabs × hierarchical metric list
 *
 * SIDEBAR_ICONS name each sidebar item's icon.
 */
import { STANDARD_ROWS, COMMUNITY_ROWS, CHART_PATTERN_ROWS, CANDLESTICK_ROWS, PROFILE_ROWS } from '../window/chart/indicators/registry';
import { builtinStrategyRows, strategyRows } from '../window/chart/indicators/strategy-entries';
import { METRICS, type MetricPeriod, type MetricTab } from './fundamental-metrics';

/** Fundamentals sub-tabs, in the reference order. */
const FUNDAMENTAL_TABS: { tab: MetricTab; label: string }[] = [
  { tab: 'income', label: 'Income statement' },
  { tab: 'balance', label: 'Balance sheet' },
  { tab: 'cashflow', label: 'Cash flow' },
  { tab: 'statistics', label: 'Statistics' },
];

/** `disabled`: listed greyed, not selectable (no backing service). */
export type SidebarItem = { id: string; label: string; disabled?: boolean };
export type SidebarGroup = { key: string; title: string; items: SidebarItem[] };

export const SIDEBAR: SidebarGroup[] = [
  {
    key: "personal",
    title: "Personal",
    items: [
      { id: "favorites", label: "Favorites" },
      { id: "my-scripts", label: "My scripts" },
      // Invite-only is not listed: the reference app hides it while it is
      // empty, and this app has no invite-only scripts.
    ],
  },
  {
    key: "builtIn",
    title: "Built-In",
    items: [
      { id: "built-ins", label: "Technicals" },
      { id: "fundamentals", label: "Fundamentals" },
    ],
  },
  {
    key: "community",
    title: "Community",
    items: [
      { id: "community", label: "Community" },
    ],
  },
];

export const DEFAULT_SIDEBAR_ITEM = 'favorites';
/** Opened when Favorites is hidden (no favourites yet). */
export const FALLBACK_SIDEBAR_ITEM = 'built-ins';

/** Sidebar icons, by item id: the name of an icon of src/assets/icons (24 px). */
export const SIDEBAR_ICONS: Record<string, string> = {
  "favorites": "ui-ind-favorites-24",
  "my-scripts": "ui-ind-my-scripts-24",
  "invite-only-scripts": "ui-ind-others-scripts-24",
  "built-ins": "ui-ind-technicals-24",
  "fundamentals": "ui-ind-fundamentals-24",
  "editors-picks": "ui-ind-editors-picks-24",
  "top": "ui-ind-top-24",
  "trending": "ui-ind-trending-24",
  "store": "ui-ind-store-24",
  "community": "ui-ind-community-24",
};

/** A list row.  `indicatorId`, when set, is the library registry id — the row
 *  is a real, plottable indicator and clicking it adds the study. */
export type IndicatorRow = {
  name: string;
  indicatorId?: string;
  badges?: string[];
  author?: string;
  boosts?: string;
  /** Strategy rows show the reference app's strategy marker icon after the name. */
  scriptType?: 'strategy';
  /** A community or user script: its name is its author's, not interface text (not translated). */
  authored?: boolean;
  /** Short title (e.g. "RSI"); the search ranks it before the name. */
  shortName?: string;
  /** Fundamentals metric row (search results): its metric and periods (one button per period on hover). */
  metricKey?: string;
  periods?: MetricPeriod[];
};
/** A section title inside a list (Patterns tab, search results); `verbatim`: a name, not interface text (a plugin's). */
export type SectionTitle = { section: string; verbatim?: boolean };
export type ListItem = IndicatorRow | SectionTitle;
export const isSection = (item: ListItem): item is SectionTitle => 'section' in item;

/** Round type tabs over a list, in the reference app's order per tab. */
export type FilterId = 'all' | 'indicators' | 'strategies' | 'profiles' | 'patterns';
export const FILTER_LABELS: Record<FilterId, string> = {
  all: 'All',
  indicators: 'Indicators',
  strategies: 'Strategies',
  profiles: 'Profiles',
  patterns: 'Patterns',
};
export type RowsFilter = { id: FilterId; items: ListItem[] };

/** Types every tab may filter on; a tab with only these collapses its bar. */
const COMMON_FILTERS = new Set<FilterId>(['all', 'indicators', 'strategies']);

/**
 * Reference rule for the filter bar: a type tab shows only when it has rows;
 * a bar of common types (All / Indicators / Strategies) is dropped when one
 * type is left, or All plus one.  `items` is then the list shown without a bar.
 */
export function visibleFilters(filters: RowsFilter[]): { filters: RowsFilter[]; items: ListItem[] } {
  const kept = filters.filter((f) => f.items.some((i) => !isSection(i)));
  const collapse = kept.every((f) => COMMON_FILTERS.has(f.id))
    && (kept.length <= 1 || (kept.length === 2 && kept.some((f) => f.id === 'all')));
  if (!collapse) return { filters: kept, items: [] };
  const only = kept.find((f) => f.id === 'all') ?? kept[0];
  return { filters: [], items: only?.items ?? [] };
}

/** Filters of a list of rows split by script type, All first. */
export function typeFilters(rows: IndicatorRow[]): RowsFilter[] {
  return [
    { id: 'all', items: rows },
    { id: 'indicators', items: rows.filter((r) => r.scriptType !== 'strategy') },
    { id: 'strategies', items: rows.filter((r) => r.scriptType === 'strategy') },
  ];
}

/**
 * Column header of a tab: the reference names it "Name" on Favorites (with
 * Author when a row has one), "Script name" elsewhere (with Author on the
 * community tab), and the Patterns type has no header row.
 */
export function listHeader(tab: string, filter: FilterId | null, rows: ListItem[]): { title: string; author: boolean } | null {
  if (tab === 'built-ins' && filter === 'patterns') return null;
  if (tab === 'favorites') return { title: 'Name', author: rows.some((r) => !isSection(r) && !!r.author) };
  return { title: 'Script name', author: tab === 'community' };
}
/** A Fundamentals metric; depth 0 = parent, 1 = nested (dotted) child. */
/** A metric row: its key, name, depth (1 = under the row above) and periods (first = the row's click; none = a
 *  price metric). */
export type FundamentalMetric = { key: string; name: string; depth: number; periods: MetricPeriod[] };
export type FundamentalSubtab = { label: string; metrics: FundamentalMetric[] };

export type TabContent =
  | { kind: 'rows'; rows: IndicatorRow[] }
  | { kind: 'filtered'; filters: RowsFilter[] }
  | { kind: 'empty'; title: string; body?: string; action?: string }
  | { kind: 'placeholder'; note: string }
  | { kind: 'fundamentals'; subtabs: FundamentalSubtab[] }
  | { kind: 'gap'; note: string };

export const TAB_CONTENT: Record<string, TabContent> = {
  // Favorites is user-curated and starts empty (no fabricated rows).
  'favorites': { kind: 'rows', rows: [] },
  'my-scripts': { kind: 'placeholder', note: 'No scripts here yet.' },
  'invite-only-scripts': { kind: 'placeholder', note: 'No invite-only scripts here yet.' },
  // No store here: the empty state without its "Go to Store" button.
  // Built-In > Technicals — the library standard indicators, the built-in
  // strategies (plain rows like the indicators: no strategy icon, no author),
  // the volume profile studies and the chart / candlestick patterns.
  'built-ins': { kind: 'filtered', filters: [
    { id: 'indicators', items: STANDARD_ROWS.map((r) => ({ name: r.name, shortName: r.shortName, indicatorId: r.id })) },
    { id: 'strategies', items: builtinStrategyRows().map((r) => ({ name: r.name, indicatorId: r.id })) },
    { id: 'profiles', items: PROFILE_ROWS.map((r) => ({ name: r.name, shortName: r.shortName, indicatorId: r.id })) },
    { id: 'patterns', items: [
      { section: 'Chart patterns' },
      ...CHART_PATTERN_ROWS.map((r) => ({ name: r.name, shortName: r.shortName, indicatorId: r.id })),
      { section: 'Candlestick patterns' },
      ...CANDLESTICK_ROWS.map((r) => ({ name: r.name, shortName: r.shortName, indicatorId: r.id })),
    ] },
  ] },
  // Built-In > Fundamentals — the metrics computed from the companies'
  // financial statements (data/fundamental-metrics.ts).
  'fundamentals': { kind: 'fundamentals', subtabs: FUNDAMENTAL_TABS.map(({ tab, label }) => ({
    label,
    metrics: METRICS.filter((m) => m.tab === tab).map((m) => ({ key: m.key, name: m.name, depth: m.depth, periods: m.periods })),
  })) },
  // Community — community indicators from the registry.
  // Community indicators, then the backtester's strategy ports (community
  // scripts too, marked with the strategy icon like the reference app's rows).
  'community': {
    kind: 'filtered',
    filters: typeFilters([
      ...COMMUNITY_ROWS.map((r) => ({ name: r.name, shortName: r.shortName, indicatorId: r.id, authored: true })),
      ...strategyRows().map((r) => ({ name: r.name, indicatorId: r.id, author: r.author, scriptType: 'strategy' as const, authored: true })),
    ]),
  },
};
