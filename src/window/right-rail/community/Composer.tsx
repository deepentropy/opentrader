/*
 * The composer of the Community panel, "New post": a public post (idea, analysis, question, post-mortem) in a ticker's
 * community or in General, or a private idea (#436) kept in this app on the chart's symbol. A share asked elsewhere
 * in the app (a script, the chart, journal trades) fills it in.
 */
import { Show, createMemo, createSignal, onCleanup } from "solid-js";
import { ErrorBanner, ExternalLink, MarkdownBody, RULES_URL, errorText } from "../../../community-shared/parts";
import { SelectControl } from "../../../components/form";
import { Icon } from "../../../components/Icon";
import { IconButton } from "../../../components/IconButton";
import { SegmentedControl } from "../../../components/SegmentedControl";
import { GENERAL, TEXT_LIMITS, api, tickerCommunityId, type PostType } from "../../../data/community/api";
import { blobToBase64, chartBridge, type ChartCapture } from "../../../data/community/chart-share";
import { TYPE_LABEL, TYPES } from "../../../data/community/format";
import { tieSharedPost } from "../../../data/community/post-scripts";
import { withPostingCheck } from "../../../data/community/posting-check";
import { createPrivateIdea } from "../../../data/community/private-ideas";
import { me } from "../../../data/community/session";
import { takeShare } from "../../../data/community/share";
import { tickerOf } from "../../../data/symbol-name";
import { translate, translatePlural } from "../../../i18n/translator";
import { shortIntervalLabel } from "../../chart/interval-favorites";
import { disclaimerText, label } from "./community-source";
import { publicSymbol } from "./community-symbols";
import type { PanelContext } from "./panel-context";
import { LevelsForm, PrivateBadge, createLevels } from "./PrivateIdeas";

