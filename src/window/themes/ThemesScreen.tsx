/*
 * The Themes screen: the business groups of the listed companies (tags by category, each split in micro-tags) or the
 * week's price themes on the left, the companies of the group picked with their weight in it, and one company in
 * full: its lines of business and the companies whose prices move with its own.
 *
 * The tab keeps the list shown, the group and the company picked (themes-state.ts); the filters and the table's
 * order are one setting for every Themes tab (themes-prefs.ts).
 */
import { createMemo, createSignal, Match, onMount, Show, Switch } from "solid-js";
import type { ScreenHost } from "../screens/ScreenTabView";
import type { ThemesState } from "./themes-state";
import { LoadingWheel } from "../../components/LoadingWheel";
import { SegmentedControl } from "../../components/SegmentedControl";
import { Icon } from "../../components/Icon";
import { toFullSymbol } from "../../data/datafeed";
import { groupCounts, groupsOf, loadThemes, members, searchThemes, sortedBy, type StockFilter, type ThemeGroup, type Themes, type ThemeStock } from "../../data/themes";
import { translateWith } from "../../i18n/translator";
import { setThemesPrefs, themesPrefs, type SortKey } from "./themes-prefs";
import { dayText } from "./themes-format";
import { useThemeQuotes, type ThemeQuote } from "./theme-quotes";
import { GroupList } from "./GroupList";
import { MicroList } from "./MicroList";
import { CompanyTable, type CompanyRow } from "./CompanyTable";
import { CompanyDetail } from "./CompanyDetail";
import "../../styles/themes.css";

export type ThemesScreenProps = ScreenHost & { tabId: string; state: ThemesState; onChange: (next: ThemesState) => void };

export default function ThemesScreen(props: ThemesScreenProps) {
  const [loaded, setLoaded] = createSignal<{ themes?: Themes; error?: string }>({});
  const load = () => {
    setLoaded({});
    loadThemes().then(
      (themes) => setLoaded({ themes }),
      (e) => setLoaded({ error: e instanceof Error ? e.message : String(e) }),
    );
  };
  onMount(load);
  return (
    <div class="themes">
      <Switch fallback={<LoadingWheel caption="Loading the themes" />}>
        <Match when={loaded().themes}>{(themes) => <ThemesBrowser host={props} themes={themes()} />}</Match>
        <Match when={loaded().error}>
          {(error) => (
            <div class="themes-message">
              <div>The themes could not be loaded.</div>
              <div class="themes-message-detail" data-no-translate>
                {error()}
              </div>
              <button type="button" class="themes-button" onClick={load}>
                Try again
              </button>
            </div>
          )}
        </Match>
      </Switch>
    </div>
  );
}

/** The value a column orders the companies by. */
function sortValue(key: SortKey, quoteOf: (ticker: string) => ThemeQuote | undefined): (row: CompanyRow) => number | string | null | undefined {
  switch (key) {
    case "ticker":
      return (r) => r.stock.ticker;
    case "name":
      return (r) => r.stock.name;
    case "purity":
      return (r) => r.purity;
    case "last":
      return (r) => quoteOf(r.stock.ticker)?.last ?? r.stock.price;
    case "change":
      return (r) => quoteOf(r.stock.ticker)?.change;
    case "cap":
      return (r) => quoteOf(r.stock.ticker)?.cap;
    default:
      return (r) => r.stock[key];
  }
}

