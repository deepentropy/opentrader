/*
 * The view of the shown screen tab (Scalping Desk, Themes, Stock Screener), in place of the chart layout. One view
 * per tab: another screen tab shown is another view, made from that tab's state.
 */
import { lazy, Match, Show, Suspense, Switch } from "solid-js";
import type { TabChart } from "../shell/tabs";
import type { LinkColor } from "../shell/tab-linking";
import type { ScreenTab } from "./screen-tab";
import type { ScreenCharts } from "./screen-charts";
import { currentWindowLabel } from "../shell/window-bridge";
import { isFullSymbol } from "../../data/symbol-name";
import { toFullSymbol } from "../../data/datafeed";
import { ScreenerPanel } from "../screener/ScreenerPanel";
import "../../styles/screens.css";

const DeskScreen = lazy(() => import("../desk/DeskScreen"));
const ThemesScreen = lazy(() => import("../themes/ThemesScreen"));

export type ScreenHost = {
  theme: "dark" | "light";
  /** A symbol picked in a window of a colour: to the tabs linked to that colour, in every window. */
  onLinkSymbol: (color: LinkColor, symbol: string) => void;
  /** Show a symbol on a chart tab of this window. */
  onOpenChart: (symbol: string) => void;
  /** The app's chart tools, for the charts of a screen (absent: the screen shows none). */
  charts?: ScreenCharts;
};

export function ScreenTabView(props: ScreenHost & { tab: TabChart; onChange: (screen: ScreenTab) => void }) {
  const desk = () => (props.tab.screen?.kind === "desk" ? props.tab.screen.desk : undefined);
  const themes = () => (props.tab.screen?.kind === "themes" ? props.tab.screen.themes : undefined);
  // A screener row picked: its chart, on a chart tab of this window (the tab has no chart of its own).
  const openTicker = (ticker: string) => {
    if (isFullSymbol(ticker)) props.onOpenChart(ticker.toUpperCase());
    else void toFullSymbol(ticker).then(props.onOpenChart, (e) => console.warn(`[symbol] ${ticker}: ${e}`));
  };
  return (
    <Show when={props.tab.screen ? props.tab.id : null} keyed>
      {(tabId) => (
        <div class="ot-screen" data-screen={props.tab.screen?.kind}>
          <Suspense>
            <Switch>
              <Match when={desk()}>
                {(state) => (
                  <DeskScreen
                    tabId={tabId}
                    state={state()}
                    panes={props.tab.panes}
                    activePane={props.tab.activePane}
                    theme={props.theme}
                    charts={props.charts}
                    onChange={(next) => props.onChange({ kind: "desk", desk: next })}
                    onLinkSymbol={props.onLinkSymbol}
                    onOpenChart={props.onOpenChart}
                  />
                )}
              </Match>
              <Match when={themes()}>
                {(state) => (
                  <ThemesScreen
                    tabId={tabId}
                    state={state()}
                    theme={props.theme}
                    onChange={(next) => props.onChange({ kind: "themes", themes: next })}
                    onLinkSymbol={props.onLinkSymbol}
                    onOpenChart={props.onOpenChart}
                  />
                )}
              </Match>
              <Match when={props.tab.screen?.kind === "screener"}>
                <ScreenerPanel windowLabel={currentWindowLabel()} tabId={tabId} dock="tab" onSymbolPicked={openTicker} />
              </Match>
            </Switch>
          </Suspense>
        </div>
      )}
    </Show>
  );
}
