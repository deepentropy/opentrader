/*
 * The condition editor of the alert dialog, as state: the choices offered for the charted symbol (studies, compared
 * symbols, drawings), the fields of the condition being edited (one store), what they give (the condition, its
 * operators, its interval) and the rules that keep them consistent when a choice changes. Made once by the dialog,
 * which owns its effects; the rows that show it are in condition-editor.tsx.
 */
import { createEffect, createMemo, untrack } from "solid-js";
import { createStore } from "solid-js/store";
import type { AlertCondition, AlertOperator, AlertRule, StudyConditionRef } from "../../../data/alert-store";
import {
  callsGiveMessages,
  chartStudies,
  defaultFibLevel,
  defaultFibLevel2,
  drawingOperators,
  movingBarsMin,
  strategyOperators,
  studyLabel,
  studyPlots,
} from "../../../data/alert-operands";
import {
  OPERATOR_LABELS,
  bandOperatorLabel,
  isBandOperator,
  isPercentOperator,
  priceableDrawings,
  VWAP_PLOTS,
  conditionHasIntervalRow,
  alertAmountText,
  isMovingOperator,
  VALUE_OPERATORS,
  isStrategyOperator,
  ruleConditions,
} from "../../../data/alert-condition";
import { isStrategyId } from "../../chart/indicators/strategy-entries";
import { chartComparesFor, chartLastPrice, indicatorPlotValue } from "../../../data/chart-state-registry";
import { quoteFor } from "../../../data/quotes";
import { cachedSymbolSessions } from "../../../data/session";
import { compareIntervals, favoriteIntervals } from "../../chart/interval-favorites";
import { hasAlertFunction, studyConditions } from "../../../data/alert-study-conditions";
import { studyOperandValue } from "../../../data/alert-studies";
import { getIndicatorEntry } from "../../chart/indicators/registry";
import * as form from "../alert-form";
import { barsCount, compareChoices, fieldText, studyChoices, type ConditionChoices } from "../alert-form";
import { openingFields, type EditorFields } from "../alert-dialog-state";
import { intervalGroups, isAlertInterval } from "./menus";
import type { AlertDialogProps, ConditionDraft } from "./context";

/** What the dialog gives the editor: what it was opened with, the alert being edited, its symbol, its conditions
 *  when it has several, the condition the editor started from and the condition view's draft. */
export type ConditionModelInput = {
  props: AlertDialogProps;
  existing: AlertRule | undefined;
  symbol: () => string;
  conds: () => AlertCondition[];
  seed: () => AlertCondition | undefined;
  draft: () => ConditionDraft | null;
};

export type ConditionModel = ReturnType<typeof createConditionModel>;

