/*
 * Where the studies of a chart are drawn and how they move: the pane a study's options give it, the options of a
 * study moved to a new pane, into another pane or out of a shared one, the stacking order of the panes (saved by the
 * chart, applied here by swapping panes), and the main series joining a study pane or leaving it for a pane of its
 * own. The first part is plain functions over the placed studies; PaneMoves applies them to the chart for
 * IndicatorController, which draws the studies and saves what the moves give.
 */
import type { IChartApi } from 'lightweight-charts';
import { MAIN_SOURCE_ID } from '../object-tree-sources';
import { MAIN_PANE_GROUP, cloneIndicatorOptions, type IndicatorOptions } from './indicator-options';
import type { PaneAllocator, PanedInstance } from './pane-allocator';
import { paneRanks } from './pane-order';
import type { StudySettings } from './study-settings';

/** A study or pane owner as far as its place goes (`owner`: a pane owner that is not a study). */
export type PlacedInstance = Pick<PanedInstance, 'paneIndex' | 'overlay' | 'group'> & { owner?: unknown };

/** The placed studies and pane owners of a chart by id, in add order. */
export type Placed = ReadonlyMap<string, PlacedInstance>;

/** The series left its pane (chart drag): the studies drawn over it stayed
 *  there in pane group `group` (their options changed: saved by the chart). */
export type SeriesMove = { from: number; group: string | null; ids: string[] };

/** Where its options place a study: over the series (`overlay`), else in the stacked pane of `group`. An overlay
 *  moved to its own pane ("Move to") is drawn like a pane study; a study moved to another pane (Object tree drag)
 *  joins it. `entryOverlay`: the study is drawn over the series by default. */
export function placementOf(id: string, entryOverlay: boolean, o: IndicatorOptions | undefined): { overlay: boolean; group: string | null } {
  const overlay = o?.paneGroup === MAIN_PANE_GROUP || (!o?.paneGroup && entryOverlay && !o?.ownPane);
  const group = overlay ? null : o?.paneGroup ?? id;
  return { overlay, group };
}

/** A pane group no other study uses: the study's id when free (and not
 *  `fresh`), else `<id>~own`, `<id>~own2`, ... */
export function ownGroup(instances: Placed, id: string, fresh = false): string {
  const used = new Set([...instances].filter(([k]) => k !== id).map(([, i]) => i.group));
  if (!fresh && !used.has(id)) return id;
  let g = `${id}~own`;
  for (let n = 2; used.has(g); n++) g = `${id}~own${n}`;
  return g;
}

/** Options of an overlay study moved to a new pane. */
export function newPaneOptionsOf(instances: Placed, id: string, current: IndicatorOptions): IndicatorOptions {
  const options = { ...current, ownPane: true };
  delete options.paneGroup;
  // A scale belongs to its pane: the new pane gives it one.
  delete options.scale;
  // Other studies may still use its id as their pane group (they joined
  // its former pane): a group of its own then.
  const own = ownGroup(instances, id);
  if (own !== id) options.paneGroup = own;
  return cloneIndicatorOptions(options);
}

/** Options of a study out of the stacked pane it shares, into a pane of its own. */
export function ownPaneOptionsOf(instances: Placed, id: string, current: IndicatorOptions): IndicatorOptions {
  // A group of its own: the studies left behind keep the pane's group.
  const options = { ...current, ownPane: false, paneGroup: ownGroup(instances, id, true) };
  delete options.scale;
  return cloneIndicatorOptions(options);
}

/** Options of a study moved into the existing pane `paneIndex` (the price pane `mainPane` or a study pane); null
 *  when that pane has no group to join. `entryOverlay`: the study is drawn over the series by default. */
export function paneOptionsOf(instances: Placed, mainPane: number, paneIndex: number, entryOverlay: boolean, current: IndicatorOptions): IndicatorOptions | null {
  const options = { ...current, ownPane: false };
  delete options.paneGroup;
  delete options.scale;
  if (paneIndex === mainPane) {
    if (!entryOverlay) options.paneGroup = MAIN_PANE_GROUP;
  } else {
    const mate = [...instances.values()].find((i) => !i.overlay && i.paneIndex === paneIndex);
    if (!mate?.group) return null;
    options.paneGroup = mate.group;
  }
  return cloneIndicatorOptions(options);
}

/** Pane ids sorted by the pane index `at` gives each pane: the stacked studies and pane owners, the panes about to
 *  be taken (`extra`), and `_series` for the price pane `mainPane` unless the series shares a pane (`shares`). */