function ThemesBrowser(props: { host: ThemesScreenProps; themes: Themes }) {
  const state = () => props.host.state;
  const view = () => state().view ?? "tags";
  const group = (): ThemeGroup | undefined => (state().group ? props.themes.groups.get(state().group!) : undefined);
  const picked = (): ThemeStock | undefined => (state().ticker ? props.themes.byTicker.get(state().ticker!) : undefined);
  const [query, setQuery] = createSignal("");

  const filter = createMemo((): StockFilter => ({ minPurity: themesPrefs().minPurity, maxFloat: themesPrefs().maxFloat, minAdv: themesPrefs().minAdv }));
  const counts = createMemo(() => groupCounts(props.themes, filter()));
  const found = createMemo(() => searchThemes(props.themes, query()));

  /** The groups a search keeps in the lists: those it names and those of the companies it finds, with the tag of a
   *  micro-tag so the micro-tag can be reached. */
  const shown = createMemo((): Set<string> | null => {
    const f = found();
    if (!f) return null;
    const ids = new Set(f.groups);
    for (const ticker of f.stocks) {
      for (const id of groupsOf(props.themes.byTicker.get(ticker)!, filter().minPurity)) ids.add(id);
    }
    for (const id of [...ids]) {
      const parent = props.themes.groups.get(id)?.parent;
      if (parent) ids.add(parent);
    }
    return ids;
  });
  /** The groups of the company whose ticker is typed. */
  const marked = createMemo((): Set<string> => {
    const exact = found()?.exact;
    return exact ? groupsOf(exact, filter().minPurity) : new Set();
  });

  /** A group's companies; with none, the companies a search finds (whatever their weights), else every company. */
  const listed = createMemo((): CompanyRow[] => {
    const f = found();
    if (!group() && f) return members(props.themes, undefined, { minPurity: 0 }).filter((m) => f.stocks.has(m.stock.ticker));
    return members(props.themes, group(), filter());
  });
  const quoteOf = useThemeQuotes(`themes:${props.host.tabId}`, () => listed().map((r) => r.stock.ticker));
  const rows = createMemo(() => sortedBy(listed(), sortValue(themesPrefs().sort.key, quoteOf), themesPrefs().sort.dir));

  const change = (patch: Partial<ThemesState>) => props.host.onChange({ ...state(), ...patch });
  const pickGroup = (id: string | undefined) => {
    const kind = id ? props.themes.groups.get(id)?.kind : undefined;
    // A group picked from the other list (a company's price theme, a theme's micro-tag) brings its list.
    change({ group: id, view: kind === "price" ? "price" : kind ? "tags" : view() });
  };
  const openChart = (ticker: string) => {
    void toFullSymbol(ticker).then(
      (symbol) => props.host.onOpenChart(symbol),
      () => props.host.onOpenChart(ticker),
    );
  };
  const typed = (text: string): number | null => {
    const n = parseFloat(text.replace(",", "."));
    return Number.isFinite(n) ? n : null;
  };

  return (
    <>
      <div class="themes-toolbar">
        <SegmentedControl
          class="themes-view"
          ariaLabel="Groups"
          items={[
            { id: "tags", label: "Tags" },
            { id: "price", label: "Price themes" },
          ]}
          value={view()}
          onChange={(id) => change({ view: id })}
        />
        <label class="themes-search">
          <Icon name="scr-search" size={18} />
          <input
            type="text"
            spellcheck={false}
            placeholder="Search a group, a ticker, a company or a product"
            value={query()}
            onInput={(e) => setQuery(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setQuery("");
              // A ticker typed in full: its company, among the companies found.
              const exact = e.key === "Enter" ? found()?.exact : null;
              if (exact) change({ group: undefined, ticker: exact.ticker });
            }}
          />
          <Show when={query()}>
            <button type="button" class="themes-search-clear" aria-label="Clear the search" onClick={() => setQuery("")}>
              <Icon name="desk-close" size={16} />
            </button>
          </Show>
        </label>
        <label class="themes-filter" classList={{ "is-off": group()?.kind === "price" }} title="Smallest share of the business a company has in the group shown">
          <span>Min purity</span>
          <input
            type="text"
            inputmode="decimal"
            value={Math.round(themesPrefs().minPurity * 100)}
            onChange={(e) => {
              const n = typed(e.currentTarget.value);
              setThemesPrefs({ minPurity: n === null ? themesPrefs().minPurity : Math.max(0, Math.min(100, n)) / 100 });
              e.currentTarget.value = String(Math.round(themesPrefs().minPurity * 100));
            }}
          />
          <span class="themes-filter-unit">%</span>
        </label>
        <label class="themes-filter" title="Largest free float, in millions of shares">
          <span>Max float</span>
          <input
            type="text"
            inputmode="decimal"
            placeholder="Any"
            value={themesPrefs().maxFloat ?? ""}
            onChange={(e) => {
              setThemesPrefs({ maxFloat: typed(e.currentTarget.value) });
              e.currentTarget.value = String(themesPrefs().maxFloat ?? "");
            }}
          />
          <span class="themes-filter-unit">M</span>
        </label>
        <label class="themes-filter" title="Smallest average traded value over 20 sessions, in millions of dollars">
          <span>Min ADV</span>
          <input
            type="text"
            inputmode="decimal"
            placeholder="Any"
            value={themesPrefs().minAdv ?? ""}
            onChange={(e) => {
              setThemesPrefs({ minAdv: typed(e.currentTarget.value) });
              e.currentTarget.value = String(themesPrefs().minAdv ?? "");
            }}
          />
          <span class="themes-filter-unit">$M</span>
        </label>
        <span class="themes-toolbar-spacer" />
        <span class="themes-asof">
          {view() === "price"
            ? translateWith("Price themes of the week to {0}", dayText(props.themes.priceThemesAsof))
            : translateWith("Prices to {0}", dayText(props.themes.asof))}
        </span>
      </div>
      <div class="themes-body">
        <GroupList themes={props.themes} view={view()} selected={group()} counts={counts()} shown={shown()} marked={marked()} onPick={pickGroup} />
        <MicroList themes={props.themes} group={group()} counts={counts()} marked={marked()} onPick={pickGroup} />
        <CompanyTable
          themes={props.themes}
          rows={rows()}
          group={group()}
          sort={themesPrefs().sort}
          onSort={(sort) => setThemesPrefs({ sort })}
          selected={state().ticker}
          marked={group() ? found()?.stocks : undefined}
          quoteOf={quoteOf}
          onPick={(ticker) => change({ ticker })}
          onOpenChart={openChart}
        />
        <CompanyDetail
          themes={props.themes}
          stock={picked()}
          quoteOf={quoteOf}
          window={themesPrefs().window}
          onWindow={(window) => setThemesPrefs({ window })}
          onPickGroup={pickGroup}
          onPickTicker={(ticker) => change({ ticker })}
          onOpenChart={openChart}
        />
      </div>
    </>
  );
}
