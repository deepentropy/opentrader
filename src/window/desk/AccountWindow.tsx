/*
 * The account windows of a Scalping Desk: the connected broker's open positions, active orders (working, placing or
 * inactive) and past trades (its fills, the newest first). They are the account manager's tables, with their row
 * buttons and menus (close or protect a position, modify or cancel an order) and their column setup, shared with it.
 * A click on a row sends its symbol to the window's colour.
 */
import { Match, Show, Switch } from "solid-js";
import { pluginBroker } from "../../data/trading/plugin-broker";
import { BrokerOffline, HistoryTable, OrdersTable, PositionsTable } from "../trading/AccountManager";
import { fmtPnl, pnlClass } from "../trading/format";

export type AccountKind = "positions" | "orders" | "trades";

export function AccountWindow(props: { kind: AccountKind; onPick: (symbol: string) => void }) {
  // The account as it is now, not as the plugin last sent it.
  pluginBroker.refresh();
  const pick = (ticker: string) => {
    const s = pluginBroker.chartSymbolFor(ticker);
    if (s) props.onPick(s);
  };
  return (
    <div class="desk-account">
      <Show when={pluginBroker.connected()} fallback={<BrokerOffline />}>
        <Switch>
          <Match when={props.kind === "positions"}>
            <PositionsTable onRow={pick} />
          </Match>
          <Match when={props.kind === "orders"}>
            <OrdersTable filter="active" onRow={pick} />
          </Match>
          <Match when={props.kind === "trades"}>
            <HistoryTable onRow={pick} />
          </Match>
        </Switch>
      </Show>
    </div>
  );
}

/** The account's P&L in an account window's title: unrealized on Positions, realized on Trades. */
export function AccountPnl(props: { kind: AccountKind }) {
  const value = () => {
    const a = pluginBroker.connected() ? pluginBroker.account()?.account : null;
    return props.kind === "positions" ? a?.unrealizedPnl : props.kind === "trades" ? a?.realizedPnl : null;
  };
  return (
    <Show when={value() != null}>
      <span
        class={`desk-account-pnl ot-value ${pnlClass(value())}`}
        title={props.kind === "positions" ? "Unrealized PnL" : "Realized PnL"}
      >
        {fmtPnl(value())}
      </span>
    </Show>
  );
}
