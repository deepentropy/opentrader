/*
 * Linked Bar Replay (#439): tabs synced with the same colour (tab syncing) whose group has the "Bar Replay" channel on
 * share one replay, in this window and the app's other windows. A replay action of a linked tab (data/replay.ts
 * shares it) is done by the other linked tabs of this window at once and posted to the other windows, which do the
 * same with theirs. Each linked tab in replay also reports its next update time and its chart intervals: the tab
 * that plays steps to the earliest time, and every tab steps on an update interval that fits all the charts (a higher
 * timeframe forms from the lower one of another window).
 *
 * Actions of one tab are done in order (a step waits for the start before it), each tab on its own.
 */
import { applyReplayLink, replayLinkedChartsChanged, setReplayLink, type ReplayLinkAction } from "./replay";
import { groupChannels } from "./link-groups";
import { openChannel } from "./broadcast";
import type { LinkColor } from "../window/shell/tab-linking";

type Msg =
  | { kind: "action"; color: LinkColor; win: string; tab: string; action: ReplayLinkAction }
  | { kind: "next"; color: LinkColor; win: string; tab: string; time: number | null; intervals: string[] };

/** This window's tabs with their link colour, and the window's label. */
export type ReplayLinkSource = {
  tabs: () => { id: string; color?: LinkColor }[];
  win: string;
};

/** The colour of `tab` when its group shares Bar Replay, else null. */
function replayColor(source: ReplayLinkSource, tab: string): LinkColor | null {
  const color = source.tabs().find((t) => t.id === tab)?.color;
  return color && groupChannels(color).replay ? color : null;
}

export function initReplayLink(source: ReplayLinkSource): () => void {
  const bus = openChannel("ot:replay-link");
  /** What each linked tab in replay ("win/tab") reported last, by colour. */
  const reports = new Map<LinkColor, Map<string, { time: number | null; intervals: string[] }>>();
  /** Per tab of this window: the actions still being done. */
  const queues = new Map<string, Promise<void>>();

  const enqueue = (tab: string, run: () => unknown) => {
    const p = (queues.get(tab) ?? Promise.resolve()).then(run).catch(() => undefined);
    queues.set(tab, p as Promise<void>);
  };
  /** This window's tabs linked to `color` for replay, but `except`. */
  const linkedTabs = (color: LinkColor, except?: string) =>
    groupChannels(color).replay ? source.tabs().filter((t) => t.id !== except && t.color === color).map((t) => t.id) : [];
  const deliver = (color: LinkColor, action: ReplayLinkAction, except?: string) => {
    for (const id of linkedTabs(color, except)) enqueue(id, () => applyReplayLink(id, action));
  };
  const others = (color: LinkColor, own: string) => [...(reports.get(color) ?? new Map())].filter(([k]) => k !== own).map(([, r]) => r);
  const record = (color: LinkColor, key: string, time: number | null, intervals: string[]) => {
    let m = reports.get(color);
    if (!m) reports.set(color, (m = new Map()));
    const before = [...new Set(m.get(key)?.intervals ?? [])].sort().join();
    if (intervals.length === 0) m.delete(key);
    else m.set(key, { time, intervals });
    // Another chart interval in the group: every linked tab here checks its update interval.
    if ([...new Set(intervals)].sort().join() === before) return;
    for (const id of linkedTabs(color)) if (`${source.win}/${id}` !== key) enqueue(id, () => replayLinkedChartsChanged(id));
  };

  setReplayLink({
    share: (tab, action) => {
      const color = replayColor(source, tab);
      if (!color) return;
      deliver(color, action, tab);
      bus?.postMessage({ kind: "action", color, win: source.win, tab, action } satisfies Msg);
    },
    peerNext: (tab) => {
      const color = replayColor(source, tab);
      return color ? others(color, `${source.win}/${tab}`).flatMap((r) => (r.time === null ? [] : [r.time])) : [];
    },
    peerIntervals: (tab) => {
      const color = replayColor(source, tab);
      return color ? [...new Set(others(color, `${source.win}/${tab}`).flatMap((r) => r.intervals))] : [];
    },
    reportNext: (tab, time, intervals) => {
      const color = replayColor(source, tab);
      if (!color) return;
      record(color, `${source.win}/${tab}`, time, intervals);
      bus?.postMessage({ kind: "next", color, win: source.win, tab, time, intervals } satisfies Msg);
    },
  });

  const onMsg = (ev: MessageEvent) => {
    const m = ev.data as Msg | null;
    if (!m || m.win === source.win) return;
    if (m.kind === "next") record(m.color, `${m.win}/${m.tab}`, m.time, m.intervals);
    else if (m.kind === "action") deliver(m.color, m.action);
  };
  bus?.addEventListener("message", onMsg);
  return () => {
    bus?.removeEventListener("message", onMsg);
    bus?.close();
    setReplayLink(null);
  };
}