export function orderByPane(instances: Placed, mainPane: number, shares: boolean, extra: [string, number][], at: (paneIndex: number) => number): string[] {
  const list: [string, number][] = [...instances].filter(([, inst]) => !inst.overlay).map(([id, inst]) => [id, at(inst.paneIndex)]);
  // Panes about to be taken (a compared symbol staying where the series was).
  list.push(...extra.filter(([id]) => !instances.has(id)));
  if (!shares) list.push([MAIN_SOURCE_ID, at(mainPane)]);
  return list.sort((a, b) => a[1] - b[1]).map(([id]) => id);
}

/** The pane order with `id` (a study moved to a new pane) right below the price pane, or right above it. */
export function orderNextToPricePane(instances: Placed, mainPane: number, shares: boolean, id: string, above: boolean): string[] {
  const list: [string, number][] = [...instances].filter(([k, inst]) => k !== id && !inst.overlay).map(([k, inst]) => [k, inst.paneIndex]);
  if (!shares) list.push([MAIN_SOURCE_ID, mainPane]);
  list.sort((a, b) => a[1] - b[1]);
  const at = above ? list.findIndex(([, i]) => i >= mainPane) : list.findIndex(([, i]) => i > mainPane);
  const ids = list.map(([k]) => k);
  ids.splice(at < 0 ? ids.length : at, 0, id);
  return ids;
}

/** The stacking order once study `id` is drawn in pane `paneIndex` (`overlay`: over the series there): it comes
 *  after what that pane holds, over the series it is not in the order. */
export function orderAfterMove(instances: Placed, mainPane: number, id: string, paneIndex: number, overlay: boolean): string[] {
  const list: [string, number][] = [...instances].filter(([k, inst]) => k !== id && !inst.overlay).map(([k, inst]) => [k, inst.paneIndex]);
  if (!overlay) list.push([id, paneIndex]);
  if (!list.some(([, i]) => i === mainPane)) list.push([MAIN_SOURCE_ID, mainPane]);
  return list.sort((a, b) => a[1] - b[1]).map(([k]) => k);
}

/** One id per pane, top to bottom, for the studies `ids` (list order): the saved order `saved` first; the others
 *  follow (the price pane unless the series shares a pane, the studies in list order, then the other pane owners in
 *  add order). */
export function stackedPanes(instances: Placed, ids: string[], saved: string[], shares: boolean): string[] {
  // The persisted order first; the others follow (the price pane, the
  // studies in list order, then the other pane owners in add order).
  const rest = [
    ...(shares ? [] : [MAIN_SOURCE_ID]),
    ...ids.filter((id) => {
      const inst = instances.get(id);
      return !!inst && !inst.overlay && !inst.owner;
    }),
    ...[...instances].filter(([, inst]) => !!inst.owner).map(([id]) => id),
  ];
  const order = paneRanks(rest, saved);
  // One entry per pane: the first of the ids sharing it.
  const groups = new Set<string | null>();
  return order.filter((id) => {
    const g = id === MAIN_SOURCE_ID ? MAIN_PANE_GROUP : instances.get(id)!.group;
    if (groups.has(g)) return false;
    groups.add(g);
    return true;
  });
}

/** A study or pane owner the moves place: its pane, and for a study the layer told when it leaves the price pane. */
export type MovedInstance = PanedInstance & {
  layer: { setPricePane(on: boolean, scaleIds: () => { price: string; pane: string }): void };
};

/** What the moves need from the controller. */
export interface PaneMovesHost {
  /** Scale ids the studies' series take (IndicatorHost.scaleIds). */
  scaleIds(): { price: string; pane: string };
  /** The price pane moved or the series joined / left a study pane (IndicatorHost.mainPaneMoved). */
  mainPaneMoved(): void;
  /** The studies left in the series' former pane are drawn again there. */
  redrawLeftBehind(left: SeriesMove): void;
}

export class PaneMoves {
  /** Pane group of the study pane the main series shares (chart drag onto
   *  that pane); null = the series has a pane of its own. */
  seriesGroup: string | null = null;
  /** Stacked panes order (study and pane-owner ids, top to bottom); ids not
   *  listed follow, studies before pane owners. */
  private paneOrder: string[] = [];
  private lastIds: string[] = [];