export function createConditionModel(cx: ConditionModelInput) {
  const { props, existing, symbol, conds, seed, draft } = cx;

  // The set of indicators / priceable drawings available for the symbol comes
  // from the charted symbol; captured once at open (the dialog is short-lived).
  // A drawing is a choice only in the dialog opened from it (its alert button) or the alert made on it.
  const drawings = () =>
    priceableDrawings(symbol()).filter((d) => d.id === props.drawingId || (existing?.right.kind === "drawing" && existing.right.drawingId === d.id));

  // Include the rule's *existing* operands as options even when the symbol
  // isn't currently charted (or the study/drawing is gone), so editing never
  // silently drops or mis-displays an indicator/drawing operand.
  const indicatorOptions = createMemo(() => studyChoices(chartStudies(symbol()), [...(existing ? ruleConditions(existing) : []), ...conds()]));
  /** The symbols compared on the chart: sources like the studies ("Microsoft Corp. (NASDAQ)"); the one of an alert
   *  being edited stays. */
  const compareOptions_ = createMemo(() => compareChoices(chartComparesFor(symbol()), [...(existing ? ruleConditions(existing) : []), ...conds()]));
  /** A study as the selects name it: its legend title with its inputs ("MACD (close, 12, 26, 9)"). */
  const studyName = (id: string): string => studyLabel(indicatorOptions(), id);
  const drawingOptions = createMemo(() => {
    const opts = drawings();
    const r = seed()?.right;
    if (r && r.kind === "drawing" && !opts.some((o) => o.id === r.drawingId)) {
      return [...opts, { id: r.drawingId, label: r.label ?? "drawing", band: r.band ?? null, ...(r.plot != null ? { plots: VWAP_PLOTS } : {}) }];
    }
    return opts;
  });

  /** The conditions a study declares for alerts (script alertcondition(),
   *  TPO extended levels), with its inputs on the chart. An alert being
   *  edited keeps its own condition in the list. */
  const condsOf = (indicatorId: string): StudyConditionRef[] => {
    const list = studyConditions(getIndicatorEntry(indicatorId), indicatorOptions().find((o) => o.id === indicatorId)?.inputs);
    const was = seed()?.left;
    const kept = was?.kind === "indicator" && was.indicatorId === indicatorId ? was.condition : undefined;
    return kept && !list.some((c) => c.id === kept.id) ? [kept, ...list] : list;
  };

  /** The study calls alert(): "Any alert() function call" comes first in its condition list. */
  const callsOf = (indicatorId: string): boolean =>
    hasAlertFunction(getIndicatorEntry(indicatorId)) || (seed()?.op === "alert_function" && seed()?.left.kind === "indicator" && (seed()!.left as { indicatorId: string }).indicatorId === indicatorId);
  /** A strategy's conditions: its order fills, with its alert() calls and the calls only when it calls alert(). */
  const strategyOpsOf = (indicatorId: string): AlertOperator[] => strategyOperators(callsOf(indicatorId));
  // A study with alert() calls opens on them, one that declares conditions on its first one; a strategy on its
  // first condition.
  const firstStrategy = !existing && !!props.indicatorId && isStrategyId(props.indicatorId) ? strategyOpsOf(props.indicatorId)[0] : undefined;
  const firstCalls = !existing && !!props.indicatorId && !firstStrategy && untrack(() => callsOf(props.indicatorId!));
  const firstCond = !existing && props.indicatorId && !firstCalls && !firstStrategy ? untrack(() => condsOf(props.indicatorId!))[0] : undefined;
  // A chart on ticks or ranges: the alert reads 1 minute.
  const chartInterval = isAlertInterval(props.interval) ? props.interval : undefined;
  // A saved number is shown as the source's values are written.
  const savedText = (v: number) => fieldText(alertAmountText(existing?.symbol ?? symbol(), seed()?.left ?? { kind: "price" }, v));
  const editorContext = { savedText, chartInterval };
  /** The condition editor's fields (see ../alert-dialog-state). The value and the bounds follow the source's current
   *  value until they are edited; the interval is "Same as chart" on a new alert, its own on an alert being edited. */
  const [fields, setFields] = createStore<EditorFields>(
    openingFields(
      existing,
      seed(),
      {
        indicatorId: props.indicatorId,
        compareSymbol: props.compareSymbol,
        drawingId: props.drawingId,
        price: props.price,
        op: firstStrategy ?? (firstCalls ? "alert_function" : firstCond ? "alert_condition" : "crossing"),
        leftCond: firstCond?.id,
      },
      editorContext,
    ),
  );
  const isCond = () => fields.op === "alert_condition";
  /** "Any alert() function call": the script's calls give the message and how often it fires. */
  const isCalls = () => fields.op === "alert_function";
  /** A strategy's condition (its order fills, its alert() calls). */
  const isStrat = () => isStrategyOperator(fields.op);
  /** The alert() calls give the messages: "Any alert() function call", a strategy's "alert() function calls only". */
  const isCallsOnly = () => callsGiveMessages(fields.op);
  /** A condition of the study itself: no plot, nothing compared. */
  const isOwn = () => isCond() || isCalls() || isStrat();
  const leftStrategy = () => fields.leftKind === "indicator" && isStrategyId(fields.leftIndicator);
  const leftCalls = () => fields.leftKind === "indicator" && callsOf(fields.leftIndicator) && !draft();
  const leftConds = () => (fields.leftKind === "indicator" ? condsOf(fields.leftIndicator) : []);
  const leftCondition = () => leftConds().find((c) => c.id === fields.leftCond);

  // "in N bars" (1-300): 1 bar on a price, 2 on a study (a compared symbol is read like one) until it is edited.
  const barsMin = () => movingBarsMin(fields.leftKind);
  const barsValue = () => barsCount(fields.bars, barsMin());
  const intervalChoices = createMemo(() => ({
    favorites: favoriteIntervals().filter(isAlertInterval).sort(compareIntervals),
    groups: intervalGroups([chartInterval ?? "", existing?.resolution ?? ""]),
  }));

  const isPct = () => isPercentOperator(fields.op);
  /** Moving Up / Down (%): an amount in N bars, nothing compared. */
  const isMoving = () => isMovingOperator(fields.op);
  /** A channel between two bounds (not a drawing's). */
  const valueBand = () => isBandOperator(fields.op) && fields.rightKind !== "drawing";

  /** Current value of the source: the study's last value, the compared symbol's price, else the price. */
  const sourceValue = (): number | null => {
    if (fields.leftKind === "indicator") {
      const c = studyPlots(fields.leftIndicator)[fields.leftPlot];
      if (!c?.output) return indicatorPlotValue(symbol(), fields.leftIndicator, c?.plot ?? 0);
      // An output the legend does not show: computed as the alert reads it.
      const o = untrack(buildLeft);
      return o.kind === "indicator" ? studyOperandValue(symbol(), o, fields.resolution, existing?.session ?? props.session ?? "RTH") : null;
    }
    if (fields.leftKind === "symbol") return compareOptions_().find((c) => c.symbol === fields.leftSymbol)?.last ?? quoteFor(fields.leftSymbol)?.last ?? null;
    return chartLastPrice(symbol()) ?? quoteFor(symbol())?.last ?? null;
  };
  /** A value written as the source's values are. */
  const valueText = (v: number) => fieldText(alertAmountText(symbol(), buildLeft(), v));
  createEffect(() => {
    const v = sourceValue();
    if (v == null) return;
    if (!fields.valueEdited) setFields("rightValue", untrack(() => valueText(v)));
    if (!fields.boundsEdited) {
      const tick = cachedSymbolSessions(symbol())?.tickAt(v) ?? 0.01;
      setFields("upperValue", untrack(() => valueText(v + tick)));
      setFields("lowerValue", untrack(() => valueText(v)));
    }
  });

  // The drawing chosen as the level sets the conditions: a channel or a
  // rectangle has entering / exiting / inside / outside, a vertical line
  // only "Crossing" (once, so no trigger choice), a position its one fixed
  // condition; a fib tool adds the choice of its level.
  const drawingOption = () => (fields.rightKind === "drawing" ? drawingOptions().find((o) => o.id === fields.rightDrawing) : undefined);
  const band = () => drawingOption()?.band ?? null;
  const fibLevels = () => drawingOption()?.levels ?? [];
  // An anchored VWAP: the five level conditions on one of its lines.
  const vwapPlots = () => drawingOption()?.plots ?? [];
  const fixedOperators = () => drawingOperators(drawingOption());
  // A study without plots (a TPO) has only its conditions.
  const operators = () => (leftStrategy() || (fields.leftKind === "indicator" && studyPlots(fields.leftIndicator).length === 0) ? [] : (fixedOperators() ?? VALUE_OPERATORS));
  const operatorLabel = (o: AlertOperator) =>
    !isBandOperator(o) ? OPERATOR_LABELS[o] : bandOperatorLabel(o, band() === "rectangle" ? "rectangle" : "channel");
  createEffect(() => {
    const list = operators();
    const conds = leftConds();
    const calls = leftCalls();
    // A strategy: one of its conditions.
    if (leftStrategy()) {
      const own = strategyOpsOf(fields.leftIndicator);
      if (!own.includes(untrack(() => fields.op))) setFields("op", own[0]);
      return;
    }
    if (untrack(() => fields.op) === "alert_function" || isStrategyOperator(untrack(() => fields.op))) {
      if (calls) return;
      if (conds.length) {
        setFields("leftCond", conds[0].id);
        setFields("op", "alert_condition");
      } else if (list.length) setFields("op", list[0]);
      return;
    }
    if (untrack(() => fields.op) === "alert_condition") {
      if (conds.some((c) => c.id === untrack(() => fields.leftCond))) return;
      if (conds.length) setFields("leftCond", conds[0].id);
      else if (list.length) setFields("op", list[0]);
      return;
    }
    if (list.includes(untrack(() => fields.op))) return;
    if (calls) setFields("op", "alert_function");
    else if (conds.length) {
      setFields("leftCond", conds[0].id);
      setFields("op", "alert_condition");
    } else if (list.length) setFields("op", list[0]);
  });
  createEffect(() => {
    const lv = fibLevels();
    if (lv.length && !lv.some((l) => l.coeff === untrack(() => fields.rightLevel))) setFields("rightLevel", defaultFibLevel(lv));
  });
  // Fib tool, channel condition: a second level (the lower bound), by
  // default the level after the first one.
  const fibChannel = () => fibLevels().length > 0 && isBandOperator(fields.op);
  createEffect(() => {
    const lv = fibLevels();
    if (!lv.length) return;
    const cur = untrack(() => fields.rightLevel2);
    if (cur != null && lv.some((l) => l.coeff === cur)) return;
    setFields("rightLevel2", defaultFibLevel2(lv, fields.rightLevel));
  });

  const choices = (): ConditionChoices => ({ studies: indicatorOptions(), compares: compareOptions_(), drawings: drawingOptions(), seed: seed(), studyCondition: leftCondition(), fibChannel: fibChannel() });
  const buildLeft = () => form.buildLeft(fields, choices());
  const buildRight = () => form.buildRight(fields, choices());
  const buildRight2 = () => form.buildRight2(fields, choices());
  /** The condition as the fields describe it. */
  const condition = createMemo(() => ({ left: buildLeft(), op: fields.op, right: buildRight(), right2: buildRight2() }));
  /** The Interval row: a condition that reads an interval, unless a drawing
   *  gives the level. Without it the alert keeps the chart's interval. */
  const intervalRow = () => conditionHasIntervalRow(condition());
  const ruleResolution = () => (intervalRow() ? fields.resolution : (seed()?.resolution ?? chartInterval ?? "1"));

  return {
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
    editorContext,
    fields,
    setFields,
    isCond,
    isCalls,
    isStrat,
    isCallsOnly,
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
    band,
    fibLevels,
    vwapPlots,
    fixedOperators,
    operators,
    operatorLabel,
    fibChannel,
    choices,
    buildLeft,
    buildRight,
    buildRight2,
    condition,
    intervalRow,
    ruleResolution,
  };
}
