/*
 * The community API's contract: what the server (deploy/community) answers and
 * accepts, typed once for the server, the app's Community panel and the
 * website. The server's bundle imports this file too, so it holds types,
 * plain values and rules on them only: no app or browser code.
 */

// ── Words ───────────────────────────────────────────────────────────────

/** The market posts' types, the ones a member picks (suggestions are posted on their own page, backtests by the
 *  project through the posting API, announcements by the administrators and the project). */
export const POST_TYPES = ["idea", "analysis", "question", "postmortem"] as const;
export type PostType = (typeof POST_TYPES)[number] | "suggestion" | "backtest" | "announcement";

export type Direction = "long" | "short";
/** An idea's entry triggers on a daily close through it, or on a trade through it. */
export type EntryRule = "close" | "touch";
export type IdeaStatus = "pending" | "open" | "target" | "stopped" | "expired" | "untriggered";

export const SUGGESTION_STATUSES = ["review", "planned", "progress", "shipped", "declined"] as const;
export type SuggestionStatus = (typeof SUGGESTION_STATUSES)[number];

/** A reply's kind; 'update': by the post's author; 'support': why a supporter needs a suggestion. */
export const REPLY_KINDS = ["data", "counterpoint", "question", "update", "support"] as const;
export type ReplyKind = (typeof REPLY_KINDS)[number];

/** A reader's rating of a post: useful or not. */
export const REASONS = ["up", "down"] as const;
export type Reason = (typeof REASONS)[number];

export const REPORT_REASONS = ["spam", "manipulation", "harassment", "illegal", "other"] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];
/** Queue entries also hold the authors' appeals against a removal. */
export type QueueReason = ReportReason | "appeal";

export const CONTACT_KINDS = ["illegal", "appeal", "authority", "other"] as const;
export type ContactKind = (typeof CONTACT_KINDS)[number];

export type NoticeKind = "reply" | "removed" | "banned" | "proposal" | "idea" | "status" | "post";

export type CommunityKind = "ticker" | "theme";

/** A community's id: "t:" and a ticker in capitals, or "c:" and a theme's slug. */
export const TICKER_RE = /^[A-Z0-9][A-Z0-9.\-]{0,14}$/;
export const THEME_RE = /^[a-z0-9][a-z0-9-]{1,40}$/;

// ── Communities with a page of their own ────────────────────────────────

/** General: the posts about no one ticker. */
export const GENERAL = "c:general";
/** Members' feature suggestions: kept out of the market feeds and search. */
export const SUGGESTIONS = "c:suggestions";
/** Strategy scripts backtested on many stocks: posted by the project through the posting API only. */
export const BACKTESTS = "c:backtests";
/** The project's news (new features, releases): posted by the administrators and the project's accounts only. */
export const ANNOUNCEMENTS = "c:announcements";

// ── Limits ──────────────────────────────────────────────────────────────

/** The lengths the server accepts, in characters: the forms stop at the same ones. */
export const TEXT_LIMITS = {
  titleMin: 3,
  titleMax: 300,
  bodyMax: 20_000,
  commentMax: 10_000,
  reportDetailsMax: 1_000,
  reasonMax: 500,
} as const;

// ── Shapes ──────────────────────────────────────────────────────────────

export type Community = {
  id: string;
  kind: CommunityKind;
  title: string;
  description: string;
  post_count: number;
  min_account_days: number;
  followed: boolean;
  /** A notification for each new post here. */
  belled: boolean;
  is_mod: boolean;
};

export type CommunityRef = { id: string; kind: CommunityKind; title: string };

/** A chart shared in a post: what "Open on my chart" applies. */
export type SharedChart = { symbol: string; interval: string; drawings: unknown[] };

/** An idea's levels and where it stands; result_r: final, or now while open. */
export type Idea = {
  direction: Direction;
  entry: number;
  stop: number;
  target: number;
  /** Last day it can settle (YYYY-MM-DD, New York). */
  expires: string;
  entry_rule: EntryRule;
  /** The price when posted: the entry triggers when price crosses it from this side. */
  ref_price: number;
  reward_risk: number;
  status: IdeaStatus;
  triggered_at: number | null;
  trigger_price: number | null;
  resolved_at: number | null;
  exit_price: number | null;
  last_price: number | null;
  result_r: number | null;
};

