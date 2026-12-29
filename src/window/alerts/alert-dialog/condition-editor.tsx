/*
 * The condition editor of the alert dialog, as rows: the source and its plot, the condition, what it is compared
 * with (a value, the price, a study, a compared symbol, a drawing), the two bounds of a channel, a fib tool's levels
 * and the interval. It shows the dialog's condition model (condition-model.ts) and writes the picks to its fields;
 * the dialog shows it in its main view (one condition) and in the "Add condition" / "Edit condition" view.
 */
import { Show, type JSX } from "solid-js";
import { translateWith } from "../../../i18n/translator";
import type { AlertOperator } from "../../../data/alert-store";
import { fibLevelText, studyPlots } from "../../../data/alert-operands";
import { LEVEL_OPERATORS, OPERATOR_LABELS, drawingSelectLabel } from "../../../data/alert-condition";
import { isStrategyId } from "../../chart/indicators/strategy-entries";
import { stepAmountText } from "../../../data/study-format";
import { priceFieldProps } from "../../../i18n/price-field";
import type { SideKind } from "../alert-form";
import { AdIntervalMenu, AdMenu, type MenuOption } from "./menus";
import { arrow } from "./icons";
import type { ConditionModel } from "./condition-model";

/** Condition icons (18 x 18, by name). A level is a horizontal line, a
 *  channel two of them; the arrow or the dot is the price. */
const OPERATOR_ICONS: Record<AlertOperator, string> = {
  crossing: "ui-alert-crossing-18",
  crossing_up: "ui-alert-crossing-up-18",
  crossing_down: "ui-alert-crossing-down-18",
  greater: "ui-alert-greater-18",
  less: "ui-alert-less-18",
  moving_up: "ui-alert-moving-up-18",
  moving_down: "ui-alert-moving-down-18",
  moving_up_pct: "ui-alert-moving-up-18",
  moving_down_pct: "ui-alert-moving-down-18",
  entering: "ui-alert-entering-18",
  exiting: "ui-alert-exiting-18",
  inside: "ui-alert-inside-18",
  outside: "ui-alert-outside-18",
  hits_level: "ui-alert-hits-level-18",
  // A study's own conditions are listed by title, without an icon.
  alert_condition: "",
  // A script's alert() calls: a function sign.
  alert_function: "ui-alert-function-18",
  strategy_orders: "",
  strategy_orders_and_alerts: "",
  strategy_alerts: "",
  // Alerts on a stock screen are made from the screener, not in this dialog.
  screen_enter: "",
  screen_exit: "",
};

