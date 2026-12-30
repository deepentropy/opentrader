import { translate, translateWith } from "../../i18n/translator";
import { listText } from "../../i18n/format";
/*
 * AlertDialog — create or edit a single alert rule.
 *
 * A real, condition-based alert (the per-symbol counterpart to the watchlist's
 * list-level AddAlertDialog). A (left · operator · right) condition over
 * price / drawing / indicator operands, plus trigger, expiration, message and
 * notifications. Saving writes to alert-store; the engine evaluates it live.
 *
 * Layout: 480 px, header "Create alert on <symbol>" (the symbol is a button
 * that turns into a field), the Condition block (label column 131 px, 34 px
 * controls stacked 8 px apart), a divider, then Trigger / Expiration /
 * Message / Notifications as one text row each. Trigger and Expiration open
 * a menu; Message and Notifications open their own view (back arrow, Cancel
 * / Apply). Footer: Cancel and Create.
 *
 * Opened from the header "Create alert" button and the chart context menu
 * (prefilled with the clicked symbol + price), or with an `editId` to edit.
 */
import { track } from "../../data/analytics";
import { For, Show, batch, createMemo, createSignal, onCleanup, onMount } from "solid-js";
import { Portal } from "solid-js/web";
import { alertStore, alertWebhook, setAlertWebhook, type AlertCondition, type AlertFrequency } from "../../data/alert-store";
import { alertDeleteName, confirmDeleteAlert } from "./confirm-delete-alert";
import { fixedFrequency, savedConditions, sharedBarInterval } from "../../data/alert-operands";
import {
  OPERATOR_LABELS,
  bandOperatorLabel,
  isBandOperator,
  defaultAlertMessage,
  alertIntervalText,
  MAX_CONDITIONS,
  blocksMoreConditions,
  ruleConditions,
} from "../../data/alert-condition";
import { appendPlaceholder, placeholderGroups } from "../../data/alert-placeholders";
import { messageOutputs } from "../../data/alert-outputs";
import { getIndicatorEntry } from "../chart/indicators/registry";
import { isFullSymbol, toFullSymbol } from "../../data/datafeed";
import { ensureNotificationPermission } from "../../data/alert-delivery";
import { attachDialogSize } from "./dialog-size";
import { createDialogKeys } from "../../components/Dialog";
import * as form from "./alert-form";
import { readsStudy } from "./alert-form";
import {
  FREQUENCIES,
  STUDY_FREQUENCIES,
  conditionFields,
  createMessageState,
  createNotificationsState,
  createSettingsState,
  expiryTime,
  frequencyOptions,
  shortDateTime,
  toLocalInput,
  type ExpiryKey,
} from "./alert-dialog-state";
import { tickerOf } from "../../data/symbol-name";
import { IconSvg } from "../../components/Icon";
import { Button } from "../../components/Button";
import { Tooltip } from "../../components/Tooltip";
import type { AlertDialogProps, ConditionDraft } from "./alert-dialog/context";
import { AdMenu, AdPlaceholders, type MenuOption } from "./alert-dialog/menus";
import { arrow } from "./alert-dialog/icons";
import { createConditionModel } from "./alert-dialog/condition-model";
import { conditionEditor } from "./alert-dialog/condition-editor";
import { notificationsPage } from "./alert-dialog/notifications-page";

/** The web version (alerts checked by the browser tab). */
const WEB_BUILD = import.meta.env.MODE === "web";