/** A suggestion's status, the administrators' note, its GitHub issue; external_author: brought in from GitHub, by this login. */
export type Suggestion = {
  status: SuggestionStatus;
  note: string | null;
  updated_at: number | null;
  issue_number: number | null;
  issue_url: string | null;
  external_author: string | null;
};

/** One stock's closed trades over a period (or the median stock's, or all stocks' trades together). Returns and shares
 *  are fractions (0.55 = 55%); a loss is negative; null: none (no losing trade, no long trade...). */
export type BacktestStats = {
  trades: number;
  /** Sum of the trades' profits, in the account's currency. */
  net_profit: number;
  win_rate: number;
  /** Gross profit / gross loss, in the account's currency. */
  profit_factor: number | null;
  /** Average closed-trade return. */
  avg_trade: number;
  avg_win: number | null;
  avg_loss: number | null;
  largest_win: number | null;
  largest_loss: number | null;
  /** Average time from entry to exit, in days. */
  avg_days: number;
  long_trades: number;
  short_trades: number;
  long_win_rate: number | null;
  short_win_rate: number | null;
  /** The account's net return and largest drawdown (whole run, in-sample, out-of-sample only). */
  ret?: number | null;
  max_dd?: number | null;
};
/** A period: "full", "in" (up to the split, where the optimized setting was chosen), "out" (after it), or a year. */
export type BacktestPeriod = { id: string; label: string; first: number; last: number };
/** A period across the stocks: how many traded, the share with a profit, the median of each stat, all trades together. */
export type BacktestSummary = { stocks: number; profitable: number | null; median: Partial<BacktestStats>; pooled: BacktestStats | null };
type ByPeriod<T> = Record<string, T>;

/** A public strategy script backtested on many stocks; the per-stock tables, bars and trades are files on the server
 *  (`/backtests/<post id>/stocks.json`, `s/<SYMBOL>.json`). */
export type Backtest = {
  strategy: { name: string; author: string };
  /** The rules, as short code-like lines. */
  rules: string;
  interval: string;
  /** First bar, split between in- and out-of-sample (a stock listed later: 60% of its own bars), last bar (unix seconds). */
  first: number;
  split: number;
  last: number;
  periods: BacktestPeriod[];
  universe: { label: string; rule: string; count: number };
  costs: { capital: number; order: string; commission: number; slippage: number };
  inputs: { title: string; default: number; optimized: number; from: number; to: number; step: number }[];
  /** How the optimized setting was chosen. */
  selection: string;
  summary: { default: ByPeriod<BacktestSummary>; optimized: ByPeriod<BacktestSummary> };
  /** The app's strategy that runs the script (`strategy:<key>`): "Open in OpenTrader" adds it with the inputs. */
  app_study: string | null;
  /** When the files were last uploaded: their addresses carry it, so a reader never gets a cached older file. */
  files_version?: number;
};
export type BacktestStockRow = { symbol: string; name: string; default: ByPeriod<BacktestStats | null>; optimized: ByPeriod<BacktestStats | null> };
export type BacktestTrade = { side: "long" | "short"; entry_time: number; entry_price: number; exit_time: number | null; exit_price: number | null; qty: number; profit: number | null; ret: number | null };
export type BacktestStock = {
  symbol: string;
  name: string;
  interval: string;
  bars: { t: number[]; o: number[]; h: number[]; l: number[]; c: number[] };
  /** The stock's own split (60% of its bars). */
  split: number;
  default: { trades: BacktestTrade[]; metrics: ByPeriod<BacktestStats | null> };
  optimized: { trades: BacktestTrade[]; metrics: ByPeriod<BacktestStats | null> };
};

/** A trader's settled ideas: how many, the share that hit the target, the average R; and the open ones. */
export type TrackRecord = { resolved: number; hit_pct: number | null; avg_r: number | null; open: number };
/** A track record with its counts behind it: the targets hit, the R summed. */
export type RecordTotals = TrackRecord & { hits: number; total_r: number };

