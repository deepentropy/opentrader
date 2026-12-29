/*
 * The shown script and its runs: on the chart or not (Add to chart / Remove from chart), compiled after each save,
 * Profiler mode (#312), the "Heavy script." warning (#325) and why its live updates recalculate every bar.
 *
 * Made once while the panel is set up, after the session: its effects and listeners are the panel's, in this order.
 */
import { createEffect, createMemo, createSignal, on, onCleanup, type Accessor } from "solid-js";
import { showConfirm } from "../../../components/Dialogs";
import { onAppEvent } from "../../../data/app-events";
import * as scripts from "../../../data/oakscript-store";
import { typeIdOf } from "../../../data/studies/study-id";
import { translateWith } from "../../../i18n/translator";
import {
  notifyUserStrategyCompiled,
  STRATEGY_UPDATED_EVENT,
  userStrategyFullRunReason,
  userStrategyId,
} from "../../chart/indicators/strategy-entries";
import {
  notifyScriptCompiled,
  OAKSCRIPT_UPDATED_EVENT,
  userIndicatorId,
  userScriptFullRunReason,
} from "../../chart/indicators/user-scripts";
import { getOakEngine, OakEngineError, type OakCalculation } from "../engine";
import type { OakProfile } from "../engine-types";
import { closeWarning, isHeavy, wasClosed } from "../heavy-script";
import type { ScriptLog } from "./script-console";
import type { ScriptSession } from "./script-session";

// Console lines written as they are (the page finds their translation by these texts); named as texts so the
// catalog lists them.
const compilingText = "Compiling...";
const profilerHintText = "Profiler mode: add the script to a chart to see the times of its lines.";

export type ScriptRun = ReturnType<typeof createScriptRun>;