export function AlertDialog(props: AlertDialogProps) {
  const existing = props.editId ? alertStore.rule(props.editId) : undefined;

  const [symbol, setSymbol] = createSignal((existing?.symbol ?? props.symbol ?? "").toUpperCase());

  // ── Conditions ── One condition is edited in place (the editor below). A multi-condition alert lists its
  // conditions (two or more) in `conds`; the "Add condition" / "Edit condition" view edits one of them in the
  // editor and writes it back. `seed`: the condition the editor started from (its operands keep their saved inputs
  // and labels).
  const [conds, setConds] = createSignal<AlertCondition[]>(existing?.and?.length ? ruleConditions(existing) : []);
  const multi = () => conds().length >= 2;
  const [seed, setSeed] = createSignal<AlertCondition | undefined>(existing ? ruleConditions(existing)[0] : undefined);
  const [draft, setDraft] = createSignal<ConditionDraft | null>(null);

  // ── Condition editor ── Its choices, its fields and what they give are made here once (alert-dialog/
  // condition-model); conditionEditor(model) shows its rows, in the main view and in the condition view.
  const model = createConditionModel({ props, existing, symbol, conds, seed, draft });
  const { fields, setFields, editorContext, isCalls, isStrat, isCallsOnly, leftStrategy, leftCalls, barsValue, isMoving, band, choices, buildLeft, buildRight, buildRight2, condition, ruleResolution } = model;

  // Trigger and expiration, the message and the notifications (each view edits a copy, written back on Apply).
  const settings = createSettingsState(existing);
  const msg = createMessageState(existing);
  // The webhook is kept per rule by the alert store (deleting the alert deletes it).
  const notify = createNotificationsState(existing, existing ? alertWebhook(existing.id) : null);
  const expiryOptions = (): MenuOption[] => [
    { value: "open", label: "Open-ended", right: "Won't expire" },
    { value: "eod", label: "End of day", right: shortDateTime(expiryTime("eod", null)!) },
    { value: "1w", label: "1 week", right: shortDateTime(expiryTime("1w", null)!) },
    { value: "1m", label: "1 month", right: shortDateTime(expiryTime("1m", null)!) },
    { value: "custom", label: "Custom date", right: settings.customExpiry() != null ? shortDateTime(settings.customExpiry()!) : "" },
  ];

  // Which view of the dialog shows.
  const [view, setView] = createSignal<"main" | "message" | "notifications" | "condition">("main");
  const [symbolEdit, setSymbolEdit] = createSignal(!((existing?.symbol ?? props.symbol ?? "").trim()));

  /** Default message: the condition as it is set ("AZO Crossing 150"), or
   *  the message a study's condition declares. An alert keeps no message of
   *  its own while its message is this one, so it follows the condition. */
  const preview = createMemo(() =>
    multi()
      ? defaultAlertMessage({ symbol: symbol(), ...conds()[0], and: conds().slice(1) })
      : defaultAlertMessage({ symbol: symbol(), resolution: ruleResolution(), ...condition(), bars: barsValue() }),
  );

  /** The condition in the editor can be saved. */
  const conditionValid = createMemo(() => form.conditionValid(fields, choices(), { strategy: leftStrategy(), calls: leftCalls() }));
  const canSave = createMemo(() => !!symbol().trim() && notify.webhookValid() && (multi() || conditionValid()));

  /** The condition in the editor. */
  function snapshot(): AlertCondition {
    return form.conditionOf(fields, choices(), barsValue(), ruleResolution());
  }

  /** Put condition `c` in the editor (null: a new one, the price crossing its current value). */
  function reseed(c: AlertCondition | null) {
    batch(() => {
      setSeed(c ?? undefined);
      setFields(conditionFields(c, editorContext));
    });
  }

  /** "Add condition": the condition in the editor joins the list, a new one opens in the condition view. */
  function addCondition() {
    const list = multi() ? conds() : [snapshot()];
    setConds(list);
    setDraft({ index: list.length, saved: null });
    reseed(null);
    setView("condition");
  }
  /** A condition row: its condition opens in the condition view. */
  function editCondition(i: number) {
    const c = conds()[i];
    if (!c) return;
    setDraft({ index: i, saved: c });
    reseed(c);
    setView("condition");
  }
  /** Add / Apply: the condition in the editor takes its place in the list. */
  function applyDraft() {
    const d = draft();
    if (!d || !conditionValid()) return;
    const list = [...conds()];
    list[d.index] = snapshot();
    setConds(list);
    setDraft(null);
    setView("main");
  }
  /** Cancel / Back on a new condition: the list as it was; one condition left is edited in place again. */
  function abortDraft() {
    setDraft(null);
    setView("main");
    if (conds().length === 1) {
      reseed(conds()[0]);
      setConds([]);
    }
  }
  /** Delete condition `i` (its row, or the condition view of an edited one). */
  function removeCondition(i: number) {
    const list = conds().filter((_, k) => k !== i);
    setDraft(null);
    setView("main");
    if (list.length === 1) {
      reseed(list[0]);
      setConds([]);
    } else setConds(list);
  }
  /** Why "Add condition" cannot add one (reference rules): the limit (the row is hidden), a strategy or a
   *  script's alert() calls as the first condition, a long / short position. */
  const addConditionBlock = (): "limit" | "strategy" | "position" | null => {
    const count = multi() ? conds().length : 1;
    if (count >= MAX_CONDITIONS) return "limit";
    const first = multi() ? conds()[0] : { op: fields.op, right: condition().right };
    return blocksMoreConditions(first);
  };

  function save() {
    if (!canSave()) return;
    const typed = symbol().trim().toUpperCase();
    // Several conditions: the first in the rule's own fields, the others in `and`. A condition read on every
    // update takes the interval the others read on bars, so the per-bar triggers count those bars.
    const list = multi() ? savedConditions(conds()) : [];
    const [first, ...others] = list;
    const n = notify.values();
    const rule = {
      symbol: typed,
      resolution: first ? first.resolution : ruleResolution(),
      session: existing ? existing.session : props.session,
      left: first ? first.left : buildLeft(),
      op: first ? first.op : fields.op,
      right: first ? first.right : buildRight(),
      right2: first ? first.right2 : buildRight2(),
      bars: first ? first.bars : isMoving() ? barsValue() : undefined,
      and: others.length ? others : undefined,
      // alert() calls: each call's frequency and message; order fills: every fill.
      frequency: fixedFrequency(fields.op, band()) ?? settings.frequency(),
      ...msg.saved(preview(), isCallsOnly()),
      sound: n.sound,
      soundDuration: n.sound ? n.soundDuration : 0,
      popup: n.popup,
      toast: n.toast,
      schedule: n.schedule ?? undefined,
      expiresAt: settings.expiresAt(),
    };

    if (n.popup) ensureNotificationPermission();

    const webhook = n.webhookOn ? n.webhookUrl : null;
    const commit = (sym: string) => {
      const r = { ...rule, symbol: sym };
      let id: string;
      if (existing) {
        alertStore.update(existing.id, { ...r, enabled: true });
        id = existing.id;
      } else {
        id = alertStore.add(r);
        track("alert_created");
      }
      setAlertWebhook(id, webhook);
    };
    // A typed bare ticker gets its primary listing (rules are keyed by the
    // full name); if the lookup fails it is kept and migrated on a later start.
    if (isFullSymbol(typed)) commit(typed);
    else void toFullSymbol(typed).then(commit, () => commit(typed));
    props.onClose();
  }

  createDialogKeys({
    target: "document",
    onEscape: () => props.onClose(),
    onEnter: (e) => {
      // "Save changes in the Edit alert dialog" = Ctrl+Enter (bound for the
      // Edit dialog only).
      if (!existing || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return false;
      e.preventDefault();
      save();
    },
  });

  // ── View helpers ──────────────────────────────────────────────────────────
  const usesIndicator = () => readsStudy(fields);
  const triggerOptions = (): MenuOption[] => {
    // Several conditions (reference rules): the per-bar triggers when the conditions that read bars share one
    // interval; else "Once only" and "Every time".
    if (multi()) return frequencyOptions(sharedBarInterval(conds()) ? STUDY_FREQUENCIES : FREQUENCIES, settings.frequency());
    // A position: "Once only", read-only (each level it hits fires; its stop or profit level ends the alert).
    if (band() === "position") return FREQUENCIES.filter((f) => f.key === "only_once").map((f) => ({ value: f.key, label: f.label, desc: f.desc }));
    return frequencyOptions(usesIndicator() ? STUDY_FREQUENCIES : FREQUENCIES, settings.frequency());
  };
  /** The Notifications row: what notifies, "Scheduled: …" with a schedule other than 24/7, else "None". */
  const notificationsText = () => {
    const n = notify.values();
    // Each word translated here: the row shows them joined (data-no-translate).
    const words = [n.popup && translate("Notification"), n.toast && translate("Toasts"), n.webhookOn && translate("Webhook"), n.sound && translate("Sound")];
    const on = listText(words.filter((w): w is string => !!w));
    if (!on) return translate("None");
    return n.schedule ? translateWith("Scheduled: {0}", on) : on;
  };
  const openMessage = () => {
    msg.open(preview(), isCallsOnly());
    setView("message");
  };
  /** Placeholder menu: the plots of the source when it is a study. */
  const placeholderMenu = () =>
    placeholderGroups(
      fields.leftKind === "indicator" && !leftStrategy() ? messageOutputs(getIndicatorEntry(fields.leftIndicator)) : null,
      leftStrategy() ? "strategy" : band() === "position" ? "position" : undefined,
    );
  const openNotifications = () => {
    notify.open();
    setView("notifications");
  };
  /** Hint of "Add condition" after a strategy or a script's alert() calls (reference text). */
  const MULTI_CONDITION_STRATEGY_HINT = "Multi-condition alerts don't support strategies and scripts with alert() function";
  // A bin, a plus, a question mark in a circle (one node per use).
  const trashIcon = () => (
    <IconSvg name="ui-trash-18" />
  );
  const plusIcon = () => (
    <IconSvg name="ui-plus-18" />
  );
  const hintIcon = () => (
    <IconSvg name="ui-question-18" />
  );
  const closeIcon = (
    <IconSvg name="ui-x-18-16" />
  );
  /** A condition as its row reads ("AAPL Crossing 250.00"). */
  const conditionText = (c: AlertCondition) => defaultAlertMessage({ symbol: symbol(), ...c });
  /** Its row: the operator in the condition colour. */
  const conditionTokens = (c: AlertCondition) => {
    const text = conditionText(c);
    const label = isBandOperator(c.op)
      ? bandOperatorLabel(c.op, c.right.kind === "drawing" && c.right.band === "rectangle" ? "rectangle" : "channel")
      : OPERATOR_LABELS[c.op];
    const at = label ? text.indexOf(label) : -1;
    if (at < 0) return text;
    return (
      <>
        {text.slice(0, at)}
        <span class="ad-cond-op">{label}</span>
        {text.slice(at + label.length)}
      </>
    );
  };

  const subHeader = (title: string) => (
    <header class="ad-header" data-dialog-title>
      <button type="button" class="ad-icon-btn" data-name="back" aria-label="Back" onClick={() => setView("main")}>
        {arrow("ui-caret-left-18", true)}
      </button>
      <span class="ad-title">{title}</span>
      <span class="ad-spacer" />
      <button type="button" class="ad-icon-btn" data-name="close" aria-label="Close" onClick={() => props.onClose()}>
        {closeIcon}
      </button>
    </header>
  );

  return (
    <Portal mount={document.body}>
      <div class="ad-backdrop" role="presentation" onMouseDown={() => props.onClose()}>
        <div class="ad" classList={{ "ad--message": view() === "message", "ad--condition": view() === "condition" }} role="dialog" aria-label={existing ? "Edit alert" : "Create alert"} ref={(el) => onMount(() => onCleanup(attachDialogSize(el)))} onMouseDown={(e) => e.stopPropagation()}>
          {/* ── Main view ── */}
          <Show when={view() === "main"}>
            <header class="ad-header" data-dialog-title>
              <span class="ad-title">{existing ? "Edit alert on" : "Create alert on"}</span>
              <Show
                when={!symbolEdit()}
                fallback={
                  <input
                    class="ad-input ad-symbol-input"
                    type="text"
                    aria-label="Symbol"
                    value={symbol()}
                    placeholder="Symbol"
                    spellcheck={false}
                    ref={(el) => queueMicrotask(() => { if (symbol()) el.select(); el.focus(); })}
                    onInput={(e) => setSymbol(e.currentTarget.value.toUpperCase())}
                    onKeyDown={(e) => { if (e.key === "Enter" && symbol().trim()) setSymbolEdit(false); }}
                    onBlur={() => { if (symbol().trim()) setSymbolEdit(false); }}
                  />
                }
              >
                <button type="button" class="ad-symbol-btn" data-name="symbols-button" onClick={() => setSymbolEdit(true)}>
                  {/* A level from a drawing: the drawing's chart sets the interval, shown with the symbol. */}
                  <span class="ad-symbol-text">
                    {tickerOf(symbol())}
                    {condition().right.kind === "drawing" ? `, ${alertIntervalText(ruleResolution(), true)}` : ""}
                  </span>
                  {arrow("ui-caret-down-18-s")}
                </button>
              </Show>
              <span class="ad-spacer" />
              <button type="button" class="ad-icon-btn" data-name="close" aria-label="Close" onClick={() => props.onClose()}>
                {closeIcon}
              </button>
            </header>

            <div class="ad-body">
              <Show when={multi()} fallback={conditionEditor(model)}>
                <div class="ad-row ad-row--top">
                  <span class="ad-label">Condition</span>
                  <div class="ad-conds">
                    <For each={conds()}>
                      {(c, k) => (
                        <>
                          <Show when={k() > 0}>
                            <div class="ad-and">AND</div>
                          </Show>
                          <div class="ad-cond">
                            <button type="button" class="ad-cond-edit" data-name="edit-condition-button" title={conditionText(c)} onClick={() => editCondition(k())}>
                              {conditionTokens(c)}
                            </button>
                            <Tooltip text="Delete condition" side="bottom">
                              <button type="button" class="ad-cond-delete" data-name="delete-condition-button" aria-label="Delete condition" onClick={() => removeCondition(k())}>
                                {trashIcon()}
                              </button>
                            </Tooltip>
                          </div>
                        </>
                      )}
                    </For>
                  </div>
                </div>
              </Show>
              {/* Add condition: hidden at the limit, unavailable after a strategy, a script's alert() calls or a position. */}
              <Show when={addConditionBlock() !== "limit"}>
                <div class="ad-add-cond">
                  <button type="button" class="ad-add-cond-btn" data-name="add-condition-button" disabled={addConditionBlock() !== null} onClick={addCondition}>
                    {plusIcon()}
                    <span>Add condition</span>
                  </button>
                  <Show when={addConditionBlock() === "strategy"}>
                    <Tooltip text={MULTI_CONDITION_STRATEGY_HINT} side="bottom">
                      <span class="ad-add-cond-hint" role="img" aria-label={MULTI_CONDITION_STRATEGY_HINT}>
                        {hintIcon()}
                      </span>
                    </Tooltip>
                  </Show>
                </div>
              </Show>

              <div class="ad-divider" />

              {/* A vertical line is crossed once: no trigger choice; alert() calls say how often they fire. */}
              <Show when={band() !== "time" && !isCalls() && !isStrat()}>
                <div class="ad-row ad-row--text">
                  <span class="ad-label">Trigger</span>
                  <AdMenu variant="inline" label="Trigger" value={band() === "position" ? "only_once" : settings.frequency()} options={triggerOptions()} lockSingle={band() === "position"} onPick={(v) => settings.setFrequency(v as AlertFrequency)} />
                </div>
              </Show>
              <div class="ad-row ad-row--text">
                <span class="ad-label">Expiration</span>
                <AdMenu variant="inline" label="Expiration" value={settings.expiry()} options={expiryOptions()} onPick={(v) => settings.pickExpiry(v as ExpiryKey)} />
                <Show when={settings.expiry() === "custom"}>
                  <input
                    class="ad-input ad-date"
                    type="datetime-local"
                    aria-label="Expiration date"
                    value={settings.customExpiry() != null ? toLocalInput(settings.customExpiry()!) : ""}
                    onChange={(e) => { const t = Date.parse(e.currentTarget.value); settings.setCustomExpiry(Number.isFinite(t) ? t : null); }}
                  />
                </Show>
              </div>
              <div class="ad-row ad-row--text">
                <span class="ad-label">Message</span>
                <button type="button" class="ad-link" data-name="alert-message-button" onClick={openMessage}>
                  <span class="ad-link-text">{isCallsOnly() ? msg.values().name || preview() : <>{msg.values().name ? <span data-no-translate>{`${msg.values().name}: `}</span> : ""}{msg.values().message || preview()}</>}</span>
                  {arrow("ui-caret-right-18-s", true)}
                </button>
              </div>
              <div class="ad-row ad-row--text">
                <span class="ad-label">Notifications</span>
                <button type="button" class="ad-link" data-name="alert-notifications-button" onClick={openNotifications}>
                  <span class="ad-link-text" data-no-translate>{notificationsText()}</span>
                  {arrow("ui-caret-right-18-s", true)}
                </button>
              </div>
            </div>
            {/* Web version: alerts are checked by this browser tab (no server
                side alert engine for visitors). */}
            <Show when={WEB_BUILD}>
              <div class="ad-web-note" role="note">
                Alerts run in this browser tab: they trigger only while the tab is open, and webhooks are sent by the browser. The desktop app keeps checking them in the background.
              </div>
            </Show>

            <footer class="ad-footer">
              <Show when={existing}>
                <Button
                  class="ad-delete"
                  onClick={() =>
                    confirmDeleteAlert(alertDeleteName(existing!), () => {
                      alertStore.remove(existing!.id);
                      props.onClose();
                    })
                  }
                >
                  Delete
                </Button>
              </Show>
              <span class="ad-spacer" />
              <Button data-name="cancel" onClick={() => props.onClose()}>Cancel</Button>
              <Button tone="primary" data-name="submit" aria-disabled={!canSave()} disabled={!canSave()} onClick={save}>
                {existing ? "Save" : "Create"}
              </Button>
            </footer>
          </Show>

          {/* ── Add / Edit condition ── */}
          <Show when={view() === "condition"}>
            <header class="ad-header" data-dialog-title>
              {/* Back keeps an edited condition, drops a new one. */}
              <button type="button" class="ad-icon-btn" data-name="back" aria-label="Back" onClick={() => (draft()?.saved ? applyDraft() : abortDraft())}>
                {arrow("ui-caret-left-18", true)}
              </button>
              <span class="ad-title">{draft()?.saved ? "Edit condition" : "Add condition"}</span>
              <span class="ad-spacer" />
              <button type="button" class="ad-icon-btn" data-name="close" aria-label="Close" onClick={() => props.onClose()}>
                {closeIcon}
              </button>
            </header>
            <div class="ad-body">{conditionEditor(model)}</div>
            <footer class="ad-footer">
              <Show when={draft()?.saved}>
                <Tooltip text="Delete condition" side="top">
                  <button type="button" class="ad-icon-btn ad-cond-remove" data-name="delete-condition" aria-label="Delete condition" onClick={() => removeCondition(draft()!.index)}>
                    {trashIcon()}
                  </button>
                </Tooltip>
              </Show>
              <span class="ad-spacer" />
              <Button data-name="cancel" onClick={abortDraft}>Cancel</Button>
              <Button tone="primary" data-name="submit" aria-disabled={!conditionValid()} disabled={!conditionValid()} onClick={applyDraft}>
                {draft()?.saved ? "Apply" : "Add"}
              </Button>
            </footer>
          </Show>

          {/* ── Edit message ── */}
          <Show when={view() === "message"}>
            {subHeader("Edit message")}
            <div class="ad-body">
              <label class="ad-field">
                <span class="ad-label">Alert name</span>
                <input class="ad-input" type="text" value={msg.draft().name} onInput={(e) => msg.edit({ name: e.currentTarget.value })} />
              </label>
              <Show when={!isCallsOnly()}>
              <div class="ad-field">
                <label class="ad-label" for="alert-message">Message</label>
                <textarea id="alert-message" class="ad-input ad-textarea" data-name="alert-message-textarea" value={msg.draft().message} onInput={(e) => msg.edit({ message: e.currentTarget.value })} />
                <div class="ad-message-buttons">
                  <AdPlaceholders groups={placeholderMenu()} onPick={(v) => msg.edit({ message: appendPlaceholder(msg.draft().message, v) })} />
                  <Show when={msg.draft().message !== preview()}>
                    <Tooltip text="Reset to default" side="bottom">
                      <button type="button" class="ad-small-btn" data-name="alert-message-reset-button" aria-label="Reset to default" onClick={() => msg.edit({ message: preview() })}>
                        <IconSvg name="ui-reset-18" />
                      </button>
                    </Tooltip>
                  </Show>
                </div>
              </div>
              </Show>
            </div>
            <footer class="ad-footer">
              <span class="ad-spacer" />
              <Button onClick={() => setView("main")}>Cancel</Button>
              <Button
                tone="primary"
                onClick={() => {
                  msg.apply(preview(), isCallsOnly());
                  setView("main");
                }}
              >
                Apply
              </Button>
            </footer>
          </Show>

          {/* ── Notifications ── */}
          <Show when={view() === "notifications"}>
            {subHeader("Notifications")}
            {notificationsPage({ notify, setView })}
          </Show>
        </div>
      </div>
    </Portal>
  );
}
