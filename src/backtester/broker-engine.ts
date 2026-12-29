/**
 * The broker engine of an OakScript strategy: `BrokerEngine` implements oakscriptjs's `StrategyEngine` with `Broker`, so
 * the script API (`strategy()`, `strategy.eachBar()`, `strategy.entry()`...) forwards its calls here, bar by bar.
 *
 * Mapping:
 *   - order options: Pine names (from_entry, qty_percent, trail_points...) to the Broker options;
 *     alert_message / alert_profit / alert_loss / alert_trailing ride on the fills (alerts on the order fills);
 *     disable_alert is ignored;
 *   - OCA groups of entries and orders, and the risk rules allow_entry_in, max_intraday_loss and
 *     max_intraday_filled_orders go to the Broker; strategy.exit(oca_name), `strategy.close(immediately)`, the
 *     other risk rules and default_entry_qty are not implemented by the Broker: they throw;
 *   - calc_on_order_fills / calc_on_every_history_tick: the broker runs the script again inside the bar
 *     (executeIntrabar of oakscriptjs: the bars up to that bar, the last one as it stands at the tick);
 *   - variables: the Broker state; trade statistics from its closed trades (Pine definitions,
 *     percent in %); max_drawdown / max_runup / margin_liquidation_price are not provided
 *     during the run (the report computes the drawdown at the end).
 */
import type {
  StrategyCloseAllOptions,
  StrategyCloseOptions,
  StrategyDirection,
  StrategyEngine,
  StrategyEntryOptions,
  StrategyExitOptions,
  StrategyProperties as ScriptStrategyProperties,
  StrategyRiskRule,
  StrategyTrade,
  StrategyVariable,
} from 'oakscriptjs/script';
import { Broker } from './broker';
import type { Bar, StrategyProperties, SymbolInfo, Trade } from './types';

/** oakscriptjs strategy() properties to the Broker properties. */
export function brokerProperties(p: ScriptStrategyProperties): StrategyProperties {
  return {
    initialCapital: p.initial_capital,
    currency: p.currency ?? 'USD',
    defaultQtyType: p.default_qty_type,
    defaultQtyValue: p.default_qty_value,
    pyramiding: p.pyramiding,
    commissionType: p.commission_type,
    commissionValue: p.commission_value,
    slippage: p.slippage,
    processOrdersOnClose: p.process_orders_on_close,
    closeEntriesRule: p.close_entries_rule,
    marginLong: p.margin_long,
    marginShort: p.margin_short,
    fillLimitsTicks: p.backtest_fill_limits_assumption ?? 0,
    barMagnifier: p.use_bar_magnifier ?? false,
    calcOnOrderFills: p.calc_on_order_fills ?? false,
    calcOnEveryTick: p.calc_on_every_tick ?? false,
    calcOnEveryHistoryTick: p.calc_on_every_history_tick ?? false,
    fillOrdersOnStandardOhlc: p.fill_orders_on_standard_ohlc ?? false,
  };
}

function unsupported(what: string): never {
  throw new Error(`${what} is not supported by the OpenTrader broker`);
}

/** A Broker trade as a Pine strategy.opentrades / strategy.closedtrades record (percent in %). */
function tradeInfo(t: Trade): StrategyTrade {
  const info: StrategyTrade = {
    entry_id: t.entryId,
    entry_price: t.entry.price,
    entry_bar_index: t.entry.bar,
    entry_time: t.entry.time,
    size: t.direction === 'long' ? t.qty : -t.qty,
    profit: t.profit,
    profit_percent: t.profitPercent * 100,
    commission: t.commission,
    max_runup: t.runUp,
    max_runup_percent: t.runUpPercent * 100,
    max_drawdown: t.drawdown,
    max_drawdown_percent: t.drawdownPercent * 100,
  };
  if (!t.open) {
    info.exit_price = t.exit.price;
    info.exit_bar_index = t.exit.bar;
    info.exit_time = t.exit.time;
  }
  return info;
}

