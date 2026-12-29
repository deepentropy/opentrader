/*
 * CommunityPanel — right-rail "community" tab: posts per ticker (US stocks
 * and ETFs) and in General, served by deploy/community. The website
 * (src/community-site) is the full design of the same content; the panel
 * keeps a compact one.
 *
 * The header picks what the list shows: the ticker of the active chart (the
 * default: it follows the chart), my tickers, all posts, General, or any
 * ticker typed in. Newest / Most useful sort it. Every post has a type
 * (idea, analysis, question, post-mortem); an idea carries locked levels
 * and settles against price. A post opens in the panel with its replies;
 * writing, rating and reporting need an account (data/community/session.ts).
 * The panel also sends chart snapshots to the account (for posts written on
 * the website) and syncs the member's tickers with the active watchlist.
 * Private ideas (#436) are kept in this app only, on any symbol and without
 * an account: they show under "My private ideas" and on their chart's list.
 *
 * This file is the panel: what is shown, the requests coming from the rest of the app, the header, and one view at a
 * time. The views are files of their own: the list (FeedView), a post (PostView, PostEditor), the composer
 * (Composer), a private idea (PrivateIdeas), sign-in (SignInView), the moderation queue (ModQueue), account,
 * notifications and a community's page (MoreViews); the header's picker and menu are SourcePicker and PanelMenu.
 */
import { Match, Show, Switch, createEffect, createMemo, createResource, createSignal, on, onCleanup, onMount } from "solid-js";
import { Icon } from "../../../components/Icon";
import { IconButton } from "../../../components/IconButton";
import { PanelHeader } from "../../../components/PanelHeader";
import { tickerOf } from "../../../data/symbol-name";
import * as kv from "../../../data/kv";
import { api, tickerCommunityId, type Sort } from "../../../data/community/api";
import { blobToBase64, chartBridge } from "../../../data/community/chart-share";
import { shortIntervalLabel } from "../../chart/interval-favorites";
import { initSession, me, ready, refreshMe } from "../../../data/community/session";
import { watchlistStore } from "../../../data/watchlist-store";
import { PostView } from "./PostView";
import { PostEditor } from "./PostEditor";
import { AboutView, AccountView, NotificationsView } from "./MoreViews";
import { openPost, startNotifications } from "../../../data/community/notifications";
import { postUpdateRequest, shareRequest, takePostUpdate, takeShare } from "../../../data/community/share";
import { bodyWithScript, tieSharedPost } from "../../../data/community/post-scripts";
import { loadScript } from "../../../data/oakscript-store";
import { ModQueue } from "./ModQueue";
import { PrivateIdeaView } from "./PrivateIdeas";
import { privateIdeas, settlePrivateIdeas } from "../../../data/community/private-ideas";
import { PostingCheckPrompt, errorText } from "../../../community-shared/parts";
import { translateWith } from "../../../i18n/translator";
import { Composer } from "./Composer";
import { createFeed } from "./community-feed";
import { communityOf, sameSymbol, savedSort, savedSource, sourceLabel, type Source, type View } from "./community-source";
import { publicSymbol, watchlistTickers } from "./community-symbols";
import { FeedView } from "./FeedView";
import type { PanelContext } from "./panel-context";
import { PanelMenu } from "./PanelMenu";
import { SignInView } from "./SignInView";
import { SourcePicker } from "./SourcePicker";

const SOURCE_KEY = "ot:community:source";
const SORT_KEY = "ot:community:sort";

type Props = { symbol?: string };

