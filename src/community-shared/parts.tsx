/*
 * Pieces shared by the app's Community panel and the community website: ages,
 * the post's type and an idea's levels and state, the rendered text, the
 * report, reason and ban forms, the sign-in box.
 */
import { For, Show, createRenderEffect, createSignal, untrack } from "solid-js";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Icon } from "../components/Icon";
import { codeBlocks, renderMarkdown } from "../data/community/markdown";
import { chartBridge } from "../data/community/chart-share";
import { cancelCheck, checkError, openCheck, pending as checkPending, waiting as checkWaiting } from "../data/community/posting-check";
import { api, CommunityError, type Idea, type Post, type ReportReason } from "../data/community/api";
import { TYPE_LABEL, age, dateTime, day, ideaState, postState, price, recordLine } from "../data/community/format";
import { signIn, cancelSignIn, signingIn, PROVIDER_LABELS } from "../data/community/session";
import { translate, translatePlural, translateWith } from "../i18n/translator";

export const RULES_URL = "https://opentrader.markets/community-rules.html";
export const TERMS_URL = "https://opentrader.markets/terms.html";
export const CONTACT_URL = "https://community.opentrader.markets/contact";

export function errorText(e: unknown): string {
  if (e instanceof CommunityError || e instanceof Error) return e.message;
  return String(e);
}

export function Age(props: { at: number }) {
  return <span title={dateTime(props.at)}>{age(props.at)}</span>;
}

export function Author(props: { name: string | null }) {
  return <span class={"cm-author" + (props.name ? "" : " is-deleted")}>{props.name ?? "[deleted]"}</span>;
}

/** Opens the text's links in the browser instead of the app's window. */
function onLinkClick(e: MouseEvent) {
  const mention = (e.target as HTMLElement).closest("a[data-ticker]") as HTMLAnchorElement | null;
  if (mention) {
    e.preventDefault();
    const ticker = mention.dataset.ticker!;
    const bridge = chartBridge();
    // The app: the chart shows it (the panel follows when it follows the chart). The website: its community.
    if (bridge) void bridge.showSymbol(ticker).catch((err) => console.warn("[community] symbol not shown", err));
    else {
      history.pushState(null, "", `/t/${encodeURIComponent(ticker)}`);
      window.dispatchEvent(new PopStateEvent("popstate"));
    }
    return;
  }
  const a = (e.target as HTMLElement).closest("a[data-external]") as HTMLAnchorElement | null;
  if (!a) return;
  e.preventDefault();
  void openUrl(a.href).catch((err) => console.warn("[community] link not opened", err));
}

/** A text box as tall as its text (up to the CSS max-height): a long post or reply is read whole while edited. */
export function growToText(el: HTMLTextAreaElement): void {
  // Measuring shrinks the box for a moment: the page (or the panel) around it keeps its place.
  let scroller: HTMLElement | null = el.parentElement;
  while (scroller && !(scroller.scrollHeight > scroller.clientHeight && /auto|scroll/.test(getComputedStyle(scroller).overflowY))) scroller = scroller.parentElement;
  const top = scroller ? scroller.scrollTop : window.scrollY;
  el.style.height = "auto";
  el.style.height = `${el.scrollHeight + 2}px`;
  // The shrunk box took the scroll bar away, so the text was measured wider than it is now: grow to what overflows.
  for (let i = 0; i < 3 && el.scrollHeight > el.clientHeight; i++) el.style.height = `${el.scrollHeight + 2}px`;
  if (scroller) scroller.scrollTop = top;
  else window.scrollTo(window.scrollX, top);
}

/** growToText now and whenever the box's width changes (a scroll bar that appears, a panel resized): the text
 *  wraps again, so its height changes too. */
export function keepGrownToText(el: HTMLTextAreaElement): void {
  growToText(el);
  let width = el.clientWidth;
  new ResizeObserver(() => {
    if (el.clientWidth === width) return;
    width = el.clientWidth;
    growToText(el);
  }).observe(el);
}

/** A button over a code block of a rendered text (its label already in the page's language). */
export type CodeTool = { label: string; title?: string; run: (button: HTMLButtonElement) => void };

/** Copies the block's code; the button reads "Copied" a moment. Refused (no clipboard access): the code is selected,
 *  for Ctrl+C. */
export function copyCodeTool(code: string): CodeTool {
  return {
    label: translate("Copy"),
    title: translate("Copy the code"),
    run: (b) => {
      const selectCode = () => {
        const box = b.closest(".cm-codebox");
        const pre = box?.querySelector("pre");
        if (!box || !pre) return;
        showCode(box, true);
        window.getSelection()?.selectAllChildren(pre);
      };
      if (!navigator.clipboard) return selectCode();
      navigator.clipboard.writeText(code).then(() => {
        b.textContent = translate("Copied");
        setTimeout(() => (b.textContent = translate("Copy")), 1500);
      }, selectCode);
    },
  };
}