  constructor(
    private readonly chart: IChartApi,
    private readonly instances: ReadonlyMap<string, MovedInstance>,
    private readonly panes: PaneAllocator,
    private readonly settings: StudySettings,
    private readonly host: PaneMovesHost,
  ) {}

  // ── Where a study or pane owner is drawn ────────────────────────────────

  /** Where a study added to the chart is drawn: over the series, in the pane of its group (the series' pane when the
   *  series shares that group's pane), else in a stacked pane claimed for it. */
  studyPlace(id: string, entryOverlay: boolean): { overlay: boolean; group: string | null; paneIndex: number } {
    const { overlay, group } = placementOf(id, entryOverlay, this.settings.options.get(id));
    const mate = overlay ? undefined : [...this.instances.values()].find((i) => !i.overlay && i.group === group);
    // The pane the series shares: its studies join the series' pane.
    const paneIndex = overlay || group === this.seriesGroup ? this.panes.mainPane : mate ? mate.paneIndex : this.panes.claim();
    return { overlay, group, paneIndex };
  }

  /** Where a pane owner that is not a study (a compared symbol in "New pane") is drawn; `withSeries`: in the pane of
   *  the series, which was dropped into its pane. */
  ownerPlace(id: string, joinGroup?: string): { paneIndex: number; group: string; withSeries: boolean } {
    // The pane of a group it joins ("Move to ▸ Existing pane"), else studies
    // already in its group (they stayed with it in the pane the series left),
    // or the pane kept for it there: that pane.
    const joined = joinGroup ? [...this.instances.entries()].find(([k, i]) => k !== id && !i.overlay && i.group === joinGroup)?.[1] : undefined;
    const group = joined ? joinGroup! : id;
    const mate = joined ?? [...this.instances.values()].find((i) => !i.overlay && i.group === id);
    const reserved = this.panes.unreserve(id);
    let paneIndex: number;
    // The series was dropped into its pane: the series' pane.
    if (id === this.seriesGroup) return { paneIndex: this.panes.mainPane, group: id, withSeries: true };
    if (mate) paneIndex = mate.paneIndex;
    else if (reserved && this.chart.panes().includes(reserved)) {
      paneIndex = this.chart.panes().indexOf(reserved);
      reserved.setPreserveEmptyPane(false);
      this.panes.markUsed(paneIndex);
    } else paneIndex = this.panes.claim();
    return { paneIndex, group, withSeries: false };
  }

  // ── Stacking order ──────────────────────────────────────────────────────

  /** Persisted stacking order (pane controls move up / down; add order of
   *  study panes and compared symbols in "New pane"). */
  setPaneOrder(order: string[]): void {
    this.paneOrder = order;
    this.orderPanes(this.lastIds);
  }

  /** Re-apply the stacking order (panes drawn after the last sync). */
  applyPaneOrder(): void {
    this.orderPanes(this.lastIds);
  }

  /** The studies of the chart are `ids` now (list order): their panes take their places. */
  orderFor(ids: string[]): void {
    this.lastIds = ids;
    this.orderPanes(ids);
  }

  /** Pane ids, top to bottom (pane index order): the stacked studies and
   *  pane owners, and `_series` for the price pane when the series has a
   *  pane of its own. */
  stackedOrder(extra: [string, number][] = []): string[] {
    return this.orderByPane(extra, (i) => i);
  }

  /** The pane order once panes `a` and `b` are swapped (pane controls: move pane up / down): the chart swaps them
   *  when the order is saved. */
  stackedOrderAfterSwap(a: number, b: number): string[] {
    return this.orderByPane([], (i) => (i === a ? b : i === b ? a : i));
  }

  /** Pane ids sorted by the pane index `at` gives each pane. */
  private orderByPane(extra: [string, number][], at: (paneIndex: number) => number): string[] {
    return orderByPane(this.instances, this.panes.mainPane, this.panes.seriesShares(), extra, at);
  }

  /** The pane order with `id` (a study moved to a new pane) right below the price pane (`above`: right above it,
   *  "Move to ▸ New pane above"). */
  orderNextToPricePane(id: string, above: boolean): string[] {
    return orderNextToPricePane(this.instances, this.panes.mainPane, this.panes.seriesShares(), id, above);
  }

  /** The stacking order once study `id` is drawn in pane `paneIndex` with `options` (a move saved before it is
   *  drawn): it comes after what that pane holds, over the series it is not in the order. */
  stackedOrderAfterMove(id: string, paneIndex: number, options: IndicatorOptions, entryOverlay: boolean): string[] {
    return orderAfterMove(this.instances, this.panes.mainPane, id, paneIndex, placementOf(id, entryOverlay, options).overlay);
  }