export function Composer(props: {
  /** The active chart's symbol. */
  symbol?: string;
  panel: Pick<PanelContext, "source" | "setSource" | "setView" | "communityId" | "chartCommunity" | "reload" | "needSignIn">;
}) {
  // Made once by the panel: the same object for its whole life.
  const { source, setSource, setView, communityId, chartCommunity, reload, needSignIn } = props.panel;

  // A share request from elsewhere fills the post in.
  const seed = takeShare();
  const targets = createMemo(() => {
    const list: { id: string; title: string }[] = [];
    const add = (id: string | null | undefined) => id && !list.some((t) => t.id === id) && list.push({ id, title: label(id) });
    add(seed?.to);
    add(communityId());
    add(chartCommunity());
    for (const f of me()?.follows ?? []) if (f.kind === "ticker") add(f.id);
    add(GENERAL);
    return list;
  });
  const journal = seed?.journal;
  // Journal trades are self-reported: never an idea (the server keeps them out of track records).
  const types = journal ? TYPES.filter((t) => t === "analysis" || t === "postmortem") : TYPES;
  // Private (#436): an idea kept in this app, on the chart's symbol; the only kind without an account, and the
  // default on a symbol the Community holds no public posts on.
  const [privately, setPrivately] = createSignal(!journal && (!me() || (!seed && !publicSymbol(props.symbol))));
  const [type, setType] = createSignal<PostType>(seed?.type ?? (seed?.body ? "analysis" : "idea"));
  if (privately()) setType("idea");
  const choosePrivacy = (p: boolean) => {
    setPrivately(p);
    if (p) setType("idea");
  };
  const [amounts, setAmounts] = createSignal(false);
  const trades = () => (journal ? (amounts() ? journal.withAmounts : journal.table) : "");
  const [target, setTarget] = createSignal(seed?.to && targets().some((t) => t.id === seed.to) ? seed.to : targets()[0]?.id ?? GENERAL);
  const [title, setTitle] = createSignal(seed?.title ?? "");
  const [body, setBody] = createSignal(seed?.body ?? "");
  const f = createLevels();
  const [busy, setBusy] = createSignal(false);
  const [err, setErr] = createSignal<string | null>(null);
  // "Attach my chart": the active chart's picture and state, taken when ticked.
  const [attached, setAttached] = createSignal<ChartCapture | null>(null);
  const [preview, setPreview] = createSignal<string | null>(null);
  const [capturing, setCapturing] = createSignal(false);
  onCleanup(() => { const u = preview(); if (u) URL.revokeObjectURL(u); });
  const attach = async (on: boolean) => {
    const old = preview();
    if (old) URL.revokeObjectURL(old);
    setPreview(null);
    setAttached(null);
    if (!on) return;
    setCapturing(true);
    try {
      const c = await chartBridge()?.capture();
      if (!c) return setErr("No chart to attach: open a chart first.");
      setAttached(c);
      setPreview(URL.createObjectURL(c.image));
      // A post about the chart goes to its ticker by default.
      const ticker = tickerCommunityId(tickerOf(c.chart.symbol));
      if (ticker && !seed?.to && targets().some((t) => t.id === ticker)) setTarget(ticker);
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setCapturing(false);
    }
  };
  // "Share to Community" asked for the chart: attached at once.
  if (seed?.attach) queueMicrotask(() => void attach(true));
  const isIdea = () => type() === "idea";
  const ready = () =>
    title().trim().length >= 3 &&
    (privately() ? !!props.symbol && f.ready() : !!target() && (!isIdea() || (target() !== GENERAL && f.ready())));
  /** The server refused a public idea: it can be kept as a private one instead. */
  const [refused, setRefused] = createSignal(false);
  const savePrivately = async () => {
    setBusy(true);
    setErr(null);
    try {
      const idea = await createPrivateIdea({ symbol: props.symbol!, title: title(), body: body(), chart: attached()?.chart ?? null, idea: f.value() });
      setView({ kind: "private", id: idea.id });
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const submit = async () => {
    if (privately()) return savePrivately();
    setBusy(true);
    setErr(null);
    setRefused(false);
    try {
      const a = attached();
      const attachment = a ? { chart: a.chart, image: await blobToBase64(a.image), imageType: a.image.type || "image/png" } : null;
      const l = f.value();
      const r = await withPostingCheck(() =>
        api.createPost(target(), {
          type: type(),
          title: title(),
          body: journal ? `${trades()}\n\n${body()}`.trim() : body(),
          idea: isIdea() ? l : undefined,
          attach: attachment,
          origin: journal ? "journal" : undefined,
        }),
      );
      if (source() !== "chart" || target() !== chartCommunity()) setSource(target());
      // Shared from the script editor: the script can update this post later.
      if (seed?.script) tieSharedPost(seed.script, r.post);
      void reload();
      setView({ kind: "post", id: r.post.id });
    } catch (e) {
      setErr(errorText(e));
      setRefused(isIdea() && !!props.symbol);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div class="cm-post-view">
      <div class="cm-subheader">
        <IconButton aria-label="Back" onClick={() => setView({ kind: "list" })}><Icon name="community-back" size={28} class="ot-flip-rtl" /></IconButton>
        <span class="cm-subheader-title is-static">New post</span>
      </div>
      <div class="cm-scroll cm-composer">
        <Show when={!journal}>
          <Show
            when={me()}
            fallback={
              <div class="cm-muted cm-hint">
                <PrivateBadge /> <span>An idea kept on this computer only.</span>{" "}
                <button type="button" class="cm-community-link is-small" onClick={needSignIn}>Sign in to post publicly</button>
              </div>
            }
          >
            <label class="cm-label">Privacy</label>
            <SegmentedControl items={[{ id: "public" as const, label: "Public" }, { id: "private" as const, label: "Private" }]} value={privately() ? "private" : "public"} onChange={(v) => choosePrivacy(v === "private")} ariaLabel="Privacy" />
            <div class="cm-muted cm-hint">
              {privately() ? "Kept on this computer only, never posted: an idea on any symbol, seen by you alone." : "Posted to the Community: everyone can read it, and an idea goes in your public record."}
            </div>
          </Show>
        </Show>
        <Show
          when={!privately()}
          fallback={
            <>
              <label class="cm-label">Symbol</label>
              <Show when={props.symbol} fallback={<div class="cm-muted cm-hint">Open a chart: a private idea is on the chart's symbol.</div>}>
                <div class="cm-input is-static" data-no-translate>{props.symbol}</div>
              </Show>
            </>
          }
        >
          <label class="cm-label">Kind of post</label>
          <SegmentedControl items={types.map((t) => ({ id: t, label: TYPE_LABEL[t] }))} value={type()} onChange={setType} ariaLabel="Kind of post" />
          <label class="cm-label">Ticker</label>
          <SelectControl
            class="cm-select"
            value={target()}
            options={targets().map((t) => t.id)}
            data
            labelOf={(v) => (v === GENERAL ? translate("General") : (targets().find((t) => t.id === v)?.title ?? v))}
            onPick={setTarget}
          />
        </Show>
        <label class="cm-label">Title</label>
        <input class="cm-input" maxLength={TEXT_LIMITS.titleMax} placeholder={isIdea() ? "State the setup, not the hype" : ""} value={title()} onInput={(e) => setTitle(e.currentTarget.value)} />
        <Show when={isIdea()}>
          <Show when={!privately() && target() === GENERAL}><div class="cm-muted cm-hint">An idea is on a ticker: pick one above.</div></Show>
          <LevelsForm f={f} label={privately() ? "Levels" : "Levels, locked once posted"} />
          <div class="cm-muted cm-hint">
            {privately()
              ? "Tracked against the symbol's daily bars. The levels can change until the entry triggers."
              : "Tracked against the price and added to your public record whatever the outcome. You can add updates, not move levels."}
          </div>
        </Show>
        <Show when={journal}>
          <label class="cm-label">Trades</label>
          <MarkdownBody class="cm-journal-trades" text={trades()} />
          <label class="cm-radio cm-attach">
            <input type="checkbox" checked={amounts()} onChange={(e) => setAmounts(e.currentTarget.checked)} />
            <span>Include amounts (quantity, P&L and fees)</span>
          </label>
          <div class="cm-muted cm-hint">From journal, self-reported: the post says so, and it never counts in your track record. Your notes stay in the journal.</div>
        </Show>
        <label class="cm-label">{isIdea() ? "Thesis, trigger and risk" : journal ? "Your text, under the trades" : "Text"}</label>
        <textarea class="cm-textarea is-tall" maxLength={TEXT_LIMITS.bodyMax} value={body()} onInput={(e) => setBody(e.currentTarget.value)} />
        <div class="cm-muted cm-hint">Markdown: **bold**, *italic*, [link](https://…), - lists, &gt; quotes.</div>
        <Show when={chartBridge()}>
          <label class="cm-radio cm-attach">
            <input type="checkbox" checked={!!attached()} disabled={capturing()} onChange={(e) => void attach(e.currentTarget.checked)} />
            <span>{privately() ? "Attach my chart (symbol, interval and drawings)" : "Attach my chart (picture, symbol, interval and drawings)"}</span>
          </label>
          <Show when={preview()}>
            <Show when={!privately()}><img class="cm-chart-img" src={preview()!} alt="Attached chart" /></Show>
            <div class="cm-muted cm-hint">
              {attached()!.chart.symbol} · {shortIntervalLabel(attached()!.chart.interval)} · {translatePlural(attached()!.chart.drawings.length, { one: "{0} drawing", other: "{0} drawings" }, attached()!.chart.drawings.length)}
            </div>
          </Show>
        </Show>
        <ErrorBanner text={err()} />
        <Show when={refused() && !privately()}>
          <div class="cm-form-actions">
            <button type="button" class="cm-btn" disabled={busy() || !f.ready()} onClick={() => { choosePrivacy(true); void savePrivately(); }}>Save as a private idea</button>
          </div>
        </Show>
        <div class="cm-form-actions">
          <button type="button" class="cm-btn" onClick={() => setView({ kind: "list" })}>Cancel</button>
          <button type="button" class="cm-btn is-primary" data-i18n-sense="action" disabled={busy() || !ready()} onClick={submit}>{privately() ? "Save private idea" : isIdea() ? "Post idea" : "Post"}</button>
        </div>
        <div class="cm-disclaimer"><span>{disclaimerText}</span> Promotion, coordinated buying and undisclosed positions are removed: read the <ExternalLink href={RULES_URL}>community guidelines</ExternalLink>.</div>
      </div>
    </div>
  );
}
