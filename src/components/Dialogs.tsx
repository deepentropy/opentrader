/*
 * Prompt dialogs — `showRename` (a name field with the list of existing
 * names), `showConfirm`, `showNotice`, `showAsk` (a question with a
 * field, from a plugin) and `showChoice` (one of a few answers): 480 px wide, #1F1F1F, r6, padding 40,
 * title 20/600, centred in the window, no dimming behind.
 * Used by the drawing / chart / indicator template menus.
 *
 * Imperative API (showRename / showConfirm): call from anywhere; the
 * <DialogHost/> mounted once in App renders the open dialogs, newest on top.
 */
import { For, Show, createMemo, createSignal, onCleanup, onMount, type JSX } from "solid-js";
import { Portal } from "solid-js/web";
import { CheckBox } from "./form";
import { Dialog } from "./Dialog";
import { IconSvg } from "./Icon";

export type ConfirmOptions = {
  /** Title (default "Confirmation"). */
  title?: string;
  /** Title colour: success = green (an offer, something turned on). */
  titleTone?: "success";
  text: string;
  /** Main button (default "Yes"). */
  mainText?: string;
  /** Other button (default "No"); null = no other button (a warning). */
  cancelText?: string | null;
  /** Main button colour: success = #089981 (default), danger = #F23645,
   *  neutral = the light button (Bar Replay "Leave"). */
  intent?: "success" | "danger" | "neutral";
  onConfirm: () => void;
  onCancel?: () => void;
  /** Close button / Escape: this instead of onCancel (default onCancel). */
  onDismiss?: () => void;
  /** "Don't show again" check box under the text (live value + setter). */
  doNotShow?: { label: string; checked: () => boolean; onChange: (v: boolean) => void };
  /** Content under the text (e.g. the order of a "Cancel order" dialog). */
  body?: () => JSX.Element;
};

export type RenameOptions = {
  title: string;
  /** Label above the field. */
  label: string;
  maxLength: number;
  /** Existing names: the field's drop-down list, and the "replace?" check. */
  names: string[];
  /** Confirm text when the typed name already exists (Yes = replace). */
  replaceText: (name: string) => string;
  /** Text the field opens with (selected). */
  initialValue?: string;
  /** Main button text (default "Save"). */
  saveText?: string;
  onSave: (name: string) => void;
};

/** Message with no buttons: icon + title header, text, close button.
 *  A click outside does not close it. */
export type NoticeOptions = {
  title: string;
  text: string;
  /** SVG path data stroked in a 36 x 36 box left of the title. */
  iconPath?: string;
  onClose?: () => void;
};

/** A question with an answer field, or a message alone (no `input`). The text
 *  comes from elsewhere (a plugin) and is shown as given. */
export type AskOptions = {
  title: string;
  text: string;
  /** The answer's field; none: a message with a Close button. */
  input?: "text" | "password" | null;
  /** A picture above the field (data: URL). */
  imageSrc?: string | null;
  /** The answer, or null when the user cancelled or closed. */
  onAnswer: (value: string | null) => void;
};

/** A question answered by one of a few buttons, one under the other, or cancelled. Enter picks the first. */
export type ChoiceOptions = {
  title: string;
  text?: string;
  choices: { label: string; onPick: () => void }[];
};

type Entry =
  | { id: number; kind: "confirm"; opts: ConfirmOptions }
  | { id: number; kind: "rename"; opts: RenameOptions }
  | { id: number; kind: "notice"; opts: NoticeOptions }
  | { id: number; kind: "ask"; opts: AskOptions }
  | { id: number; kind: "choice"; opts: ChoiceOptions };

const [stack, setStack] = createSignal<Entry[]>([]);
let nextId = 1;
const close = (id: number) => setStack((s) => s.filter((e) => e.id !== id));

/** Opens a confirmation; returns a function that closes it without an answer. */
export function showConfirm(opts: ConfirmOptions): () => void {
  const id = nextId++;
  setStack((s) => [...s, { id, kind: "confirm", opts }]);
  return () => close(id);
}

/** Asks before something is deleted for good. */
export function confirmDelete(opts: Pick<ConfirmOptions, "title" | "text" | "mainText" | "onConfirm">): void {
  showConfirm({ mainText: "Delete", cancelText: "Cancel", intent: "danger", ...opts });
}

export function showRename(opts: RenameOptions): void {
  setStack((s) => [...s, { id: nextId++, kind: "rename", opts }]);
}

/** Opens a notice; returns a function that closes it. */
export function showNotice(opts: NoticeOptions): () => void {
  const id = nextId++;
  setStack((s) => [...s, { id, kind: "notice", opts }]);
  return () => {
    if (stack().some((e) => e.id === id)) { close(id); opts.onClose?.(); }
  };
}

/** Opens a question; returns a function that closes it without an answer. */
export function showAsk(opts: AskOptions): () => void {
  const id = nextId++;
  setStack((s) => [...s, { id, kind: "ask", opts }]);
  return () => close(id);
}

/** Opens a choice; returns a function that closes it without an answer. */
export function showChoice(opts: ChoiceOptions): () => void {
  const id = nextId++;
  setStack((s) => [...s, { id, kind: "choice", opts }]);
  return () => close(id);
}