export function createScriptRun(
  props: {
    /** Active pane's indicator ids. */
    indicators: string[];
    onToggleIndicator: (id: string) => void;
    onAddIndicator: (id: string) => void;
    onScriptChange?: (change: { kind: "compiled"; scriptId: string; source: string } | { kind: "renamed"; scriptId: string }) => void;
  },
  deps: Pick<ScriptSession, "currentScript" | "builtin" | "isStrategy" | "setIsStrategy" | "startedOnBuiltin"> & {
    log: ScriptLog;
    /** Out of its chart: no profiler to point to. */
    detached: Accessor<boolean>;
    /** A read-only script asked to be profiled: its copy can be (script-flows.ts, made after the runs). */
    copyBuiltinQuick: () => void;
  },
) {
  const { currentScript, builtin, isStrategy, setIsStrategy, log, detached, copyBuiltinQuick } = deps;

  // Shared with the chart layer — a script compiled here is hot for chart runs.
  const engine = getOakEngine();
  const chartIdsOf = (scriptId: string) => [userIndicatorId(scriptId), userStrategyId(scriptId)];
  /** The type id this script is on the chart with (any instance), if any. */
  const idOnChart = () => chartIdsOf(currentScript().id).find((id) => props.indicators.some((x) => typeIdOf(x) === id));
  const onChart = () => idOnChart() !== undefined;
  function toggleOnChart(): void {
    // A built-in: "Add to chart" adds the built-in study (one more instance), as the reference does.
    const b = builtin();
    if (b) {
      props.onAddIndicator(b.typeId);
      log("info", translateWith("\"{0}\" added to chart.", b.name));
      return;
    }
    const id = currentScript().id;
    props.onToggleIndicator(idOnChart() ?? (isStrategy() ? userStrategyId(id) : userIndicatorId(id)));
  }

  // ── Profiler mode (#312) ─────────────────────────────────────────────────
  // On for the editor; the shown stored script is the one compiled with the timers, its runs' profile is shown.
  const [profiler, setProfiler] = createSignal(false);
  const [profile, setProfile] = createSignal<OakProfile | null>(null);
  const [revealSlowest, setRevealSlowest] = createSignal(0);
  let profiledId: string | null = null;
  onCleanup(
    engine.onProfile((scriptId, p) => {
      if (profiler() && !builtin() && scriptId === currentScript().id) setProfile(p);
    }),
  );
  /** Script `id` (null: none) is the one compiled with the timers; the one before is compiled without them again. */
  function applyProfiler(id: string | null): void {
    if (profiledId === id) return;
    const before = profiledId;
    profiledId = id;
    if (id) engine.setProfiled(id, true);
    if (before) {
      engine.setProfiled(before, false);
      const s = scripts.loadScript(before);
      if (s) {
        void engine.compile(before, s.source).then(
          (meta) => {
            notifyScriptCompiled(before, meta);
            notifyUserStrategyCompiled(before, meta);
          },
          () => {},
        );
      }
    }
  }
  function toggleProfiler(): void {
    if (builtin()) {
      showConfirm({
        title: "Read-only script",
        text: "A read-only script cannot be profiled. Make a copy of it to profile it.",
        mainText: "Make a copy",
        cancelText: null,
        onConfirm: copyBuiltinQuick,
      });
      return;
    }
    const on = !profiler();
    setProfiler(on);
    setProfile(null);
    if (on) setRevealSlowest((n) => n + 1);
    const s = currentScript();
    if (!on) applyProfiler(null);
    else void compileScript(s.id, scripts.loadScript(s.id)?.source ?? s.source);
    if (on && !onChart()) log("info", profilerHintText);
  }
  // Another script shown: its own profile comes with its runs.
  createEffect(on(() => currentScript().id, () => setProfile(null), { defer: true }));

  // ── Heavy script warning (#325) ──────────────────────────────────────────
  // The last whole calculation of the shown script's study on a chart; the warning shows while it took close to the
  // limit, unless closed for that script less than a day ago (`closedTick` re-reads that after a close).
  const [calculation, setCalculation] = createSignal<OakCalculation | undefined>();
  const [closedTick, setClosedTick] = createSignal(0);
  createEffect(on(() => currentScript().id, (id) => setCalculation(engine.calculation(id))));
  onCleanup(
    engine.onCalculation((scriptId, c) => {
      if (scriptId === currentScript().id) setCalculation(c);
    }),
  );
  const heavy = () => {
    closedTick();
    const c = calculation();
    // Out of its chart there is no profiler to point to (as the reference's).
    return !detached() && !builtin() && isHeavy(c) && !wasClosed(currentScript().id) ? c : undefined;
  };
  function closeHeavyWarning(): void {
    closeWarning(currentScript().id);
    setClosedTick((n) => n + 1);
  }
  /** The warning's "the profiler." link: Profiler mode on, the warning closed (nothing while the mode is on). */
  function profileHeavyScript(): void {
    if (profiler()) return;
    toggleProfiler();
    closeHeavyWarning();
  }

  async function compileScript(scriptId: string, source: string): Promise<void> {
    const name = scripts.loadScript(scriptId)?.name ?? "script";
    // The shown script compiles with the timers in profiler mode (a script switch moves them).
    if (scriptId === currentScript().id && !builtin()) applyProfiler(profiler() ? scriptId : null);
    log("info", compilingText);
    try {
      const meta = await engine.compile(scriptId, source);
      // Persist the compiled shape and redraw the study on any chart using it.
      notifyScriptCompiled(scriptId, meta);
      notifyUserStrategyCompiled(scriptId, meta);
      // Not a source overtaken by a newer one: the chart window would run it.
      if (engine.runsSource(scriptId, source)) props.onScriptChange?.({ kind: "compiled", scriptId, source });
      if (scriptId === currentScript().id) setIsStrategy(!!meta.strategy);
      log("info", translateWith("\"{0}\" compiled.", name));
    } catch (err) {
      if (err instanceof OakEngineError) {
        const { line, col } = err.detail;
        log("error", err.detail.message, line !== undefined ? { line, col: col ?? 1 } : undefined);
      } else {
        log("error", String(err));
      }
    }
  }

  // Why the shown script, on a chart, calculates every bar on each live update instead of the newest bars only (the
  // runtime names what it cannot resume): shown in the status bar and logged once per reason.
  const [fullRun, setFullRun] = createSignal<string | null>(null);
  function readFullRun(): void {
    const id = currentScript().id;
    const reason = builtin() ? null : (userScriptFullRunReason(id) ?? userStrategyFullRunReason(id));
    if (reason === fullRun()) return;
    setFullRun(reason);
    if (reason) log("info", translateWith("Live updates recalculate every bar: {0}.", reason));
  }
  onCleanup(onAppEvent(OAKSCRIPT_UPDATED_EVENT, readFullRun));
  onCleanup(onAppEvent(STRATEGY_UPDATED_EVENT, readFullRun));
  createEffect(on(() => [currentScript().id, builtin()], readFullRun));

  // Opening a script (including the initial one) logs + compiles it. When the
  // editor opens on a built-in, the held stored script is not "opened".
  let holding = deps.startedOnBuiltin;
  // On the id itself: a rename or save gives the same script as a new object, which is not an opening.
  const currentId = createMemo(() => currentScript().id);
  createEffect(
    on(
      currentId,
      (id) => {
        if (holding) {
          holding = false;
          return;
        }
        const s = scripts.loadScript(id);
        if (!s) return;
        log("info", translateWith("\"{0}\" opened", s.name));
        void compileScript(id, s.source);
      },
    ),
  );

  return {
    onChart,
    toggleOnChart,
    profiler,
    profile,
    setProfile,
    revealSlowest,
    applyProfiler,
    toggleProfiler,
    heavy,
    closeHeavyWarning,
    profileHeavyScript,
    compileScript,
    fullRun,
  };
}