/** A code block longer than this starts hidden, its head showing what it is (as a script's page keeps its source
 *  behind a tab): the post reads as text first. */
const SHOWN_LINES = 20;

/** Shows or hides a code box's code; its button says what it does next. */
function showCode(box: Element, on: boolean): void {
  box.classList.toggle("is-hidden", !on);
  const b = box.querySelector<HTMLButtonElement>(".cm-code-toggle");
  if (!b) return;
  b.textContent = translate(on ? "Hide code" : "Show code");
  b.setAttribute("aria-expanded", String(on));
}

function codeButton(label: string, title: string | undefined, run: (b: HTMLButtonElement) => void): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "cm-code-btn";
  b.textContent = label;
  if (title) b.title = title;
  b.addEventListener("click", (e) => {
    e.stopPropagation();
    run(b);
  });
  return b;
}

/** The rendered text. Each code block is in a box: its language and length, `codeTools`' buttons (given its code
 *  and its place in the text) and Show / Hide code over its numbered, coloured lines. */
export function MarkdownBody(props: { text: string; class?: string; codeTools?: (code: string, index: number) => CodeTool[] }) {
  const el = (<div class={"cm-markdown " + (props.class ?? "")} onClick={onLinkClick} />) as HTMLDivElement;
  // A render effect, as the innerHTML it replaces: the text is in place when the element is.
  createRenderEffect(() => {
    const text = props.text;
    const tools = props.codeTools;
    el.innerHTML = renderMarkdown(text);
    const codes = codeBlocks(text);
    for (const pre of el.querySelectorAll<HTMLElement>("pre[data-block]")) {
      const index = Number(pre.dataset.block);
      const code = codes[index];
      if (code === undefined) continue;
      const lines = code.split("\n").length;
      const box = document.createElement("div");
      box.className = "cm-codebox";
      const head = document.createElement("div");
      head.className = "cm-code-head";
      const what = document.createElement("span");
      what.className = "cm-code-what";
      const lang = document.createElement("span");
      lang.textContent = pre.dataset.lang ?? translate("Code");
      // A language's name is a name; "Code" is looked up when the page's language changes.
      if (pre.dataset.lang) lang.setAttribute("data-no-translate", "");
      const count = document.createElement("span");
      count.className = "cm-code-lines";
      count.textContent = translatePlural(lines, { one: "{0} line", other: "{0} lines" });
      what.append(lang, count);
      head.append(what);
      for (const t of tools ? untrack(() => tools(code, index)) : []) head.append(codeButton(t.label, t.title, t.run));
      const toggle = codeButton("", undefined, () => showCode(box, box.classList.contains("is-hidden")));
      toggle.classList.add("cm-code-toggle");
      head.append(toggle);
      // Code is never looked up in the page's language.
      pre.setAttribute("data-no-translate", "");
      pre.before(box);
      box.append(head, pre);
      showCode(box, lines <= SHOWN_LINES);
    }
  });
  return el;
}

export function ExternalLink(props: { href: string; children: any }) {
  return (
    <a class="cm-link" href={props.href} onClick={(e) => { e.preventDefault(); void openUrl(props.href); }}>
      {props.children}
    </a>
  );
}

/** A thumb up, or down. */
export function Thumb(props: { down?: boolean }) {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style={props.down ? { transform: "scaleY(-1)" } : undefined}>
      <path d="M7 10v12" />
      <path d="M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z" />
    </svg>
  );
}

/** The post's type ("Idea", "Analysis"…), an idea's direction, and the label of trades shared from a journal. */
export function TypeBadges(props: { post: Post }) {
  return (
    <>
      <span class={`cm-type is-${props.post.type}`}>{TYPE_LABEL[props.post.type]}</span>
      <Show when={props.post.idea}><span class="cm-type is-dir">{props.post.idea!.direction === "long" ? "Long" : "Short"}</span></Show>
      <Show when={props.post.origin === "journal"}><span class="cm-type" title="Trades imported in the author's journal: not checked against the price, not in the track record">From journal, self-reported</span></Show>
    </>
  );
}

/** A post's status: an idea's state, an answered question, a post-mortem's idea. */
export function PostState(props: { post: Post }) {
  const st = () => postState(props.post);
  return <Show when={st()}><span class="cm-state" style={{ color: st()!.color }}>{st()!.text}</span></Show>;
}

