/*
 * The author edits a post in the whole panel: the text in a box as tall as it
 * (Write and Preview), and the chart kept, replaced by the active chart or
 * taken off. The title, the kind and an idea's levels and chart stay as
 * posted (the server refuses the rest).
 */
import { Show, createMemo, createSignal, onCleanup } from "solid-js";
import { Icon } from "../../../components/Icon";
import { IconButton } from "../../../components/IconButton";
import { SegmentedControl } from "../../../components/SegmentedControl";
import { showConfirm } from "../../../components/Dialogs";
import { api, imageUrl, type Post } from "../../../data/community/api";
import { blobToBase64, chartBridge, type ChartCapture } from "../../../data/community/chart-share";
import { shortIntervalLabel } from "../../chart/interval-favorites";
import { ErrorBanner, MarkdownBody, errorText, growToText, keepGrownToText } from "../../../community-shared/parts";
import { numberText } from "../../../i18n/format";
import { translatePlural, translateWith } from "../../../i18n/translator";

/** The server's limit on a post's text (deploy/community/src/util.ts LIMITS.bodyMax). */
const BODY_MAX = 20_000;

/** A post whose chart its author may change: an idea keeps its own, like its levels; a backtest's come with it. */
const chartEditable = (p: Post) => p.type !== "idea" && p.type !== "backtest" && p.type !== "suggestion";

/** `body`: the text to start from (the post's own by default); `script`: the name of the editor's script whose code
 *  that text holds. */
