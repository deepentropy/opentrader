/*
 * A post's edit page (/p/<id>/edit), its author's: the text in a large editor
 * with Write and Preview, and the chart kept, replaced by a snapshot sent from
 * the OpenTrader app, or taken off. The title, the kind and an idea's levels
 * and chart stay as they were posted. Right: what changes, Save / Cancel.
 */
import { Show, createMemo, createResource, createSignal, onCleanup } from "solid-js";
import { api, imageUrl, type Post } from "../data/community/api";
import { me } from "../data/community/session";
import { showConfirm } from "../components/Dialogs";
import { ErrorBanner, MarkdownBody, errorText, growToText, keepGrownToText } from "../community-shared/parts";
import { SNAPSHOT_HOWTO, SnapshotPicker } from "./SnapshotPicker";
import { go, navigate } from "./router";
import { Pills, TYPE_LABEL, communityHref, postHref, signInPath, tfLong, tickerName } from "./ui";

/** The server's limit on a post's text (deploy/community/src/util.ts LIMITS.bodyMax). */
const BODY_MAX = 20_000;

type ChartChoice = "keep" | "remove" | "replace";

/** A post whose chart its author may change: an idea keeps its own, like its levels; a backtest's come with it. */
const chartEditable = (p: Post) => p.type !== "idea" && p.type !== "backtest" && p.type !== "suggestion";

export function EditPost(props: { id: string }) {
  const [data] = createResource(() => [props.id, me()?.user.name ?? ""] as const, ([id]) => api.post(id));
  return (
    <Show when={!data.error} fallback={<div class="cs-page-msg">{errorText(data.error)}</div>}>
      <Show when={data()} fallback={<p class="cs-loading">Loading…</p>}>
        {(d) => (
          <Show
            when={d().post.own && !d().post.deleted && !d().post.removed}
            fallback={
              <div class="cs-page-msg">
                <p>{me() ? "Only its author can edit this post." : "Sign in to edit your post."}</p>
                <Show when={!me()} fallback={<a class="cs-btn" href={postHref(props)} onClick={go(postHref(props))}>Back to the post</a>}>
                  <a class="cs-btn is-primary" href={signInPath()} onClick={go(signInPath())}>Sign in</a>
                </Show>
              </div>
            }
          >
            <Editor post={d().post} />
          </Show>
        )}
      </Show>
    </Show>
  );
}

