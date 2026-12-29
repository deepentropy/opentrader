/*
 * Private ideas in the Community panel (#436): the levels form shared with
 * the composer, a private idea's row in a list, and its page (open on the
 * chart, edit, delete). The ideas are kept in this app only
 * (data/community/private-ideas.ts).
 */
import { Show, createMemo, createSignal, onMount } from "solid-js";
import { Icon } from "../../../components/Icon";
import { IconButton } from "../../../components/IconButton";
import { SegmentedControl } from "../../../components/SegmentedControl";
import { confirmDelete } from "../../../components/Dialogs";
import { tickerOf } from "../../../data/symbol-name";
import { plainText } from "../../../data/community/markdown";
import { ideaState, price } from "../../../data/community/format";
import { chartBridge } from "../../../data/community/chart-share";
import { TEXT_LIMITS, type Direction, type EntryRule } from "../../../data/community/api";
import type { IdeaLevels as Levels } from "../../../community-shared/idea-rules";
import { asIdea, deletePrivateIdea, levelsEditable, privateIdea, settlePrivateIdeas, updatePrivateIdea, type PrivateIdea } from "../../../data/community/private-ideas";
import { Age, ErrorBanner, IdeaLevels, MarkdownBody, errorText } from "../../../community-shared/parts";
import { shortIntervalLabel } from "../../chart/interval-favorites";
import { translatePlural, translateWith } from "../../../i18n/translator";

const inWeeks = (n: number) => new Date(Date.now() + n * 7 * 86_400_000).toISOString().slice(0, 10);

/** An idea's levels being written: the inputs' text, and what they make. */
export function createLevels(init?: Levels) {
  const [direction, setDirection] = createSignal<Direction>(init?.direction ?? "long");
  const [entry, setEntry] = createSignal(init ? String(init.entry) : "");
  const [stop, setStop] = createSignal(init ? String(init.stop) : "");
  const [target, setTarget] = createSignal(init ? String(init.target) : "");
  const [expires, setExpires] = createSignal(init?.expires ?? inWeeks(6));
  const [rule, setRule] = createSignal<EntryRule>(init?.entry_rule ?? "close");
  const n = (s: string) => (s.trim() ? Number(s) : NaN);
  const levels = createMemo(() => {
    const e = n(entry()), s = n(stop()), t = n(target());
    const ok = [e, s, t].every((v) => Number.isFinite(v) && v > 0) && (direction() === "long" ? s < e && e < t : t < e && e < s);
    return { e, s, t, ok, rr: ok ? Math.abs(t - e) / Math.abs(e - s) : null };
  });
  const ready = () => levels().ok && !!expires();
  const value = (): Levels => ({ direction: direction(), entry: levels().e, stop: levels().s, target: levels().t, expires: expires(), entry_rule: rule() });
  return { direction, setDirection, entry, setEntry, stop, setStop, target, setTarget, expires, setExpires, rule, setRule, levels, ready, value };
}

export type LevelsInput = ReturnType<typeof createLevels>;

/** Direction, entry, stop, target, expiry and the entry rule. */
export function LevelsForm(props: { f: LevelsInput; label: string }) {
  const f = props.f;
  return (
    <>
      <label class="cm-label">{props.label}</label>
      <SegmentedControl items={[{ id: "long" as const, label: "Long" }, { id: "short" as const, label: "Short" }]} value={f.direction()} onChange={f.setDirection} ariaLabel="Direction" />
      <div class="cm-levels-form">
        <input class="cm-input" inputMode="decimal" placeholder="Entry" aria-label="Entry" value={f.entry()} onInput={(e) => f.setEntry(e.currentTarget.value)} />
        <input class="cm-input" inputMode="decimal" placeholder="Stop" aria-label="Stop" value={f.stop()} onInput={(e) => f.setStop(e.currentTarget.value)} />
        <input class="cm-input" inputMode="decimal" placeholder="Target" aria-label="Target" value={f.target()} onInput={(e) => f.setTarget(e.currentTarget.value)} />
      </div>
      <label class="cm-label">Expires</label>
      <input class="cm-input" type="date" value={f.expires()} onInput={(e) => f.setExpires(e.currentTarget.value)} />
      <div class="cm-muted cm-hint">
        {translateWith("Reward : risk {0} · risk per share {1} · entry on", f.levels().rr == null ? "—" : f.levels().rr!.toFixed(1), f.levels().ok ? price(Math.abs(f.levels().e - f.levels().s)) : "—")}{" "}
        <button type="button" class="cm-community-link is-small" onClick={() => f.setRule(f.rule() === "close" ? "touch" : "close")}>{f.rule() === "close" ? "a daily close" : "a trade through it"}</button>
      </div>
    </>
  );
}

/** "Private" with its lock. */
export function PrivateBadge() {
  return <span class="cm-type is-private"><Icon name="dt-cm-lock" size={14} />Private</span>;
}

function Badges(props: { idea: PrivateIdea }) {
  return (
    <>
      <span class="cm-type is-idea">Idea</span>
      <span class="cm-type is-dir">{props.idea.state.direction === "long" ? "Long" : "Short"}</span>
      <PrivateBadge />
    </>
  );
}