/** An idea's levels in a line: "E 148.20 · S 141.00 · T 165.00 · R:R 2.3 · until 15/12/2026". */
export function IdeaLevels(props: { idea: Idea; /** A private idea's levels: still editable, or locked by the trigger (a public idea's are locked at posting). */ levels?: "editable" | "triggered" }) {
  const i = () => props.idea;
  const st = () => ideaState(i());
  return (
    <div class="cm-idea">
      <div class="cm-idea-levels">
        {translateWith("E {0} · S {1} · T {2} · R:R {3} · until {4}", price(i().entry), price(i().stop), price(i().target), i().reward_risk.toFixed(1), day(i().expires))}
      </div>
      <div class="cm-idea-state">
        <span style={{ color: st().color }}>{st().text}</span>
        <Show when={i().last_price != null && (i().status === "open" || i().status === "pending")}><span class="cm-muted">{" · "}{translateWith("last {0}", price(i().last_price))}</span></Show>
        <span class="cm-muted">{" · "}{props.levels === "editable" ? "levels can change until the entry triggers" : props.levels === "triggered" ? "levels locked since the entry triggered" : "levels locked at posting"}</span>
      </div>
    </div>
  );
}

/** "34 ideas · 62% hit" after an author's name. */
export function AuthorRecord(props: { post: Post }) {
  return <Show when={!props.post.author_bot && props.post.author_record}><span class="cm-muted">{recordLine(props.post.author_record)}</span></Show>;
}

export function ErrorBanner(props: { text: string | null; onClose?: () => void }) {
  return (
    <Show when={props.text}>
      <div class="cm-error" role="alert">
        <span>{props.text}</span>
        <Show when={props.onClose}>
          <button type="button" class="cm-error-close" aria-label="Close" onClick={() => props.onClose?.()}>×</button>
        </Show>
      </div>
    </Show>
  );
}

const REASONS: { id: ReportReason; label: string }[] = [
  { id: "spam", label: "Spam or advertising" },
  { id: "manipulation", label: "Market manipulation (pump and dump)" },
  { id: "harassment", label: "Harassment or hate" },
  { id: "illegal", label: "Illegal content" },
  { id: "other", label: "Other" },
];

