/*
 * What the alert dialog and its parts (alert-dialog/*) share by type: the dialog's props and the condition its
 * "Add condition" / "Edit condition" view edits.
 */
import type { AlertCondition } from "../../../data/alert-store";
import type { SessionId } from "../../../data/session/symbol-sessions";

/** What the alert dialog is opened with. */
export type AlertDialogProps = {
  /** When set, edit this existing rule instead of creating one. */
  editId?: string;
  /** Prefill symbol (full name "EXCHANGE:TICKER") for new rules. */
  symbol?: string;
  /** Prefill the right-hand value (e.g. the clicked chart price). */
  price?: number;
  /** New alert on a study (chart menu in a study pane): the left operand. */
  indicatorId?: string;
  /** New alert on a compared symbol (its full name): the left operand. */
  compareSymbol?: string;
  /** New alert on a drawing (its "Add alert" button): the right operand. */
  drawingId?: string;
  /** Chart interval to stamp onto the rule as its resolution. */
  interval: string;
  /** Session of the chart (regular or extended hours), kept on a new alert. */
  session?: SessionId;
  onClose: () => void;
};

/** The condition view: the index it edits and the condition before (null: a new one). */
export type ConditionDraft = { index: number; saved: AlertCondition | null };