/** A private idea in a list; `showSymbol`: in a list of several symbols. */
export function PrivateIdeaRow(props: { idea: PrivateIdea; showSymbol: boolean; onOpen: () => void }) {
  const i = () => props.idea;
  const st = createMemo(() => ideaState(asIdea(i())));
  return (
    <div class="cm-post-row is-plain" role="button" tabIndex={0} onClick={props.onOpen} onKeyDown={(e) => e.key === "Enter" && props.onOpen()}>
      <div class="cm-post-main">
        <div class="cm-meta">
          <Badges idea={i()} />
          <Show when={props.showSymbol}><span class="cm-community-link" data-no-translate>{tickerOf(i().symbol)}</span></Show>
        </div>
        <div class="cm-post-title">{i().title}</div>
        <Show when={i().body}><div class="cm-post-excerpt">{plainText(i().body.slice(0, 300))}</div></Show>
        <div class="cm-meta">
          <Age at={i().created_at} />
          <span class="cm-dot">·</span>
          <span class="cm-state" style={{ color: st().color }}>{st().text}</span>
        </div>
      </div>
    </div>
  );
}

/** A private idea's page: its levels and state, its text, "Open on my chart", edit and delete. */
export function PrivateIdeaView(props: { id: string; onBack: () => void; onDeleted: () => void }) {
  const idea = () => privateIdea(props.id);
  const [editing, setEditing] = createSignal(false);
  const [notice, setNotice] = createSignal<string | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  onMount(() => void settlePrivateIdeas());

  const open = async () => {
    const i = idea();
    const b = chartBridge();
    if (!i || !b) return;
    setError(null);
    try {
      if (i.chart) {
        const added = await b.open(i.chart);
        setNotice(
          added
            ? translatePlural(added, { one: "{0} on the chart, with {1} drawing of the idea.", other: "{0} on the chart, with {1} drawings of the idea." }, tickerOf(i.symbol), added)
            : translateWith("{0} on the chart.", tickerOf(i.symbol)),
        );
      } else {
        await b.showSymbol(i.symbol);
      }
    } catch (e) {
      setError(errorText(e));
    }
  };

  const remove = () =>
    confirmDelete({
      title: "Delete private idea",
      text: "This idea is kept on this computer only: once deleted, it can't be brought back.",
      onConfirm: () => {
        deletePrivateIdea(props.id);
        props.onDeleted();
      },
    });

  return (
    <div class="cm-post-view">
      <div class="cm-subheader">
        <IconButton aria-label="Back" onClick={props.onBack}><Icon name="community-back" size={28} class="ot-flip-rtl" /></IconButton>
        <Show when={idea()}><span class="cm-subheader-title is-static" data-no-translate>{tickerOf(idea()!.symbol)}</span></Show>
      </div>
      <div class="cm-scroll">
        <Show when={idea()} fallback={<div class="ot-empty-state">This idea was deleted.</div>}>
          {(i) => (
            <Show when={!editing()} fallback={<PrivateIdeaEditor idea={i()} onDone={() => setEditing(false)} />}>
              <article class="cm-post">
                <div class="cm-meta"><Badges idea={i()} /></div>
                <h2 class="cm-post-heading">{i().title}</h2>
                <div class="cm-meta">
                  <span data-no-translate>{i().symbol}</span>
                  <span class="cm-dot">·</span>
                  <Age at={i().created_at} />
                  <Show when={i().chart}>
                    <span class="cm-dot">·</span>
                    <span>{shortIntervalLabel(i().chart!.interval)}</span>
                  </Show>
                </div>
                <IdeaLevels idea={asIdea(i())} levels={levelsEditable(i()) ? "editable" : "triggered"} />
                <div class="cm-muted cm-hint">Kept on this computer only, never posted. Tracked against the symbol's daily bars.</div>
                <Show when={i().body}><MarkdownBody class="cm-post-body" text={i().body} /></Show>
                <ErrorBanner text={error()} onClose={() => setError(null)} />
                <Show when={notice()}><div class="cm-muted cm-hint">{notice()}</div></Show>
                <div class="cm-actions">
                  <Show when={chartBridge()}><button type="button" class="cm-btn is-small is-primary" onClick={open}>Open on my chart</button></Show>
                  <button type="button" class="cm-action" onClick={() => setEditing(true)}>Edit</button>
                  <button type="button" class="cm-action" onClick={remove}>Delete</button>
                </div>
              </article>
            </Show>
          )}
        </Show>
      </div>
    </div>
  );
}

/** Title and text; the levels while the entry has not triggered (a change starts the idea again from now). */
function PrivateIdeaEditor(props: { idea: PrivateIdea; onDone: () => void }) {
  const i = props.idea;
  const editable = levelsEditable(i);
  const f = createLevels(i.state);
  const [title, setTitle] = createSignal(i.title);
  const [body, setBody] = createSignal(i.body);
  const [busy, setBusy] = createSignal(false);
  const [err, setErr] = createSignal<string | null>(null);
  const ready = () => title().trim().length >= 3 && (!editable || f.ready());
  const save = async () => {
    setBusy(true);
    setErr(null);
    try {
      await updatePrivateIdea(i.id, { title: title(), body: body(), idea: editable ? f.value() : undefined });
      props.onDone();
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div class="cm-composer">
      <label class="cm-label">Title</label>
      <input class="cm-input" maxLength={TEXT_LIMITS.titleMax} value={title()} onInput={(e) => setTitle(e.currentTarget.value)} />
      <Show when={editable} fallback={<IdeaLevels idea={asIdea(i)} levels="triggered" />}>
        <LevelsForm f={f} label="Levels" />
        <div class="cm-muted cm-hint">Changing the levels starts the idea again from today's price.</div>
      </Show>
      <label class="cm-label">Thesis, trigger and risk</label>
      <textarea class="cm-textarea is-tall" maxLength={TEXT_LIMITS.bodyMax} value={body()} onInput={(e) => setBody(e.currentTarget.value)} />
      <ErrorBanner text={err()} />
      <div class="cm-form-actions">
        <button type="button" class="cm-btn" onClick={props.onDone}>Cancel</button>
        <button type="button" class="cm-btn is-primary" disabled={busy() || !ready()} onClick={save}>Save</button>
      </div>
    </div>
  );
}