/** Case-insensitive "contains" filter. */
const matches = (typed: string, name: string) => typed === "" || name.toLowerCase().includes(typed.toLowerCase());

function Frame(props: { title: string; onClose: () => void; children: JSX.Element; label: string; iconPath?: string; titleTone?: "success" }) {
  return (
    <Dialog
      look="prompt"
      layerClass="ot-dlg-layer"
      backdrop="block"
      // The host portal holds the stack; Escape / Enter go to the top dialog only (useKeys).
      inline
      onEscape={false}
      class="ot-dlg"
      label={props.label}
      onClose={props.onClose}
      title={
        <>
          <Show when={props.iconPath}>
            <svg class="ot-dlg-title-icon" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 36 36" width="36" height="36" aria-hidden="true">
              <path fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round" d={props.iconPath} />
            </svg>
          </Show>
          <Show when={props.titleTone} fallback={props.title}>
            <span class={`ot-dlg-title-${props.titleTone}`}>{props.title}</span>
          </Show>
        </>
      }
    >
      {props.children}
    </Dialog>
  );
}

function ConfirmDialog(props: { entry: Extract<Entry, { kind: "confirm" }> }) {
  const o = props.entry.opts;
  const cancel = () => { close(props.entry.id); o.onCancel?.(); };
  const dismiss = () => { close(props.entry.id); (o.onDismiss ?? o.onCancel)?.(); };
  const confirm = () => { close(props.entry.id); o.onConfirm(); };
  useKeys(props.entry.id, dismiss, confirm);
  return (
    <Frame title={o.title ?? "Confirmation"} label={o.title ?? "Confirmation"} titleTone={o.titleTone} onClose={dismiss}>
      <Show when={o.text || o.doNotShow || o.body}>
      <div class="ot-dlg-content ot-dlg-text">
        {o.text}
        {o.body?.()}
        <Show when={o.doNotShow}>
          {(d) => (
            <label class="ot-dlg-check" onClick={(e) => { e.preventDefault(); if (!(e.target as HTMLElement).closest(".cp3-checkbox")) d().onChange(!d().checked()); }}>
              <CheckBox checked={d().checked()} onToggle={() => d().onChange(!d().checked())} />
              <span>{d().label}</span>
            </label>
          )}
        </Show>
      </div>
      </Show>
      <div class="ot-dlg-footer">
        <Show when={o.cancelText !== null}>
          <button type="button" class="ot-dlg-btn is-secondary" onClick={cancel}>{o.cancelText ?? "No"}</button>
        </Show>
        <button type="button" class={`ot-dlg-btn is-main is-${o.intent ?? "success"}`} data-name="submit-button" onClick={confirm}>
          {o.mainText ?? "Yes"}
        </button>
      </div>
    </Frame>
  );
}

function RenameDialog(props: { entry: Extract<Entry, { kind: "rename" }> }) {
  const o = props.entry.opts;
  const [value, setValue] = createSignal(o.initialValue ?? "");
  const [listOpen, setListOpen] = createSignal(false);
  let input!: HTMLInputElement;
  const name = () => value().trim();
  const shown = createMemo(() => o.names.filter((n) => matches(value(), n)));
  const cancel = () => close(props.entry.id);
  const save = () => {
    const n = name();
    if (!n) return;
    if (o.names.includes(n)) {
      showConfirm({ text: o.replaceText(n), onConfirm: () => { o.onSave(n); close(props.entry.id); }, onCancel: () => input.focus() });
      return;
    }
    o.onSave(n);
    close(props.entry.id);
  };
  useKeys(props.entry.id, () => (listOpen() ? setListOpen(false) : cancel()), save);
  onMount(() => { input.focus(); input.select(); });
  return (
    <Frame title={o.title} label={o.title} onClose={cancel}>
      <div class="ot-dlg-content">
        <label class="ot-dlg-label" for={`ot-dlg-input-${props.entry.id}`}>{o.label}</label>
        <div class="ot-dlg-field">
          <span class="ot-dlg-input-box">
            <input
              ref={input}
              id={`ot-dlg-input-${props.entry.id}`}
              class="ot-dlg-input"
              type="text"
              maxLength={o.maxLength}
              value={value()}
              spellcheck={false}
              autocomplete="off"
              onInput={(e) => { setValue(e.currentTarget.value); setListOpen(shown().length > 0 && e.currentTarget.value !== ""); }}
            />
            <Show when={o.names.length > 0}>
              <button type="button" class={`ot-dlg-list-btn${listOpen() ? " is-open" : ""}`} aria-label="Show names" tabIndex={-1} onClick={() => { setListOpen(!listOpen()); input.focus(); }}>
                <IconSvg name="ui-caret-down-18" />
              </button>
            </Show>
          </span>
          <Show when={listOpen() && shown().length > 0}>
            <div class="ot-dlg-suggestions" role="listbox">
              <For each={shown()}>
                {(n) => (
                  <div role="option" class="ot-dlg-suggestion" onMouseDown={(e) => e.preventDefault()} onClick={() => { setValue(n); setListOpen(false); input.focus(); }}>
                    {n}
                  </div>
                )}
              </For>
            </div>
          </Show>
        </div>
      </div>
      <div class="ot-dlg-footer">
        <button type="button" class="ot-dlg-btn is-secondary" onClick={cancel}>Cancel</button>
        <button type="button" class="ot-dlg-btn is-main is-neutral" data-name="submit-button" aria-disabled={!name()} disabled={!name()} onClick={save}>
          {o.saveText ?? "Save"}
        </button>
      </div>
    </Frame>
  );
}