export function PostEditor(props: { post: Post; body?: string; script?: string; onDone: (saved: Post | null) => void }) {
  const p = props.post;
  const [body, setBody] = createSignal(props.body ?? p.body);
  const [mode, setMode] = createSignal<"write" | "preview">("write");
  const [chart, setChart] = createSignal<"keep" | "remove" | "replace">("keep");
  const [captured, setCaptured] = createSignal<ChartCapture | null>(null);
  const [preview, setPreview] = createSignal<string | null>(null);
  const [capturing, setCapturing] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  onCleanup(() => { const u = preview(); if (u) URL.revokeObjectURL(u); });

  const chartChanged = () => chart() === "remove" || (chart() === "replace" && !!captured());
  const dirty = createMemo(() => body().trim() !== p.body.trim() || chartChanged());
  const tooLong = () => body().length > BODY_MAX;

  /** The active chart, taken now: its picture replaces the post's. */
  const takeChart = async () => {
    setError(null);
    setCapturing(true);
    try {
      const c = await chartBridge()?.capture();
      if (!c) return setError("No chart to attach: open a chart first.");
      const old = preview();
      if (old) URL.revokeObjectURL(old);
      setCaptured(c);
      setPreview(URL.createObjectURL(c.image));
      setChart("replace");
    } catch (e) {
      setError(errorText(e));
    } finally {
      setCapturing(false);
    }
  };
  const keepChart = () => {
    setChart("keep");
    setCaptured(null);
  };

  const cancel = () => {
    if (!dirty()) return props.onDone(null);
    showConfirm({ title: "Discard changes", text: "Leave without saving your changes?", mainText: "Discard", cancelText: "Keep editing", intent: "danger", onConfirm: () => props.onDone(null) });
  };

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const c = captured();
      const change = chart() === "remove" ? "remove" : chart() === "replace" && c ? { chart: c.chart, image: await blobToBase64(c.image), imageType: c.image.type || "image/png" } : "keep";
      props.onDone((await api.editPost(p.id, body(), change)).post);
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
  const drawings = (c: ChartCapture) => translatePlural(c.chart.drawings.length, { one: "{0} drawing", other: "{0} drawings" }, c.chart.drawings.length);

  return (
    <div class="cm-post-view" onKeyDown={keys}>
      <div class="cm-subheader">
        <IconButton aria-label="Back" onClick={cancel}><Icon name="community-back" size={28} class="ot-flip-rtl" /></IconButton>
        <span class="cm-subheader-title is-static">Edit post</span>
      </div>
      <div class="cm-scroll cm-composer">
        <h2 class="cm-post-heading" data-no-translate>{p.title}</h2>
        <div class="cm-muted cm-hint">{p.type === "idea" ? "The title, the levels and the chart stay as posted." : "The title stays as posted."}</div>
        <Show when={props.script}>
          {(name) => <div class="cm-edit-from" role="status">{translateWith("The code of \"{0}\" from your script editor is in the post. Review it, then save.", name())}</div>}
        </Show>
        <div class="cm-edit-tabs">
          <SegmentedControl items={[{ id: "write" as const, label: "Write" }, { id: "preview" as const, label: "Preview" }]} value={mode()} onChange={setMode} ariaLabel="Editor" />
          <span class={"cm-muted cm-hint" + (tooLong() ? " is-over" : "")} data-no-translate>{numberText(body().length)} / {numberText(BODY_MAX)}</span>
        </div>
        <Show
          when={mode() === "write"}
          fallback={
            <div class="cm-edit-preview">
              <Show when={body().trim()} fallback={<div class="cm-muted">No text.</div>}><MarkdownBody text={body()} class="cm-post-body" /></Show>
            </div>
          }
        >
          {/* As tall as the text: the whole post is read in the panel, not in a small box. */}
          <textarea
            class="cm-textarea is-editor"
            aria-label="Text"
            data-no-translate
            value={body()}
            ref={(el) => requestAnimationFrame(() => { keepGrownToText(el); el.setSelectionRange(0, 0); el.focus({ preventScroll: true }); })}
            onInput={(e) => { setBody(e.currentTarget.value); growToText(e.currentTarget); }}
          />
        </Show>
        <div class="cm-muted cm-hint">Markdown: **bold**, *italic*, [link](https://…), - lists, &gt; quotes, code between ``` lines.</div>
        <Show when={tooLong()}><ErrorBanner text={translateWith("The text is longer than {0} characters.", numberText(BODY_MAX))} /></Show>

        <Show when={chartEditable(p)} fallback={<Show when={p.image_url}><img class="cm-chart-img" src={imageUrl(p.image_url!)} alt="Shared chart" /></Show>}>
          <label class="cm-label">Chart</label>
          <Show when={chart() === "keep" && p.image_url}><img class="cm-chart-img" src={imageUrl(p.image_url!)} alt="Shared chart" /></Show>
          <Show when={chart() === "keep" && !p.image_url}><div class="cm-muted cm-hint">No chart.</div></Show>
          <Show when={chart() === "remove"}><div class="cm-muted cm-hint">The chart will be taken off the post.</div></Show>
          <Show when={chart() === "replace" && captured()}>
            {(c) => (
              <>
                <img class="cm-chart-img" src={preview()!} alt="Attached chart" />
                <div class="cm-muted cm-hint" data-no-translate>{c().chart.symbol} · {shortIntervalLabel(c().chart.interval)} · {drawings(c())}</div>
              </>
            )}
          </Show>
          <div class="cm-form-actions is-start">
            <Show when={chartBridge()}>
              <button type="button" class="cm-btn is-small" disabled={capturing()} onClick={() => void takeChart()}>
                {chart() === "replace" ? "Take my chart again" : p.image_url ? "Replace with my chart" : "Attach my chart"}
              </button>
            </Show>
            <Show when={p.image_url && chart() !== "remove"}>
              <button type="button" class="cm-btn is-small" onClick={() => { keepChart(); setChart("remove"); }}>Remove the chart</button>
            </Show>
            <Show when={chart() !== "keep"}>
              <button type="button" class="cm-btn is-small" onClick={keepChart}>{p.image_url ? "Keep the current chart" : "No chart"}</button>
            </Show>
          </div>
        </Show>
        <ErrorBanner text={error()} onClose={() => setError(null)} />
      </div>
      <div class="cm-edit-bar">
        <span class="cm-muted cm-hint">Ctrl+S saves</span>
        <button type="button" class="cm-btn" onClick={cancel}>Cancel</button>
        <button type="button" class="cm-btn is-primary" disabled={busy() || !dirty() || tooLong()} onClick={() => void save()}>Save changes</button>
      </div>
    </div>
  );
}