export function CommunityPanel(props: Props) {
  const [source, setSource] = createSignal<Source>(savedSource(kv.getItem(SOURCE_KEY)));
  const [sort, setSort] = createSignal<Sort>(savedSort(kv.getItem(SORT_KEY)));
  const [view, setView] = createSignal<View>({ kind: "list" });
  /** Where the sign-in view goes back to. */
  let afterSignIn: View = { kind: "list" };
  const [error, setError] = createSignal<string | null>(null);
  const [notice, setNotice] = createSignal<string | null>(null);
  const [pickerOpen, setPickerOpen] = createSignal(false);
  const [menuOpen, setMenuOpen] = createSignal(false);

  createEffect(() => kv.setItem(SOURCE_KEY, source()));
  createEffect(() => kv.setItem(SORT_KEY, sort()));
  onMount(() => void initSession().then(startNotifications));

  /** A snapshot of the active chart, sent to the account: picked on the website when posting there. */
  const sendSnapshot = async () => {
    setError(null);
    try {
      const c = await chartBridge()?.capture();
      if (!c) return setError("No chart to send: open a chart first.");
      await api.addSnapshot(c.chart, await blobToBase64(c.image), c.image.type || "image/png");
      setNotice(`Snapshot of ${c.chart.symbol}, ${shortIntervalLabel(c.chart.interval)} sent. Attach it to a post or a reply on the website.`);
    } catch (e) {
      setError(errorText(e));
    }
  };
  // "Share to Community" elsewhere in the app: the composer, or the snapshot sent (after a sign-in when needed).
  let pendingSnapshot = false;
  createEffect(on(shareRequest, (s) => {
    if (!s) return;
    if (s.snapshotOnly) {
      takeShare();
      if (me()) void sendSnapshot();
      else {
        pendingSnapshot = true;
        afterSignIn = { kind: "list" };
        setView({ kind: "signin" });
      }
      return;
    }
    if (me()) setView({ kind: "compose" });
    else {
      afterSignIn = { kind: "compose" };
      setView({ kind: "signin" });
    }
  }));
  // A notification's pop-up asked for its post.
  createEffect(on(openPost, (o) => o && setView({ kind: "post", id: o.id, openChart: o.openChart })));
  // The script editor's "Update post on Community": the post in the editor, its code block holding the script's code.
  createEffect(on(postUpdateRequest, (r) => {
    if (!r) return;
    takePostUpdate();
    setError(null);
    if (!me()) {
      afterSignIn = { kind: "post", id: r.postId };
      setView({ kind: "signin" });
      return;
    }
    void api.post(r.postId).then(
      ({ post }) => {
        const script = loadScript(r.scriptId);
        const body = script && post.own && !post.deleted && !post.removed ? bodyWithScript(post, script) : null;
        // The list shows why (the post view has no room for it).
        if (body === null) {
          setView({ kind: "list" });
          setError(translateWith("This post no longer holds the code of \"{0}\".", script?.name ?? ""));
          return;
        }
        setView({ kind: "edit", post, body, script: r.scriptId });
      },
      (e) => {
        setView({ kind: "list" });
        setError(errorText(e));
      },
    );
  }));

  // A symbol the Community holds no posts on (an imported series, a plugin's...) has no community: only its private ideas.
  const chartCommunity = () => (props.symbol && publicSymbol(props.symbol) ? tickerCommunityId(tickerOf(props.symbol)) : null);
  /** The single community shown, or null for a feed. */
  const communityId = createMemo(() => communityOf(source(), chartCommunity()));

  const [providers] = createResource(() => api.providers().then((r) => r.providers).catch(() => [] as string[]));
  const [info, { mutate: setInfo, refetch: refetchInfo }] = createResource(
    () => [communityId(), me()?.user.name ?? ""] as const,
    ([id]) => (id ? api.community(id).then((r) => r.community).catch(() => null) : Promise.resolve(null)),
  );

  // ── The list ──────────────────────────────────────────────────────────
  const { posts, nextOffset, loading, reload, loadMore } = createFeed({ communityId, source, sort, me, api, setError, errorText });

  createEffect(on([communityId, source, sort, () => me()?.user.name, ready], () => { if (ready()) void reload(); }));

  // ── Navigation ────────────────────────────────────────────────────────
  const needSignIn = () => {
    afterSignIn = view().kind === "signin" ? { kind: "list" } : view();
    setView({ kind: "signin" });
  };
  const choose = (s: Source) => {
    setSource(s);
    setPickerOpen(false);
    setView({ kind: "list" });
  };

  const toggleFollow = async () => {
    const c = info();
    if (!c) return;
    if (!me()) return needSignIn();
    try {
      await api.follow(c.id, !c.followed);
      setInfo({ ...c, followed: !c.followed });
      void refreshMe();
    } catch (e) {
      setError(errorText(e));
    }
  };

  /** The bell: a notification for each new post in this community. */
  const toggleBell = async () => {
    const c = info();
    if (!c) return;
    if (!me()) return needSignIn();
    try {
      await api.bell(c.id, !c.belled);
      setInfo({ ...c, belled: !c.belled });
    } catch (e) {
      setError(errorText(e));
    }
  };

  /** The member's tickers become the active watchlist's. */
  const syncTickers = async () => {
    setError(null);
    const list = watchlistTickers();
    if (!list.length) return setError("The active watchlist has no stock symbols.");
    try {
      const r = await api.setTickers(list);
      await refreshMe();
      const n = r.follows.filter((f) => f.kind === "ticker").length;
      setNotice(`Your tickers are the ${n} US stocks and ETFs of the watchlist "${watchlistStore.active()?.name ?? ""}".`);
    } catch (e) {
      setError(errorText(e));
    }
  };

  // A click outside closes the picker and the menu.
  let headerRef: HTMLDivElement | undefined;
  const onDocDown = (e: PointerEvent) => {
    if (headerRef && !headerRef.contains(e.target as Node)) {
      setPickerOpen(false);
      setMenuOpen(false);
    }
  };
  document.addEventListener("pointerdown", onDocDown, true);
  onCleanup(() => document.removeEventListener("pointerdown", onDocDown, true));

  // ── Header ────────────────────────────────────────────────────────────
  const [tickerInput, setTickerInput] = createSignal("");

  /** The private ideas the list shows: all of them, or the chart symbol's. */
  const shownPrivate = createMemo(() => {
    const s = source();
    if (s === "private") return privateIdeas();
    if (s === "chart") return privateIdeas().filter((i) => sameSymbol(i.symbol, props.symbol));
    return [];
  });
  createEffect(on(() => shownPrivate().length > 0, (any) => { if (any) void settlePrivateIdeas(); }));
  // Kept up to date while shown: a session may close meanwhile.
  const settleTimer = setInterval(() => { if (view().kind === "list" && shownPrivate().length) void settlePrivateIdeas(); }, 5 * 60_000);
  onCleanup(() => clearInterval(settleTimer));

  // What the views read and call: made once, the same object for the panel's whole life.
  const panel: PanelContext = {
    source,
    setSource,
    sort,
    setSort,
    setView,
    error,
    setError,
    notice,
    setNotice,
    chartCommunity,
    communityId,
    info,
    posts,
    nextOffset,
    loading,
    reload,
    loadMore,
    shownPrivate,
    needSignIn,
    choose,
    toggleFollow,
    toggleBell,
    sendSnapshot,
    syncTickers,
    setMenuOpen,
    tickerInput,
    setTickerInput,
  };

  return (
    <aside class="ot-rail-panel cm-panel" aria-label="Community">
      <div ref={headerRef} class="cm-header-wrap">
        <PanelHeader
          left={
            <button type="button" class="cm-source" aria-haspopup="menu" aria-expanded={pickerOpen()} onClick={() => { setMenuOpen(false); setPickerOpen((o) => !o); }}>
              <span class="cm-source-label">{sourceLabel(source(), chartCommunity())}</span>
              <Icon name="community-caret" size={18} />
            </button>
          }
          right={
            <>
              <IconButton aria-label="New post" title="New post" onClick={() => setView({ kind: "compose" })}>
                <Icon name="community-new" size={28} />
              </IconButton>
              <IconButton aria-label="More" title="More" onClick={() => { setPickerOpen(false); setMenuOpen((o) => !o); }}>
                <Icon name="community-more" size={28} />
              </IconButton>
            </>
          }
        />
        <Show when={pickerOpen()}><SourcePicker panel={panel} /></Show>
        <Show when={menuOpen()}><PanelMenu panel={panel} /></Show>
      </div>
      <PostingCheckPrompt />
      <Switch>
        <Match when={view().kind === "list"}><FeedView panel={panel} /></Match>
        <Match when={view().kind === "post" && (view() as { id: string }).id}>
          {(id) => (
            <PostView
              postId={id()}
              openChart={(view() as { openChart?: boolean }).openChart}
              onBack={() => setView({ kind: "list" })}
              onOpenCommunity={choose}
              onNeedSignIn={needSignIn}
              onChanged={() => { void reload(); void refetchInfo(); }}
              onEdit={(post) => setView({ kind: "edit", post })}
            />
          )}
        </Match>
        <Match when={view().kind === "edit" ? (view() as Extract<View, { kind: "edit" }>) : null}>
          {(v) => (
            <PostEditor
              post={v().post}
              body={v().body}
              script={v().script ? loadScript(v().script!)?.name : undefined}
              onDone={(saved) => {
                const script = v().script;
                setView({ kind: "post", id: v().post.id });
                if (!saved) return;
                if (script) tieSharedPost(script, saved);
                void reload();
              }}
            />
          )}
        </Match>
        {/* Keyed: a share asked while the composer is open starts a new post with its own content. */}
        <Match when={view().kind === "compose" ? view() : null} keyed><Composer symbol={props.symbol} panel={panel} /></Match>
        <Match when={view().kind === "private" && (view() as { id: string }).id}>
          {(id) => <PrivateIdeaView id={id()} onBack={() => setView({ kind: "list" })} onDeleted={() => setView({ kind: "list" })} />}
        </Match>
        <Match when={view().kind === "queue"}>
          <ModQueue onBack={() => setView({ kind: "list" })} onOpenPost={(id) => id && setView({ kind: "post", id })} />
        </Match>
        <Match when={view().kind === "account"}><AccountView onBack={() => setView({ kind: "list" })} /></Match>
        <Match when={view().kind === "notifications"}>
          <NotificationsView onBack={() => setView({ kind: "list" })} onOpenPost={(id) => setView({ kind: "post", id })} />
        </Match>
        <Match when={view().kind === "about" && info()}>
          <AboutView community={info()!} onBack={() => setView({ kind: "list" })} onOpenPost={(id) => setView({ kind: "post", id })} />
        </Match>
        <Match when={view().kind === "signin"}>
          <SignInView
            providers={providers() ?? null}
            error={error()}
            onError={setError}
            onBack={() => setView(afterSignIn)}
            onSignedIn={() => {
              setView(afterSignIn);
              if (pendingSnapshot) {
                pendingSnapshot = false;
                void sendSnapshot();
              }
            }}
          />
        </Match>
      </Switch>
    </aside>
  );
}