function NoticeDialog(props: { entry: Extract<Entry, { kind: "notice" }> }) {
  const o = props.entry.opts;
  const dismiss = () => { close(props.entry.id); o.onClose?.(); };
  useKeys(props.entry.id, dismiss, dismiss);
  return (
    <Frame title={o.title} label={o.title} iconPath={o.iconPath} onClose={dismiss}>
      <div class="ot-dlg-content ot-dlg-text">{o.text}</div>
    </Frame>
  );
}

function AskDialog(props: { entry: Extract<Entry, { kind: "ask" }> }) {
  const o = props.entry.opts;
  const [value, setValue] = createSignal("");
  let input: HTMLInputElement | undefined;
  const cancel = () => { close(props.entry.id); o.onAnswer(null); };
  const submit = () => {
    if (o.input && !value().trim()) return;
    close(props.entry.id);
    o.onAnswer(o.input ? value() : null);
  };
  useKeys(props.entry.id, cancel, submit);
  onMount(() => input?.focus());
  return (
    <Frame title={o.title} label={o.title} onClose={cancel}>
      <div class="ot-dlg-content">
        <div class="ot-dlg-text" data-no-translate>{o.text}</div>
        <Show when={o.imageSrc}>{(src) => <img class="ot-dlg-image" src={src()} alt="" />}</Show>
        <Show when={o.input}>
          {(kind) => (
            <div class="ot-dlg-field">
              <span class="ot-dlg-input-box">
                <input
                  ref={input}
                  class="ot-dlg-input"
                  type={kind()}
                  value={value()}
                  spellcheck={false}
                  autocomplete="off"
                  data-name="ask-input"
                  onInput={(e) => setValue(e.currentTarget.value)}
                />
              </span>
            </div>
          )}
        </Show>
      </div>
      <div class="ot-dlg-footer">
        <Show
          when={o.input}
          fallback={<button type="button" class="ot-dlg-btn is-main is-neutral" data-name="submit-button" data-i18n-sense="action" onClick={cancel}>Close</button>}
        >
          <button type="button" class="ot-dlg-btn is-secondary" onClick={cancel}>Cancel</button>
          <button type="button" class="ot-dlg-btn is-main is-neutral" data-name="submit-button" aria-disabled={!value().trim()} disabled={!value().trim()} onClick={submit}>
            OK
          </button>
        </Show>
      </div>
    </Frame>
  );
}

function ChoiceDialog(props: { entry: Extract<Entry, { kind: "choice" }> }) {
  const o = props.entry.opts;
  const cancel = () => close(props.entry.id);
  const pick = (i: number) => {
    close(props.entry.id);
    o.choices[i]?.onPick();
  };
  useKeys(props.entry.id, cancel, () => pick(0));
  return (
    <Frame title={o.title} label={o.title} onClose={cancel}>
      <div class="ot-dlg-content">
        <Show when={o.text}>
          <div class="ot-dlg-text">{o.text}</div>
        </Show>
        <div class="ot-dlg-choices">
          <For each={o.choices}>
            {(c, i) => (
              <button type="button" class="ot-dlg-btn is-secondary ot-dlg-choice" onClick={() => pick(i())}>
                {c.label}
              </button>
            )}
          </For>
        </div>
      </div>
      <div class="ot-dlg-footer">
        <button type="button" class="ot-dlg-btn is-secondary" onClick={cancel}>Cancel</button>
      </div>
    </Frame>
  );
}

/** Escape / Enter for the TOP dialog only. */
function useKeys(id: number, onEscape: () => void, onEnter: () => void) {
  onMount(() => {
    const onKey = (e: KeyboardEvent) => {
      const s = stack();
      if (!s.length || s[s.length - 1].id !== id) return;
      if (e.key === "Escape") { e.stopPropagation(); e.preventDefault(); onEscape(); }
      else if (e.key === "Enter") { e.stopPropagation(); e.preventDefault(); onEnter(); }
    };
    window.addEventListener("keydown", onKey, true);
    onCleanup(() => window.removeEventListener("keydown", onKey, true));
  });
}

export function DialogHost() {
  return (
    <Portal mount={document.body}>
      <For each={stack()}>
        {(e) =>
          e.kind === "confirm" ? (
            <ConfirmDialog entry={e} />
          ) : e.kind === "rename" ? (
            <RenameDialog entry={e} />
          ) : e.kind === "ask" ? (
            <AskDialog entry={e} />
          ) : e.kind === "choice" ? (
            <ChoiceDialog entry={e} />
          ) : (
            <NoticeDialog entry={e} />
          )
        }
      </For>
    </Portal>
  );
}