/** Broker fields that are its setup, not its state: the engine a state is restored on has its own. */
const BROKER_SETUP = new Set(['bars', 'props', 'sym', 'intrabars', 'onIntrabar', 'long', 'short']);

/** What BrokerEngine.save() gives: the broker state (orders, trades, position, report records) and the equity. */
type EngineState = { broker: Record<string, unknown>; equity: number[] };

/** oakscriptjs StrategyEngine on the OpenTrader Broker. `equity` holds the equity at each bar close. */
export class BrokerEngine implements StrategyEngine {
  readonly broker: Broker;
  readonly equity: number[];

  constructor(
    private readonly bars: Bar[],
    readonly properties: StrategyProperties,
    symbol: SymbolInfo,
    intrabars?: readonly (readonly Bar[] | undefined)[],
  ) {
    this.broker = new Broker(bars, properties, symbol, intrabars);
    this.equity = new Array<number>(bars.length).fill(NaN);
  }

  processBar(bar: number): void {
    this.broker.processBar(bar);
    this.broker.readMarginUsed();
  }

  processClose(bar: number): void {
    if (this.properties.processOrdersOnClose) {
      this.broker.processClose(bar);
      this.broker.readMarginUsed();
    }
    // The average margin used leaves the last bar out (as runBacktest).
    if (bar < this.bars.length - 1) this.broker.countMarginUsed();
    this.equity[bar] = this.broker.equity;
  }

  entry(id: string, direction: StrategyDirection, o: StrategyEntryOptions): void {
    this.broker.entry(id, direction, { qty: o.qty, limit: o.limit, stop: o.stop, comment: o.comment, alertMessage: o.alert_message, ocaName: o.oca_name, ocaType: o.oca_type });
  }

  order(id: string, direction: StrategyDirection, o: StrategyEntryOptions): void {
    this.broker.order(id, direction, { qty: o.qty, limit: o.limit, stop: o.stop, comment: o.comment, alertMessage: o.alert_message, ocaName: o.oca_name, ocaType: o.oca_type });
  }

  risk(rule: StrategyRiskRule): void {
    switch (rule.rule) {
      case 'allow_entry_in':
      case 'max_intraday_loss':
      case 'max_intraday_filled_orders':
        this.broker.risk(rule);
        return;
      default:
        unsupported(`strategy.risk.${rule.rule}()`);
    }
  }

  exit(id: string, o: StrategyExitOptions): void {
    if (o.oca_name !== undefined) unsupported('strategy.exit(oca_name)');
    this.broker.exit(id, {
      fromEntry: o.from_entry,
      qty: o.qty,
      qtyPercent: o.qty_percent,
      profit: o.profit,
      loss: o.loss,
      limit: o.limit,
      stop: o.stop,
      trailPoints: o.trail_points,
      trailPrice: o.trail_price,
      trailOffset: o.trail_offset,
      comment: o.comment,
      commentProfit: o.comment_profit,
      commentLoss: o.comment_loss,
      commentTrailing: o.comment_trailing,
      alertMessage: o.alert_message,
      alertProfit: o.alert_profit,
      alertLoss: o.alert_loss,
      alertTrailing: o.alert_trailing,
    });
  }

  close(id: string, o: StrategyCloseOptions): void {
    if (o.immediately) unsupported('strategy.close(immediately = true)');
    this.broker.close(id, { comment: o.comment, alertMessage: o.alert_message, qty: o.qty, qtyPercent: o.qty_percent });
  }

  close_all(o: StrategyCloseAllOptions): void {
    if (o.immediately) unsupported('strategy.close_all(immediately = true)');
    this.broker.closeAll({ comment: o.comment, alertMessage: o.alert_message });
  }

  cancel(id: string): void {
    this.broker.cancel(id);
  }

  cancel_all(): void {
    this.broker.cancelAll();
  }

