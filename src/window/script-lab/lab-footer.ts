/*
 * The footer tabs of a Script Lab tab (#444), next to its strategies' reports: Logs (the log.*() messages of the
 * script in the editor), Order log (the orders of the strategy shown), Runs (the strategy runs kept) and Tests (the
 * batch runs, #445).
 */
import { createSignal } from "solid-js";
import { setScriptLogsTarget } from "../oakscript/logs/script-logs";

export const LAB_LOGS_TAB = "lab-logs";
export const LAB_ORDERS_TAB = "lab-orders";
export const LAB_RUNS_TAB = "lab-runs";
export const LAB_TESTS_TAB = "lab-tests";
export const LAB_TABS = [LAB_LOGS_TAB, LAB_ORDERS_TAB, LAB_RUNS_TAB, LAB_TESTS_TAB] as const;
export type LabFooterTab = (typeof LAB_TABS)[number];

const [request, setRequest] = createSignal<{ tab: LabFooterTab } | null>(null);
/** A footer tab asked for (a new object each time, so the same tab asked again opens it again). */
export const labFooterRequest = request;

export function showLabFooter(tab: LabFooterTab): void {
  setRequest({ tab });
}

/** The editor's More menu "Logs" in a Lab tab: the footer's Logs tab, on script `scriptId`. */
export function showLabLogs(scriptId: string): void {
  setScriptLogsTarget({ scriptId });
  showLabFooter(LAB_LOGS_TAB);
}
