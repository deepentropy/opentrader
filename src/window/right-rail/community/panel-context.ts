/*
 * What the views of the Community panel read and call: the panel's state and actions, made once by the panel and
 * handed to each view (a view names the part it uses).
 */
import type { Accessor, Resource } from "solid-js";
import type { Community, Post, Sort } from "../../../community-shared/contract";
import type { PrivateIdea } from "../../../data/community/private-ideas";
import type { Source, View } from "./community-source";

export type PanelContext = {
  source: Accessor<Source>;
  setSource: (s: Source) => void;
  sort: Accessor<Sort>;
  setSort: (s: Sort) => void;
  setView: (v: View) => void;
  error: Accessor<string | null>;
  setError: (text: string | null) => void;
  notice: Accessor<string | null>;
  setNotice: (text: string | null) => void;
  /** The chart symbol's community, when it has one. */
  chartCommunity: () => string | null;
  /** The single community shown, or null for a feed. */
  communityId: Accessor<string | null>;
  info: Resource<Community | null>;
  posts: Accessor<Post[]>;
  nextOffset: Accessor<number | null>;
  loading: Accessor<boolean>;
  reload: () => Promise<unknown>;
  loadMore: () => Promise<unknown>;
  /** The private ideas the list shows: all of them, or the chart symbol's. */
  shownPrivate: Accessor<PrivateIdea[]>;
  needSignIn: () => void;
  choose: (s: Source) => void;
  toggleFollow: () => Promise<unknown>;
  toggleBell: () => Promise<unknown>;
  sendSnapshot: () => Promise<unknown>;
  syncTickers: () => Promise<unknown>;
  setMenuOpen: (open: boolean) => void;
  /** The ticker typed in the picker, kept while the picker is closed. */
  tickerInput: Accessor<string>;
  setTickerInput: (text: string) => void;
};