export type Post = {
  id: string;
  type: PostType;
  community: CommunityRef;
  author: string | null;
  author_record: TrackRecord | null;
  title: string;
  body: string;
  excerpt: string;
  /** Thumbs up (a suggestion: its supporters) and down. */
  useful_count: number;
  flag_count: number;
  comment_count: number;
  created_at: number;
  edited_at: number | null;
  locked: boolean;
  deleted: boolean;
  removed: boolean;
  removed_reason: string | null;
  own: boolean;
  source_url: string | null;
  /** "journal": trades from the author's trade journal, self-reported (never in a track record). */
  origin?: "journal" | null;
  /** Posted by the automatic threads' account (OpenTrader-bot). */
  author_bot?: boolean;
  idea: Idea | null;
  /** A suggestion's status and issue (useful_count: its supporters). */
  suggestion?: Suggestion | null;
  /** A backtest's summary (its files are on the server). */
  backtest?: Backtest | null;
  /** A question's accepted reply. */
  answer_id: string | null;
  /** A post-mortem's idea. */
  linked: { id: string; title: string | null; status: IdeaStatus | null; result_r: number | null } | null;
  /** Shared chart (lists: symbol and interval only). */
  chart: SharedChart | null;
  has_chart: boolean;
  /** Path of the chart's picture on the community server. */
  image_url: string | null;
};

export type Comment = {
  id: string;
  parent_id: string | null;
  author: string | null;
  author_record: TrackRecord | null;
  /** Posted by the automatic account (OpenTrader-bot). */
  author_bot?: boolean;
  /** Written by the post's author. */
  by_op: boolean;
  kind: ReplyKind | null;
  body: string;
  /** Thumbs up and down. */
  useful_count: number;
  flag_count: number;
  my_useful: boolean;
  my_down: boolean;
  created_at: number;
  edited_at: number | null;
  deleted: boolean;
  removed: boolean;
  removed_reason: string | null;
  own: boolean;
  chart: SharedChart | null;
  image_url: string | null;
};

export type Ratings = { reasons: Partial<Record<Reason, number>>; mine: Reason[] };

/** A post whose chart its author may change: an idea keeps its own, like its levels; a backtest's come with it. */
export const chartEditable = (post: Pick<Post, "type">): boolean => post.type !== "idea" && post.type !== "backtest" && post.type !== "suggestion";

/** A post with its replies (the client builds the tree) and the viewer's ratings. */
export type PostThread = { post: Post; comments: Comment[]; ratings: Ratings };
/** GET /posts/:id; supported: a suggestion the viewer supports. */
export type PostDetail = PostThread & { is_mod: boolean; supported?: boolean };
/** A page of a post list. */
export type PostList = { posts: Post[]; next_offset: number | null };

/** A chart snapshot sent from the app to the member's account. */
export type Snapshot = { id: string; symbol: string; interval: string; created_at: number };

export type Me = {
  /** id: the account's own, for what the app keeps per account (account sync). */
  user: { id: string; name: string; role: string; created_at: number; banned_until: number | null; ban_reason: string | null; post_checked: boolean; bio: string };
  moderates: string[] | "all";
  follows: CommunityRef[];
  /** An administrator's: the address that gets an e-mail for each member's post and reply, or null (off). */
  mail_alerts?: string | null;
};

export type Sort = "useful" | "new";

export type HomeView = {
  since: number;
  visitor: boolean;
  posts: Post[];
  /** The latest posts from before `since`, newest first: the page has something to read on a quiet week. */
  earlier: Post[];
  counts: Partial<Record<PostType | "all", number>>;
  resolved: number;
  my_tickers: { id: string; title: string; fresh: number }[];
  record30: RecordTotals;
  resolving: { id: string; ticker: string; direction: Direction; author: string | null; status: IdeaStatus; entry: number; stop: number; target: number; expires: string; last_price: number | null }[];
  open_questions: { id: string; title: string; created_at: number; comment_count: number }[];
  /** The side box: the most supported open suggestions, and those shipped in the last 30 days. */
  suggestions?: Record<"open" | "shipped", { id: string; title: string; status: SuggestionStatus; supporters: number }[]>;
};