/** The condition editor: source, condition, what it is compared with, bounds, level and interval. */
export function conditionEditor(model: ConditionModel): JSX.Element {
  // The model is the dialog's, made once: its store and its accessors are read here, not copies of their values.
  const {
    existing,
    draft,
    indicatorOptions,
    compareOptions_,
    studyName,
    drawingOptions,
    condsOf,
    callsOf,
    strategyOpsOf,
    chartInterval,
    fields,
    setFields,
    isCond,
    isOwn,
    leftStrategy,
    leftCalls,
    leftConds,
    barsMin,
    barsValue,
    intervalChoices,
    isPct,
    isMoving,
    valueBand,
    fibLevels,
    vwapPlots,
    fixedOperators,
    operators,
    operatorLabel,
    fibChannel,
    intervalRow,
  } = model;

  /** The condition list: the script's alert() calls, a line, the study's conditions, a line, then the comparisons
   *  ("Show more" after the first three); a strategy's own conditions only. */
  const conditionOptions = (): MenuOption[] => {
    if (leftStrategy()) return strategyOpsOf(fields.leftIndicator).map((o) => ({ value: o, label: OPERATOR_LABELS[o], icon: OPERATOR_ICONS[o] || undefined }));
    return [
      ...(leftCalls() ? [{ value: "alert_function", label: OPERATOR_LABELS.alert_function, icon: OPERATOR_ICONS.alert_function }] : []),
      ...leftConds().map((c, i) => ({ value: `cond:${c.id}`, label: c.title, sep: i === 0 && leftCalls() })),
      ...operators().map((o, i) => ({ value: o, label: operatorLabel(o), icon: OPERATOR_ICONS[o], sep: i === 0 && (leftConds().length > 0 || leftCalls()) })),
    ];
  };
  // A study is a source when it has plots or conditions; the one being edited stays.
  const alertable = (id: string) =>
    isStrategyId(id) || studyPlots(id).length > 0 || condsOf(id).length > 0 || callsOf(id) || (existing?.left.kind === "indicator" && existing.left.indicatorId === id);
  const sourceOptions = (): MenuOption[] => [
    { value: "price", label: "Price" },
    ...indicatorOptions().filter((r) => alertable(r.id) && !(draft() && isStrategyId(r.id))).map((r) => ({ value: `ind:${r.id}`, label: studyName(r.id) })),
    ...compareOptions_().map((c) => ({ value: `sym:${c.symbol}`, label: c.label })),
  ];
  /** The compared symbols other than the source. */
  const otherCompares = () => compareOptions_().filter((c) => !(fields.leftKind === "symbol" && c.symbol === fields.leftSymbol));
  /** What the condition compares with, in one select: a value, the price (the level conditions of a study or a
   *  compared symbol), the other studies with plots, the other compared symbols, and the drawing the dialog was
   *  opened for. */
  const compareOptions = (): MenuOption[] => [
    { value: "value", label: "Value" },
    ...(fields.leftKind !== "price" && LEVEL_OPERATORS.includes(fields.op) ? [{ value: "price", label: "Price" }] : []),
    ...indicatorOptions()
      .filter((r) => (studyPlots(r.id).length > 0 || r.id === fields.rightIndicator) && !(fields.leftKind === "indicator" && r.id === fields.leftIndicator))
      .map((r) => ({ value: `ind:${r.id}`, label: studyName(r.id) })),
    ...otherCompares().map((c) => ({ value: `sym:${c.symbol}`, label: c.label })),
    ...drawingOptions().filter((d) => !(draft() && d.band === "position")).map((d) => ({ value: `drw:${d.id}`, label: drawingSelectLabel(d.label) })),
  ];
  const compareValue = () => (fields.rightKind === "indicator" ? `ind:${fields.rightIndicator}` : fields.rightKind === "drawing" ? `drw:${fields.rightDrawing}` : fields.rightKind === "symbol" ? `sym:${fields.rightSymbol}` : fields.rightKind);
  const pickCompare = (v: string) => {
    if (v.startsWith("sym:")) {
      setFields("rightKind", "symbol");
      setFields("rightSymbol", v.slice(4));
    } else if (v.startsWith("ind:")) {
      setFields("rightKind", "indicator");
      setFields("rightIndicator", v.slice(4));
      setFields("rightPlot", 0);
    } else if (v.startsWith("drw:")) {
      setFields("rightKind", "drawing");
      setFields("rightDrawing", v.slice(4));
    } else setFields("rightKind", v as SideKind);
  };
  const levelOptions = (): MenuOption[] => fibLevels().map((l) => ({ value: String(l.coeff), label: fibLevelText(l) }));
  const plotOptions = (id: string): MenuOption[] => studyPlots(id).map((p) => ({ value: String(p.index), label: p.title }));
  /** One step up / down of a number field, in its last decimal. */
  const stepped = (text: string, dir: 1 | -1) => stepAmountText(text, dir);
  /** A number field with its up / down steppers. */
  const valueBox = (get: () => string, set: (v: string) => void, label: string) => {
    // Shown and typed in the interface language's marks ("1 234,5"), kept in English ones.
    const field = priceFieldProps(get, set);
    return (
      <span class="ad-number">
        <input class="ad-input" type="text" inputmode="decimal" aria-label={label} value={field.value} onFocus={field.onFocus} onBlur={field.onBlur} onInput={(e) => set(e.currentTarget.value)} placeholder="0.00" />
        <span class="ad-steppers">
          <button type="button" tabIndex={-1} aria-label="Increase" onClick={() => set(stepped(get(), 1))}>{arrow("ui-caret-up-18-c")}</button>
          <button type="button" tabIndex={-1} aria-label="Decrease" onClick={() => set(stepped(get(), -1))}>{arrow("ui-caret-down-18-c")}</button>
        </span>
      </span>
    );
  };
  /** What a bound can be: a value, the studies with plots (not the source itself), and the drawing with two bounds
   *  the dialog was opened for (picking it makes the drawing the level). The price is not a bound. */
  const boundOptions = (): MenuOption[] => [
    { value: "value", label: "Value" },
    ...indicatorOptions().filter((r) => studyPlots(r.id).length > 0 && !(fields.leftKind === "indicator" && r.id === fields.leftIndicator)).map((r) => ({ value: `ind:${r.id}`, label: studyName(r.id) })),
    ...otherCompares().map((c) => ({ value: `sym:${c.symbol}`, label: c.label })),
    ...drawingOptions().filter((d) => d.band === "channel" || d.band === "rectangle" || (d.levels?.length ?? 0) > 0).map((d) => ({ value: `drw:${d.id}`, label: drawingSelectLabel(d.label) })),
  ];
  /** A row "Upper bound" / "Lower bound": its select, the value field for a value, the plot select for a study with
   *  several plots. */
  const boundRow = (title: string, side: "upper" | "lower") => {
    const sel = () => fields[`${side}Sel`];
    const setSel = (v: string) => setFields(`${side}Sel`, v);
    const value = () => fields[`${side}Value`];
    const setValue = (v: string) => setFields(`${side}Value`, v);
    const plot = () => fields[`${side}Plot`];
    const setPlot = (v: number) => setFields(`${side}Plot`, v);
    return (
      <div class="ad-row">
        <span class="ad-label">{title}</span>
        <div class="ad-controls">
          <div class="ad-pair">
            <AdMenu
              variant="box"
              label={title}
              value={sel()}
              options={boundOptions()}
              onPick={(v) => {
                if (v.startsWith("drw:")) {
                  setFields("rightKind", "drawing");
                  setFields("rightDrawing", v.slice(4));
                  return;
                }
                setFields("boundsEdited", true);
                setSel(v);
                setPlot(0);
              }}
            />
            <Show when={sel() === "value"}>{valueBox(value, (v) => { setFields("boundsEdited", true); setValue(v); }, title)}</Show>
          </div>
          <Show when={sel().startsWith("ind:") && studyPlots(sel().slice(4)).length >= 2}>
            <AdMenu variant="box" label={translateWith("{0} plot", title)} value={String(plot())} options={plotOptions(sel().slice(4))} onPick={(v) => setPlot(Number(v))} />
          </Show>
        </div>
      </div>
    );
  };

  return (
    <>
      <div class="ad-row ad-row--top">
        <span class="ad-label">Condition</span>
        <div class="ad-controls">
          <AdMenu
            variant="box"
            label="Source"
            value={fields.leftKind === "indicator" ? `ind:${fields.leftIndicator}` : fields.leftKind === "symbol" ? `sym:${fields.leftSymbol}` : "price"}
            options={sourceOptions()}
            onPick={(v) => {
              if (v === "price" || v.startsWith("sym:")) {
                setFields("leftKind", v === "price" ? "price" : "symbol");
                if (v !== "price") setFields("leftSymbol", v.slice(4));
                if (isOwn()) setFields("op", "crossing");
                return;
              }
              setFields("leftKind", "indicator");
              setFields("leftIndicator", v.slice(4));
              setFields("leftPlot", 0);
              // A strategy starts on its first condition, a study with alert() calls on them, one with
              // conditions on its first one.
              const conds = condsOf(v.slice(4));
              if (isStrategyId(v.slice(4))) setFields("op", strategyOpsOf(v.slice(4))[0]);
              else if (callsOf(v.slice(4)) && !draft()) setFields("op", "alert_function");
              else if (conds.length) {
                setFields("leftCond", conds[0].id);
                setFields("op", "alert_condition");
              } else if (isOwn()) setFields("op", "crossing");
            }}
          />
          {/* Plot select: a study with 2 or more plots (not for one of its conditions). */}
          <Show when={!isOwn() && fields.leftKind === "indicator" && studyPlots(fields.leftIndicator).length >= 2}>
            <AdMenu variant="box" label="Plot" value={String(fields.leftPlot)} options={plotOptions(fields.leftIndicator)} onPick={(v) => setFields("leftPlot", Number(v))} />
          </Show>

          {/* A strategy with its order fills as its only condition shows no condition control. */}
          <Show when={!(leftStrategy() && conditionOptions().length === 1)}>
          <AdMenu
            variant="box"
            label="Condition"
            value={isCond() ? `cond:${fields.leftCond}` : fields.op}
            more={fixedOperators() || leftStrategy() ? undefined : (leftCalls() ? 1 : 0) + leftConds().length + 3}
            options={conditionOptions()}
            lockSingle
            onPick={(v) => {
              if (v.startsWith("cond:")) {
                setFields("leftCond", v.slice(5));
                setFields("op", "alert_condition");
              } else setFields("op", v as AlertOperator);
            }}
          />
          </Show>

          {/* A study's condition compares nothing. */}
          <Show when={!isOwn()}>
          <Show
            when={!isMoving()}
            fallback={
              <div class="ad-pair ad-pct">
                {/* The amount ("1.00"), with "%" for Moving Up / Down %, then "in N bars". */}
                {valueBox(() => fields.pct, (v) => setFields("pct", v), isPct() ? "Percent" : "Amount")}
                <span class="ad-suffix">{isPct() ? "% in" : "in"}</span>
                <input
                  class="ad-input"
                  type="number"
                  step="1"
                  min={barsMin()}
                  max="300"
                  aria-label="Bars"
                  value={fields.bars || String(barsMin())}
                  onInput={(e) => setFields("bars", e.currentTarget.value)}
                />
                <span class="ad-suffix">{barsValue() === 1 ? "bar" : "bars"}</span>
              </div>
            }
          >
            <Show when={!valueBand()}>
            <div class="ad-pair">
              <AdMenu variant="box" label="Compared with" value={compareValue()} options={compareOptions()} onPick={pickCompare} />
              <Show when={fields.rightKind === "value"}>
                {valueBox(() => fields.rightValue, (v) => { setFields("valueEdited", true); setFields("rightValue", v); }, "Value")}
              </Show>
            </div>
            {/* Anchored VWAP: which of its lines. */}
            <Show when={fields.rightKind === "drawing" && vwapPlots().length > 0}>
              <AdMenu variant="box" label="Line" value={String(fields.rightVwapPlot)} options={vwapPlots().map((p, i) => ({ value: String(i), label: p }))} onPick={(v) => setFields("rightVwapPlot", Number(v))} />
            </Show>
            <Show when={fields.rightKind === "indicator" && studyPlots(fields.rightIndicator).length >= 2}>
              <AdMenu variant="box" label="Plot" value={String(fields.rightPlot)} options={plotOptions(fields.rightIndicator)} onPick={(v) => setFields("rightPlot", Number(v))} />
            </Show>
            </Show>
          </Show>
          </Show>
        </div>
      </div>
      {/* Channel between two bounds: a value, the price or a study each. */}
      <Show when={!isOwn() && valueBand()}>
        {boundRow("Upper bound", "upper")}
        {boundRow("Lower bound", "lower")}
      </Show>
      {/* Fib tool: its level; with a channel condition the two bounds. */}
      <Show when={!isMoving() && fields.rightKind === "drawing" && fibLevels().length > 0}>
        <div class="ad-row">
          <span class="ad-label">{fibChannel() ? "Upper bound" : "Level"}</span>
          <div class="ad-controls">
            <AdMenu variant="box" label={fibChannel() ? "Upper bound" : "Level"} value={String(fields.rightLevel)} options={levelOptions()} onPick={(v) => setFields("rightLevel", Number(v))} />
          </div>
        </div>
        <Show when={fibChannel()}>
          <div class="ad-row">
            <span class="ad-label">Lower bound</span>
            <div class="ad-controls">
              <AdMenu variant="box" label="Lower bound" value={String(fields.rightLevel2)} options={levelOptions()} onPick={(v) => setFields("rightLevel2", Number(v))} />
            </div>
          </div>
        </Show>
      </Show>
      <Show when={intervalRow()}>
        <div class="ad-row">
          <span class="ad-label">Interval</span>
          <div class="ad-controls">
            <AdIntervalMenu
              value={fields.resolution}
              origin={fields.intervalOrigin}
              chart={chartInterval}
              favorites={intervalChoices().favorites}
              groups={intervalChoices().groups}
              onPick={(id, origin) => { setFields("resolution", id); setFields("intervalOrigin", origin); }}
            />
          </div>
        </div>
      </Show>
    </>
  );
}