  /** Panes in list order (the order a fresh load gives): a study put back in
   *  the middle of the list (undo of a removal) opens at the bottom, then
   *  moves up to its place. The price pane is first unless the saved order
   *  places it. Panes not drawn yet are left. */
  private orderPanes(ids: string[]): void {
    const stacked = stackedPanes(this.instances, ids, this.paneOrder, this.panes.seriesShares());
    const n = this.chart.panes().length;
    stacked.forEach((id, want) => {
      const cur = id === MAIN_SOURCE_ID ? this.panes.mainPane : this.instances.get(id)!.paneIndex;
      if (cur !== want && cur < n && want < n) this.panes.swap(cur, want);
    });
  }

  // ── A study to another pane ─────────────────────────────────────────────

  /** "Move to" is available for a study drawn over the price series (the
   *  price pane holds the series and it: more than one source). */
  canMoveToNewPane(id: string): boolean {
    const inst = this.instances.get(id);
    return !!inst && !inst.owner && inst.overlay;
  }

  /** Options of an overlay study moved to a new pane (the caller saves them with the pane in the stacking order;
   *  the study is drawn there from the saved options), or null when it cannot move. */
  newPaneOptions(id: string): IndicatorOptions | null {
    if (!this.canMoveToNewPane(id)) return null;
    return newPaneOptionsOf(this.instances, id, this.settings.optionsOf(id));
  }

  /** Options of a study out of a pane it shares (with the series or other studies) into a new pane of its own (a
   *  chart drag dropped on the time axis, "Move to ▸ New pane"); the caller places the pane and saves the options.
   *  Null when it is alone in its pane. */
  unmergeOptions(id: string): IndicatorOptions | null {
    const inst = this.instances.get(id);
    if (!inst || inst.owner) return null;
    if (inst.overlay) return this.newPaneOptions(id);
    // Alone in its pane: nothing to leave (the series counts as a mate).
    if (this.panes.idsInPane(inst.paneIndex).length < 2 && inst.paneIndex !== this.panes.mainPane) return null;
    return ownPaneOptionsOf(this.instances, id, this.settings.optionsOf(id));
  }

  /** Options of a study moved into the existing pane `paneIndex` (the price pane or a study pane; Object tree or
   *  chart drag): drawn there from the saved options, next to what the pane holds; its former pane closes when it
   *  was alone in it. Null when it cannot move. */
  paneOptions(id: string, paneIndex: number, entryOverlay: boolean): IndicatorOptions | null {
    const inst = this.instances.get(id);
    if (!inst || inst.owner || inst.paneIndex === paneIndex) return null;
    return paneOptionsOf(this.instances, this.panes.mainPane, paneIndex, entryOverlay, this.settings.optionsOf(id));
  }

  // ── The main series in a study pane ─────────────────────────────────────

  /** The study pane group the series was dropped into has no study on the
   *  chart any more (removed): the saved place can be dropped. */
  seriesGroupGone(): boolean {
    return this.seriesGroup !== null && ![...this.instances.values()].some((i) => i.group === this.seriesGroup);
  }

  /** The saved place of the series (a chart load): the pane group of the
   *  study pane it shares, null = its own pane. Studies of that group added
   *  later open in the series' pane. */
  setSeriesGroup(group: string | null): void {
    if (group === this.seriesGroup) return;
    if (group === null) {
      if (this.panes.seriesShares()) this.unmergeSeriesToNewPane();
      else this.seriesGroup = null;
      return;
    }
    const members = [...this.instances.values()].filter((i) => !i.overlay && i.group === group);
    // Drawn in another pane: the series moves into theirs.
    if (members.length && members[0].paneIndex !== this.panes.mainPane) {
      this.mergeSeriesInto(members[0].paneIndex, group);
      return;
    }
    this.seriesGroup = group;
  }

  /** The main series can join stacked pane `paneIndex` (chart drag onto it). */
  canMergeSeriesTo(paneIndex: number): boolean {
    if (paneIndex === this.panes.mainPane || paneIndex < 0 || paneIndex >= this.chart.panes().length) return false;
    return [...this.instances.values()].some((i) => !i.overlay && i.paneIndex === paneIndex && i.group !== null);
  }

