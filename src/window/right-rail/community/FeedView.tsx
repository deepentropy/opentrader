/*
 * The list of the Community panel: the sort, the community's block (bell, my tickers, links), the private ideas of
 * what is shown, then the posts with "Show more"; or why there is nothing to show.
 */
import { For, Match, Show, Switch } from "solid-js";
import { Age, Author, AuthorRecord, BotBadge, ErrorBanner, ExternalLink, PostState, TypeBadges } from "../../../community-shared/parts";
import { Icon } from "../../../components/Icon";
import { IconButton } from "../../../components/IconButton";
import { SegmentedControl } from "../../../components/SegmentedControl";
import { GENERAL, imageUrl, type Post } from "../../../data/community/api";
import { plainText } from "../../../data/community/markdown";
import { me } from "../../../data/community/session";
import { translatePlural, translateWith } from "../../../i18n/translator";
import { WEBSITE, disclaimerText, label } from "./community-source";
import type { PanelContext } from "./panel-context";
import { PrivateIdeaRow } from "./PrivateIdeas";

const SORTS = [
  { id: "new" as const, label: "Newest" },
  { id: "useful" as const, label: "Most useful" },
];

export function FeedView(props: {
  panel: Pick<
    PanelContext,
    | "source"
    | "sort"
    | "setSort"
    | "setView"
    | "error"
    | "setError"
    | "notice"
    | "setNotice"
    | "chartCommunity"
    | "communityId"
    | "info"
    | "posts"
    | "nextOffset"
    | "loading"
    | "loadMore"
    | "shownPrivate"
    | "choose"
    | "toggleFollow"
    | "toggleBell"
  >;
}) {
  // Made once by the panel: the same object for its whole life.
  const { source, sort, setSort, setView, error, setError, notice, setNotice, chartCommunity, communityId, info, posts, nextOffset, loading, loadMore, shownPrivate, choose, toggleFollow, toggleBell } = props.panel;

  const PostRow = (p: { post: Post }) => (
    <div class="cm-post-row is-plain" role="button" tabIndex={0} onClick={() => setView({ kind: "post", id: p.post.id })} onKeyDown={(e) => e.key === "Enter" && setView({ kind: "post", id: p.post.id })}>
      <div class="cm-post-main">
        <div class="cm-meta">
          <TypeBadges post={p.post} />
          <Show when={!communityId()}>
            <button type="button" class="cm-community-link" onClick={(e) => { e.stopPropagation(); choose(p.post.community.id); }}>{label(p.post.community.id)}</button>
          </Show>
        </div>
        <div class="cm-post-title">{p.post.title}</div>
        <Show when={p.post.excerpt}><div class="cm-post-excerpt">{plainText(p.post.excerpt)}</div></Show>
        <div class="cm-meta">
          <Author name={p.post.author} />
          <BotBadge show={p.post.author_bot} />
          <AuthorRecord post={p.post} />
          <span class="cm-dot">·</span>
          <Age at={p.post.created_at} />
        </div>
        <div class="cm-meta">
          <span>{translateWith("{0} useful", p.post.useful_count)}</span>
          <span class="cm-dot">·</span>
          <span class="cm-comment-count"><Icon name="community-comment" size={18} />{p.post.comment_count}</span>
          <PostState post={p.post} />
        </div>
      </div>
      <Show when={p.post.image_url}>
        <img class="cm-thumb" src={imageUrl(p.post.image_url!)} alt="" loading="lazy" />
      </Show>
    </div>
  );

  const PrivateList = () => (
    <For each={shownPrivate()}>
      {(i) => <PrivateIdeaRow idea={i} showSymbol={source() === "private"} onOpen={() => setView({ kind: "private", id: i.id })} />}
    </For>
  );

  return (
    <>
      {/* Private ideas are newest first: they have no readers to find them useful. */}
      <Show when={source() !== "private"}>
        <div class="cm-toolbar">
          <SegmentedControl items={SORTS} value={sort()} onChange={setSort} ariaLabel="Sort" />
        </div>
      </Show>
      <div class="cm-scroll">
        <Show when={info()}>
          <div class="cm-info">
            <div class="cm-info-row">
              <div class="cm-info-title">{label(info()!.id)}</div>
              <div class="cm-info-actions">
                <IconButton
                  aria-pressed={info()!.belled}
                  aria-label={info()!.belled ? "Stop notifying me of new posts" : "Notify me of new posts"}
                  title={info()!.belled ? "Stop notifying me of new posts" : "Notify me of new posts"}
                  onClick={() => void toggleBell()}
                >
                  <Icon name={info()!.belled ? "community-bell-on" : "community-bell"} size={18} />
                </IconButton>
                <Show when={info()!.kind === "ticker"}>
                  <button type="button" class={"cm-btn is-small" + (info()!.followed ? "" : " is-primary")} onClick={toggleFollow}>
                    {info()!.followed ? "In my tickers" : "Add to my tickers"}
                  </button>
                </Show>
              </div>
            </div>
            <Show when={info()!.description}><div class="cm-muted">{info()!.description}</div></Show>
            <div class="cm-muted">
              {translatePlural(info()!.post_count, { one: "{0} post", other: "{0} posts" }, info()!.post_count)}
              {" · "}
              <ExternalLink href={`${WEBSITE}${info()!.id === GENERAL ? "/c/general" : `/t/${encodeURIComponent(info()!.id.slice(2))}`}`}>Open ideas and record on the website</ExternalLink>
              <Show when={info()!.post_count > 0}>
                {" · "}
                <button type="button" class="cm-community-link is-small" onClick={() => setView({ kind: "about" })}>Moderators and log</button>
              </Show>
            </div>
          </div>
        </Show>
        <ErrorBanner text={error()} onClose={() => setError(null)} />
        <Show when={notice()}>
          <div class="cm-notice" role="status"><span>{notice()}</span><button type="button" class="cm-error-close" aria-label="Close" onClick={() => setNotice(null)}>×</button></div>
        </Show>
        <Switch>
          <Match when={source() === "following" && !me()}>
            <div class="ot-empty-state">Sign in to see the posts on your tickers.</div>
          </Match>
          <Match when={source() === "private"}>
            <Show when={shownPrivate().length} fallback={<div class="ot-empty-state">No private ideas yet. Write one with New post: it stays on this computer.</div>}>
              <PrivateList />
            </Show>
          </Match>
          <Match when={source() === "chart" && !chartCommunity()}>
            <PrivateList />
            <div class="ot-empty-state">This symbol has no community.</div>
          </Match>
          <Match when={true}>
            <PrivateList />
            <For
              each={posts()}
              fallback={
                <Show when={!loading() && !shownPrivate().length}>
                  <div class="ot-empty-state">
                    {source() === "following" ? "No posts on your tickers yet." : "No posts yet. Start the discussion."}
                  </div>
                </Show>
              }
            >
              {(p) => <PostRow post={p} />}
            </For>
            <Show when={loading()}><div class="ot-empty-state">Loading…</div></Show>
            <Show when={nextOffset() !== null && !loading()}>
              <button type="button" class="cm-more" onClick={loadMore}>Show more</button>
            </Show>
          </Match>
        </Switch>
        <div class="cm-disclaimer">{disclaimerText}</div>
      </div>
    </>
  );
}
