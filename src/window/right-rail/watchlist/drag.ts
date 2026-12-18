/*
 * Watchlist drag and drop: rows and section headers (the selection, or the
 * dragged item alone) moved inside the list, the insertion line, and the drag
 * image that follows the pointer. The symbols dragged out onto a chart are
 * compared there (ChartGrid).
 */
import { createSignal, onCleanup } from "solid-js";
import { watchlistStore, canMoveItems, canNestItems, canUnnestItems, isSectionId, sectionNameOf, withSectionContent } from "../../../data/watchlist-store";
import { levelOf } from "../../../data/watchlist";
import { isRtl } from "../../../components/reading-direction";
import { setDraggedSymbols } from "../../../data/symbol-drag";

/** Width of the list's start edge, the indent of a subsection's header: a subsection dragged there leaves its
 *  section. */
const OUT_EDGE_PX = 24;
import { type WatchlistCx } from "./context";
import type { Accessor } from "solid-js";

/** What createDrag adds to the watchlist context. */
export interface DragApi {
  dragAt: Accessor<{ x: number; y: number } | null>;
  dragIds: Accessor<string[]>;
  dropAfter: (id: string) => boolean;
  dropBefore: (id: string) => boolean;
  /** The section header the dragged sections go into. */
  dropInto: (id: string) => boolean;
  isDragging: (id: string) => boolean;
  onItemDragStart: (e: DragEvent, id: string) => void;
  onRowsDragEnd: () => void;
  onRowsDragOver: (e: DragEvent) => void;
  onRowsDrop: (e: DragEvent) => void;
}