export function ReportForm(props: { type: "post" | "comment"; id: string; onDone: (sent: boolean) => void }) {
  const [reason, setReason] = createSignal<ReportReason | null>(null);
  const [details, setDetails] = createSignal("");
  const [error, setError] = createSignal<string | null>(null);
  const [busy, setBusy] = createSignal(false);
  const send = async () => {
    const r = reason();
    if (!r) return setError("Pick a reason.");
    setBusy(true);
    try {
      await api.report(props.type, props.id, r, details());
      props.onDone(true);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div class="cm-form" onClick={(e) => e.stopPropagation()}>
      <div class="cm-form-title">{props.type === "post" ? "Report this post" : "Report this comment"}</div>
      <For each={REASONS}>
        {(r) => (
          <label class="cm-radio">
            <input type="radio" name={`report-${props.id}`} checked={reason() === r.id} onChange={() => setReason(r.id)} />
            <span>{r.label}</span>
          </label>
        )}
      </For>
      <textarea class="cm-textarea is-small" placeholder="Details for the moderators (optional)" maxLength={1000} value={details()} onInput={(e) => setDetails(e.currentTarget.value)} />
      <ErrorBanner text={error()} />
      <div class="cm-form-actions">
        <button type="button" class="cm-btn" onClick={() => props.onDone(false)}>Cancel</button>
        <button type="button" class="cm-btn is-primary" disabled={busy()} onClick={send}>Send report</button>
      </div>
    </div>
  );
}

/** A moderator's reason (shown to the author). */
export function ReasonForm(props: {
  title: string;
  action: string;
  danger?: boolean;
  /** Field hint (default: a moderator's reason). */
  placeholder?: string;
  /** Required error text (default: a moderator's reason). */
  required?: string;
  onSubmit: (reason: string) => Promise<void>;
  onCancel: () => void;
}) {
  const [reason, setReason] = createSignal("");
  const [error, setError] = createSignal<string | null>(null);
  const [busy, setBusy] = createSignal(false);
  const submit = async () => {
    if (!reason().trim()) return setError(props.required ?? "Give a reason: it is shown to the author.");
    setBusy(true);
    try {
      await props.onSubmit(reason().trim());
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };
  return (
    <div class="cm-form" onClick={(e) => e.stopPropagation()}>
      <div class="cm-form-title">{props.title}</div>
      <input class="cm-input" placeholder={props.placeholder ?? "Reason, shown to the author"} maxLength={500} value={reason()} onInput={(e) => setReason(e.currentTarget.value)} onKeyDown={(e) => e.key === "Enter" && submit()} />
      <ErrorBanner text={error()} />
      <div class="cm-form-actions">
        <button type="button" class="cm-btn" onClick={() => props.onCancel()}>Cancel</button>
        <button type="button" class={"cm-btn " + (props.danger ? "is-danger" : "is-primary")} disabled={busy()} onClick={submit}>{props.action}</button>
      </div>
    </div>
  );
}

export function SignInBox(props: { providers: string[] | null; error: string | null; onSignedIn: () => void; onError: (msg: string | null) => void }) {
  const go = async (p: string) => {
    props.onError(null);
    try {
      await signIn(p);
      props.onSignedIn();
    } catch (e) {
      const msg = errorText(e);
      if (msg !== "cancelled") props.onError(msg);
    }
  };
  return (
    <div class="cm-signin">
      <div class="cm-signin-title">Sign in to Community</div>
      <p class="cm-muted">Use an account you already have, or your e-mail address: we send you a code. No password, and never a marketing e-mail.</p>
      <p class="cm-muted">
        By signing in you accept the <ExternalLink href={TERMS_URL}>terms of use</ExternalLink> and the{" "}
        <ExternalLink href={RULES_URL}>community rules</ExternalLink>.
      </p>
      <Show
        when={!signingIn()}
        fallback={
          <div class="cm-signin-wait">
            <p>Finish signing in in your browser…</p>
            <button type="button" class="cm-btn" onClick={cancelSignIn}>Cancel</button>
          </div>
        }
      >
        <Show when={props.providers} fallback={<p class="cm-muted">Loading…</p>}>
          <Show when={props.providers!.length} fallback={<p class="cm-muted">Sign-in is not available right now.</p>}>
            <For each={props.providers!}>
              {(p) => (
                <button type="button" class="cm-btn is-provider" onClick={() => go(p)}>
                  <Show when={p !== "dev"}><Icon name={`signin-${p}`} size={18} class="cm-provider-logo" /></Show>
                  <span>{translateWith(p === "email" ? "Continue with e-mail" : "Continue with {0}", PROVIDER_LABELS[p] ?? p)}</span>
                </button>
              )}
            </For>
          </Show>
        </Show>
      </Show>
      <ErrorBanner text={props.error} />
    </div>
  );
}

/** The bot check before a first post (#219): shown while a post waits for it. */
export function PostingCheckPrompt() {
  return (
    <Show when={checkPending()}>
      <div class="cm-check" role="alert">
        <div class="cm-form-title">One quick check before your first post</div>
        <p class="cm-muted">Confirm in your browser that you're not a robot. Your post is sent as soon as it's done.</p>
        <Show when={checkWaiting()} fallback={<button type="button" class="cm-btn is-primary is-small" onClick={() => void openCheck()}>Open the check</button>}>
          <p class="cm-muted">Waiting for the check in your browser…</p>
        </Show>
        <ErrorBanner text={checkError()} />
        <div class="cm-form-actions">
          <button type="button" class="cm-btn is-small" onClick={cancelCheck}>Cancel</button>
        </div>
      </div>
    </Show>
  );
}

const BAN_DAYS = [
  { days: 1, label: "1 day" },
  { days: 7, label: "7 days" },
  { days: 30, label: "30 days" },
  { days: 0, label: "Permanently" },
];

/** A moderator bans a member from the community (#209). */
export function BanForm(props: { name: string; communityTitle: string; onSubmit: (days: number, reason: string) => Promise<void>; onCancel: () => void }) {
  const [days, setDays] = createSignal(7);
  const [reason, setReason] = createSignal("");
  const [error, setError] = createSignal<string | null>(null);
  const [busy, setBusy] = createSignal(false);
  const submit = async () => {
    if (!reason().trim()) return setError("Give a reason: it is shown to the member.");
    setBusy(true);
    try {
      await props.onSubmit(days(), reason().trim());
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };
  return (
    <div class="cm-form" onClick={(e) => e.stopPropagation()}>
      <div class="cm-form-title">{translateWith("Ban {0} from {1}", props.name, props.communityTitle)}</div>
      <select class="cm-input" value={String(days())} onChange={(e) => setDays(Number(e.currentTarget.value))}>
        <For each={BAN_DAYS}>{(d) => <option value={String(d.days)}>{d.label}</option>}</For>
      </select>
      <input class="cm-input" placeholder="Reason, shown to the member" maxLength={500} value={reason()} onInput={(e) => setReason(e.currentTarget.value)} />
      <ErrorBanner text={error()} />
      <div class="cm-form-actions">
        <button type="button" class="cm-btn" onClick={() => props.onCancel()}>Cancel</button>
        <button type="button" class="cm-btn is-danger" disabled={busy()} onClick={submit}>Ban</button>
      </div>
    </div>
  );
}

/** "bot" next to the automatic threads' author. */
export function BotBadge(props: { show?: boolean }) {
  return <Show when={props.show}><span class="cm-badge cm-bot-badge" title="Posted automatically">bot</span></Show>;
}