export type Quote = { last: number; change: number | null; change_pct: number | null };
/** The company behind a ticker. */
export type TickerReference = { name: string; exchange: string; sector: string; type: string };
export type TickerView = {
  community: { id: string; title: string; post_count: number; followed: boolean; belled: boolean };
  ticker: string;
  reference: TickerReference | null;
  quote: Quote | null;
  open_ideas: { id: string; title: string; author: string | null; author_record: TrackRecord | null; created_at: number; idea: Idea }[];
  positioning: { long: number; short: number; weighted_long_pct: number | null };
  resolved90: RecordTotals & { recent: { id: string; direction: Direction; status: IdeaStatus; result_r: number; resolved_at: number; author: string | null }[] };
  answered: { id: string; title: string; useful_count: number; answer_by: string | null }[];
};
export type Bar = { time: number; open: number; high: number; low: number; close: number };
export type TickerRow = { id: string; title: string; posts30: number; open_ideas: number };

/** A search query read in words: `$NVDA`, `type:post-mortem`, `outcome:stopped`, `by:name`, and text. */
export type SearchQuery = { terms: string[]; ticker: string | null; types: string[]; outcomes: string[]; author: string | null };
export type SearchResult = Post & { snippet: string };
export type SearchFacets = {
  type: Partial<Record<PostType, number>>;
  outcome: Partial<Record<"target" | "stopped" | "expired" | "open", number>>;
  posted: { week: number; "90d": number; any: number };
};
export type SearchView = { query: SearchQuery; total: number; facets: SearchFacets; results: SearchResult[]; next_offset: number | null };

export type Profile = {
  user: { name: string; bio: string; created_at: number; bot: boolean };
  record: RecordTotals;
  median_hold_days: number | null;
  first_resolved_at: number | null;
  curve: { at: number; r: number; result: number }[];
  outcomes: { target: number; stopped: number; expired: number };
  counts: Partial<Record<PostType | "replies", number>>;
  /** Readers' thumbs on the member's posts. */
  thumbs: { up: number; down: number };
  by_direction: (RecordTotals & { direction: Direction })[];
  tickers: { ticker: string; n: number }[];
  watching: boolean;
  own: boolean;
};
export type ProfileReply = { id: string; post_id: string; body: string; kind: ReplyKind | null; useful_count: number; created_at: number; post_title: string; community_id: string };

export type SuggestionsView = {
  suggestions: Post[];
  /** Ids of the listed suggestions the viewer supports. */
  supported: string[];
  counts: Partial<Record<SuggestionStatus | "open" | "all", number>>;
  next_offset: number | null;
};

/** A message sent through the website's contact form (administrators). */
export type ContactMessage = { id: string; kind: ContactKind; email: string | null; url: string; body: string; created_at: number; user_name: string | null };

export type QueueItem = {
  target_type: "post" | "comment";
  target_id: string;
  community_id: string;
  reports: number;
  first_at: number;
  content: { id: string; post_id?: string; title?: string; body: string; removed: number; locked?: number; author: string | null } | null;
  reasons: { reason: QueueReason; details: string; created_at: number }[];
};

/** A notification: a reply, a moderation decision, a new idea from a watched trader. */
export type Notice = {
  id: string;
  kind: NoticeKind;
  post_id: string | null;
  comment_id: string | null;
  actor: string | null;
  text: string;
  created_at: number;
  read_at: number | null;
  post_title: string | null;
  /** Where the post is (a new post's notice). */
  community_title: string | null;
};

/** A line of a community's public moderation log. */
export type LogEntry = { action: string; target_type: string; reason: string; created_at: number; post_id: string | null; post_title: string | null };
export type CommunityBan = { name: string; until: number; reason: string; created_at: number };

// ── Account sync (/sync) ────────────────────────────────────────────────

/** A saved key of the app at a revision of the account's copy; value null: removed. */
export type SyncItem = { key: string; rev: number; value: string | null };
/** The keys written after a revision; more: the answer was cut, read again from `rev`. */
export type SyncRead = { rev: number; epoch: number; items: SyncItem[]; more: boolean };
/** A write's result; caught_up: nothing else was written since the revision the writer had read. */
export type SyncWrite = { rev: number; epoch: number; caught_up: boolean };