export function createDrag(cx: WatchlistCx): DragApi {
  const { active, collapsed, groups, inListOrder, selectOnly, selectedIds, selection, shown } = cx;
  // ── Drag-and-drop reorder ── rows and section headers are dragged. A drag
  // that starts on a selected item moves the whole selection, in its order on
  // screen; on any other item it moves that item alone (and selects it). A
  // section moves with its rows and subsections (collapsed or not) and only
  // lands on a section boundary (`canMoveItems`); dropped on the lower half
  // of a section's header, it goes into that section as a subsection, at its
  // end (`canNestItems`; the header lights up). A subsection dragged to the
  // list's start edge leaves its section: a section right after it
  // (`canUnnestItems`; the line shows at that section's end). A sorted list is dragged like any other: the
  // move ends the sort and the order on screen is the list's order. `dragIds`
  // are the items in flight; `dropTarget` is the item the insertion line sits
  // on, before or after it, or the section they go into.
  const [dragIds, setDragIds] = createSignal<string[]>([]);
  // `lineAt`: the item the line shows under, when it is not `id` (a subsection dragged out of section `id`).
  const [dropTarget, setDropTarget] = createSignal<{ id: string; after: boolean; mode?: "into" | "out"; lineAt?: string } | null>(null);
  // The drag image: one line per item in flight, its top-left corner at the
  // pointer. It replaces the browser's own image (the row under the pointer).
  const [dragAt, setDragAt] = createSignal<{ x: number; y: number } | null>(null);
  const noDragImage = new Image();
  noDragImage.src = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
  const trackDrag = (e: DragEvent) => setDragAt({ x: e.clientX, y: e.clientY });
  const endDrag = () => {
    document.removeEventListener("dragover", trackDrag);
    setDragIds([]);
    setDropTarget(null);
    setDragAt(null);
  };
  onCleanup(() => document.removeEventListener("dragover", trackDrag));

  const onItemDragStart = (e: DragEvent, id: string) => {
    if (!selectedIds().has(id)) selectOnly(id);
    const a = active();
    // The items on screen in flight: a section's rows and subsections go with it.
    setDragIds(inListOrder(a ? withSectionContent(a, selection()) : selection()));
    setDragAt({ x: e.clientX, y: e.clientY });
    document.addEventListener("dragover", trackDrag);
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", isSectionId(id) ? sectionNameOf(id) : id);
      // Dropped on a chart, the symbols in flight are compared there.
      setDraggedSymbols(e.dataTransfer, dragIds().filter((x) => !isSectionId(x)));
      e.dataTransfer.setDragImage(noDragImage, 0, 0);
    }
  };
  // Container-level drag-over: the WHOLE list is a drop zone, so the no-drop
  // cursor never shows over gaps/padding. The target is the item under the
  // pointer (the closest one over a gap), before it in its top half, after it
  // in its bottom half. No line over a dragged item; a place the dragged items
  // cannot take keeps the last valid line.
  const onRowsDragOver = (e: DragEvent) => {
    const ids = dragIds();
    // A data plugin's list keeps the plugin's order.
    if (!ids.length || cx.locked()) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
    const container = e.currentTarget as HTMLElement;
    let el = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-item-id]") ?? null;
    if (!el) {
      let bestDist = Infinity;
      for (const c of container.querySelectorAll<HTMLElement>("[data-item-id]")) {
        const rect = c.getBoundingClientRect();
        const dist = Math.abs(e.clientY - (rect.top + rect.height / 2));
        if (dist >= bestDist) continue;
        bestDist = dist;
        el = c;
      }
    }
    const id = el?.dataset.itemId;
    if (!el || !id) return;
    const rect = el.getBoundingClientRect();
    const after = e.clientY >= rect.top + rect.height / 2;
    const box = container.getBoundingClientRect();
    if (isRtl() ? e.clientX > box.right - OUT_EDGE_PX : e.clientX < box.left + OUT_EDGE_PX) {
      const out = outOf(id, after, ids);
      if (out) {
        setDropTarget(out);
        return;
      }
    }
    if (ids.includes(id)) {
      setDropTarget(null);
      return;
    }
    if (after && canNestItems(groups(), ids, id)) setDropTarget({ id, after, mode: "into" });
    else if (canMoveItems(shown(), groups(), ids, id, after)) setDropTarget({ id, after });
  };
  const onRowsDrop = (e: DragEvent) => {
    const ids = dragIds();
    const t = dropTarget();
    if (ids.length && t) {
      e.preventDefault();
      watchlistStore.moveItems(ids, t.id, t.after, collapsed(), t.mode);
    }
    endDrag();
  };
  const onRowsDragEnd = () => endDrag();
  const isDragging = (id: string) => dragIds().includes(id);
  // Insertion line above (`drop-before`) or below (`drop-after`) an item.
  const dropBefore = (id: string) => {
    const t = dropTarget();
    return !!t && t.id === id && !t.after;
  };
  const dropAfter = (id: string) => {
    const t = dropTarget();
    if (!t) return false;
    return t.mode === "out" ? t.lineAt === id : t.id === id && t.after && t.mode !== "into";
  };
  // The section header the dragged sections go into.
  const dropInto = (id: string) => {
    const t = dropTarget();
    return !!t && t.id === id && t.mode === "into";
  };
  // A subsection dragged to the start edge over the item `id`: out of the
  // section holding that place (the section before a section's header in its
  // upper half), the line under that section's last item on screen.
  const outOf = (id: string, after: boolean, ids: string[]) => {
    const sh = shown();
    const top = (x: string) => isSectionId(x) && levelOf(groups().find((g) => g.name === sectionNameOf(x)) ?? { name: "", rows: [] }) === 1;
    let i = sh.indexOf(id);
    if (top(id) && !after) i--;
    while (i >= 0 && !top(sh[i])) i--;
    const parent = sh[i];
    const a = active();
    if (!parent || !a || !canUnnestItems(groups(), ids, parent)) return null;
    const block = new Set(withSectionContent(a, [parent]));
    const lineAt = sh.filter((x) => block.has(x) && !ids.includes(x)).pop() ?? parent;
    return { id: parent, after: true, mode: "out" as const, lineAt };
  };

  return { dragAt, dragIds, dropAfter, dropBefore, dropInto, isDragging, onItemDragStart, onRowsDragEnd, onRowsDragOver, onRowsDrop };
}