  /** The main series dropped on study pane `paneIndex` (chart drag,
   *  reference rules): it joins that pane, on the pane's price scale when it
   *  shows prices, else on a scale of its own (main pane hook). The studies
   *  drawn over it stay in its former pane (`stay` = the pane group they
   *  form there, e.g. a compared symbol staying too); that pane closes when
   *  nothing is left in it. Null when it cannot move. */
  mergeSeriesToPane(paneIndex: number, stay?: string): SeriesMove | null {
    if (!this.canMergeSeriesTo(paneIndex)) return null;
    const lead = [...this.instances.values()].find((i) => !i.overlay && i.paneIndex === paneIndex)!;
    return this.mergeSeriesInto(paneIndex, lead.group!, stay);
  }

  /** The series shares its pane (studies drawn over it, the studies of the
   *  pane it was dropped into, or `others` = compared symbols over it): a
   *  drop on the time axis takes it to a new pane at the bottom. */
  seriesPaneShared(others = false): boolean {
    return others || this.panes.seriesShares() || [...this.instances.values()].some((i) => i.overlay);
  }

  private mergeSeriesInto(paneIndex: number, group: string, stay?: string): SeriesMove {
    const panes = this.chart.panes();
    const from = panes[this.panes.mainPane];
    // The former pane stays while the series leaves (indices kept), then
    // closes when left empty.
    const kept = from?.preserveEmptyPane() ?? false;
    from?.setPreserveEmptyPane(true);
    const left = this.leaveStudiesBehind(stay);
    this.seriesGroup = group;
    this.panes.mainPane = paneIndex;
    this.panes.resetUsed();
    this.host.redrawLeftBehind(left);
    this.host.mainPaneMoved();
    if (from) {
      from.setPreserveEmptyPane(kept);
      const at = this.chart.panes().indexOf(from);
      if (stay && !left.ids.length && at >= 0) this.panes.reserve(stay, from);
      else if (at >= 0 && from.getSeries().length === 0) {
        try { this.chart.removePane(at); } catch { /* race with teardown */ }
        this.panes.reindex(panes);
      }
    }
    return left;
  }

  /** The series out of its shared pane into a new pane at the bottom (chart
   *  drag onto the time axis); what it shared the pane with stays there
   *  (`stay` as for {@link mergeSeriesToPane}). Null when it has the pane to
   *  itself. */
  unmergeSeriesToNewPane(stay?: string): SeriesMove | null {
    if (!this.seriesPaneShared(!!stay)) return null;
    const from = this.chart.panes()[this.panes.mainPane];
    const left = this.leaveStudiesBehind(stay);
    this.seriesGroup = null;
    // A pane of its own, below the others (and below panes not drawn yet).
    const n = this.chart.panes().length;
    let at = n;
    for (const i of this.instances.values()) if (!i.overlay) at = Math.max(at, i.paneIndex + 1);
    while (this.chart.panes().length <= at) this.chart.addPane(true);
    this.panes.mainPane = at;
    this.panes.resetUsed();
    this.host.redrawLeftBehind(left);
    if (stay && !left.ids.length && from) this.panes.reserve(stay, from);
    this.host.mainPaneMoved();
    // Kept while empty only until the series is there.
    for (const p of this.chart.panes().slice(n)) p.setPreserveEmptyPane(false);
    return left;
  }

  /** The studies drawn over the series stay in its pane as the studies of a
   *  pane of their own (group `stay`, else the first of them leads; price
   *  studies share its scale). Their options change (saved by the chart). */
  private leaveStudiesBehind(stay?: string): SeriesMove {
    const ids = [...this.instances].filter(([, i]) => i.overlay && !i.owner).map(([id]) => id);
    const from = this.panes.mainPane;
    if (!ids.length) return { from, group: stay ?? null, ids };
    // In a study pane the series shares, they join that pane's studies.
    const shared = [...this.instances.values()].find((i) => !i.overlay && i.paneIndex === from)?.group ?? null;
    const group = shared ?? stay ?? ownGroup(this.instances, ids[0]);
    for (const id of ids) {
      const inst = this.instances.get(id)!;
      const options = { ...this.settings.optionsOf(id), ownPane: false, paneGroup: group };
      delete options.scale;
      this.settings.setOptions(id, options);
      inst.overlay = false;
      inst.group = group;
      inst.layer.setPricePane(false, () => this.host.scaleIds());
    }
    return { from, group, ids };
  }
}