  get(variable: StrategyVariable): number | string | undefined {
    const b = this.broker;
    const { all, win, loss } = b.closedStats;
    const avg = (sum: number, count: number) => (count ? sum / count : NaN);
    const capital = this.properties.initialCapital;
    // Gross loss counts the entry commission of the open trades; net profit is gross profit - gross loss (the
    // reference app's values, binary noise included: 137,364.2600000007, not the running sum 137,364.2600000003).
    const grossLoss = () => -loss.profit + b.openEntryCommission;
    const netProfit = () => win.profit - grossLoss();
    switch (variable) {
      case 'position_size':
        return b.positionSize;
      case 'position_avg_price':
        return b.positionAvgPrice;
      case 'position_entry_name':
        return this.bars.length ? (b.openTradeReports()[0]?.entryId ?? '') : '';
      case 'equity':
        // No bar yet (compile dry run on zero bars): no open profit.
        return this.bars.length ? b.equity : capital + b.netProfit;
      case 'initial_capital':
        return capital;
      case 'netprofit':
        return netProfit();
      case 'netprofit_percent':
        return (netProfit() / capital) * 100;
      case 'openprofit':
        return this.bars.length ? b.scriptOpenProfit : 0;
      case 'openprofit_percent':
        return this.bars.length ? (b.scriptOpenProfit / (capital + netProfit())) * 100 : 0;
      case 'grossprofit':
        return win.profit;
      case 'grossprofit_percent':
        return (win.profit / capital) * 100;
      case 'grossloss':
        return grossLoss();
      case 'grossloss_percent':
        return (grossLoss() / capital) * 100;
      case 'opentrades':
        return b.openTradesCount;
      case 'closedtrades':
        return all.count;
      case 'wintrades':
        return win.count;
      case 'losstrades':
        return loss.count;
      case 'eventrades':
        return all.count - win.count - loss.count;
      case 'avg_trade':
        return avg(all.profit, all.count);
      case 'avg_trade_percent':
        return avg(all.percent, all.count);
      case 'avg_winning_trade':
        return avg(win.profit, win.count);
      case 'avg_winning_trade_percent':
        return avg(win.percent, win.count);
      case 'avg_losing_trade':
        return -avg(loss.profit, loss.count);
      case 'avg_losing_trade_percent':
        return -avg(loss.percent, loss.count);
      case 'max_contracts_held_all':
        return b.maxContractsHeld.all;
      case 'max_contracts_held_long':
        return b.maxContractsHeld.long;
      case 'max_contracts_held_short':
        return b.maxContractsHeld.short;
      case 'account_currency':
        return this.properties.currency;
      default:
        // max_drawdown(_percent), max_runup(_percent), margin_liquidation_price
        return undefined;
    }
  }

  openTrade(index: number): StrategyTrade | undefined {
    const t = this.bars.length ? this.broker.openTradeReports()[index] : undefined;
    return t && tradeInfo(t);
  }

  closedTrade(index: number): StrategyTrade | undefined {
    const t = this.broker.closedTrades[index];
    return t && tradeInfo(t);
  }

  /**
   * The state at the end of a bar, for a live update that calculates the newest bars only: every field of the
   * broker but its setup, copied as one graph (an open trade is in the open trades and in the exit legs: still one
   * trade once restored).
   */
  save(): unknown {
    const broker: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(this.broker)) if (!BROKER_SETUP.has(k)) broker[k] = v;
    return structuredClone({ broker, equity: this.equity } satisfies EngineState);
  }

  /** Puts back a state of save() on this engine (same script and properties, the bars it was saved on and newer
   *  ones). Copied again: the state is restored on each update until the next bar closes. */
  restore(state: unknown): void {
    const s = structuredClone(state as EngineState);
    Object.assign(this.broker, s.broker);
    const n = Math.min(s.equity.length, this.equity.length);
    for (let i = 0; i < n; i++) this.equity[i] = s.equity[i];
  }
}