function Editor(props: { post: Post }) {
  const p = props.post;
  const back = postHref(p);
  const [body, setBody] = createSignal(p.body);
  const [mode, setMode] = createSignal<"write" | "preview">("write");
  const [chart, setChart] = createSignal<ChartChoice>("keep");
  const [snap, setSnap] = createSignal<string | null>(null);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [howto, setHowto] = createSignal(false);
  const ticker = () => tickerName(p.community.id);

  const chartChanged = () => chart() === "remove" || (chart() === "replace" && !!snap());
  const dirty = createMemo(() => body().trim() !== p.body.trim() || chartChanged());
  const tooLong = () => body().length > BODY_MAX;

  // Leaving the page with unsaved changes asks first, like closing the tab.
  const beforeUnload = (e: BeforeUnloadEvent) => {
    if (dirty() && !busy()) e.preventDefault();
  };
  window.addEventListener("beforeunload", beforeUnload);
  onCleanup(() => window.removeEventListener("beforeunload", beforeUnload));

  const cancel = () => {
    if (!dirty()) return navigate(back);
    showConfirm({ title: "Discard changes", text: "Leave without saving your changes?", mainText: "Discard", cancelText: "Keep editing", intent: "danger", onConfirm: () => navigate(back, { replace: true }) });
  };

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const c = chart() === "remove" ? "remove" : chart() === "replace" && snap() ? { snapshotId: snap()! } : "keep";
      await api.editPost(p.id, body(), c);
      navigate(back, { replace: true });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const keys = (e: KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "s") {
      e.preventDefault();
      if (dirty() && !tooLong() && !busy()) void save();
    }
  };

  const Picture = () => (
    <Show when={chart() !== "remove" && !(chart() === "replace" && snap()) && p.image_url}>
      <figure class="cs-figure">
        <Show when={p.chart}>
          <div class="cs-figure-head"><span><strong>{ticker()}</strong> · {tfLong(p.chart!.interval)}</span></div>
        </Show>
        <div class="cs-figure-img"><img src={imageUrl(p.image_url!)} alt="The post's chart" /></div>
      </figure>
    </Show>
  );

  return (
    <div class="cs-grid is-compose">
      <main id="cs-main" class="cs-center is-compose is-edit" onKeyDown={keys}>
        <div class="cs-crumbs">
          <a href={communityHref(p.community.id)} onClick={go(communityHref(p.community.id))}>{ticker()}</a> / {TYPE_LABEL[p.type]} /{" "}
          <a href={back} onClick={(e) => { e.preventDefault(); cancel(); }}>Post</a> / Edit
        </div>
        <div>
          <h2>Edit post</h2>
          <h1 class="cs-post-title is-edit">{p.title}</h1>
          <p class="cs-note">{p.type === "idea" ? "The title, the levels and the chart stay as posted." : "The title stays as posted."} Readers see the post marked "edited".</p>
        </div>

        <div class="cs-edit-body">
          <div class="cs-step-row">
            <Pills items={[{ id: "write", label: "Write" }, { id: "preview", label: "Preview" }]} value={mode()} onChange={setMode} label="Editor" />
            <span class={"cs-fog cs-small" + (tooLong() ? " cs-missing" : "")}>{body().length.toLocaleString()} / {BODY_MAX.toLocaleString()}</span>
          </div>
          <Show
            when={mode() === "write"}
            fallback={
              <div class="cs-edit-preview">
                <Show when={body().trim()} fallback={<p class="cs-fog">No text.</p>}><MarkdownBody text={body()} class="cs-post-body" /></Show>
              </div>
            }
          >
            {/* As tall as the text: the whole post is read in the page, not in a small box. */}
            <textarea
              ref={(el) => { requestAnimationFrame(() => { keepGrownToText(el); el.setSelectionRange(0, 0); el.focus({ preventScroll: true }); }); }}
              class="cs-textarea is-editor"
              aria-label="Text"
              spellcheck
              value={body()}
              onInput={(e) => { setBody(e.currentTarget.value); growToText(e.currentTarget); }}
            />
          </Show>
          <p class="cs-note">Formatting: **bold**, *italic*, [link](https://…), lists with -, quotes with &gt;, code between ``` lines. $NVDA becomes a link to its page.</p>
        </div>

        <Show when={chartEditable(p)} fallback={<Picture />}>
          <div>
            <div class="cs-step-row">
              <span class="cs-step">Chart</span>
              <Show when={chart() === "replace"}>
                <button type="button" class="cs-link-btn" onClick={() => setHowto((h) => !h)}>Take a new snapshot in OpenTrader</button>
              </Show>
            </div>
            <Picture />
            <Show when={chart() === "remove"}><p class="cs-note">The chart will be taken off the post.</p></Show>
            <Show when={chart() === "replace"}>
              <Show when={howto()}><p class="cs-note">{SNAPSHOT_HOWTO} It shows here.</p></Show>
              <SnapshotPicker selected={snap()} onSelect={setSnap} />
            </Show>
            <div class="cs-row">
              <Show when={chart() !== "replace"}>
                <button type="button" class="cs-btn" onClick={() => setChart("replace")}>{p.image_url ? "Replace with a snapshot" : "Attach a snapshot"}</button>
              </Show>
              <Show when={p.image_url && chart() !== "remove"}>
                <button type="button" class="cs-btn" onClick={() => { setChart("remove"); setSnap(null); }}>Remove the chart</button>
              </Show>
              <Show when={chart() !== "keep"}>
                <button type="button" class="cs-btn" onClick={() => { setChart("keep"); setSnap(null); }}>{p.image_url ? "Keep the current chart" : "No chart"}</button>
              </Show>
            </div>
          </div>
        </Show>
      </main>

      {/* Save stays in view while a long post is read through. */}
      <aside class="cs-right is-compose is-edit">
        <div>
          <h5>Changes</h5>
          <div class="cs-check"><span class={"cs-box" + (body().trim() !== p.body.trim() ? " is-ok" : " is-optional")} /><span>Text</span></div>
          <Show when={chartEditable(p)}>
            <div class="cs-check">
              <span class={"cs-box" + (chartChanged() ? " is-ok" : " is-optional")} />
              <span>{chart() === "remove" ? "Chart removed" : chart() === "replace" && snap() ? "Chart replaced" : "Chart"}</span>
            </div>
          </Show>
        </div>
        <ErrorBanner text={error()} />
        <Show when={tooLong()}><div class="cs-warn">The text is longer than {BODY_MAX.toLocaleString()} characters.</div></Show>
        <div class="cs-col">
          <button type="button" class="cs-btn is-primary is-big" disabled={busy() || !dirty() || tooLong()} onClick={() => void save()}>Save changes</button>
          <button type="button" class="cs-btn is-full" onClick={cancel}>Cancel</button>
        </div>
        <p class="cs-quiet">Ctrl+S saves. Replies stay under the post; to tell readers what changed, add an update to the post too.</p>
      </aside>
    </div>
  );
}
