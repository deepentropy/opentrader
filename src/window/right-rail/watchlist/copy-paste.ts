/*
 * Watchlist copy and paste (Ctrl+C / Ctrl+V and the menus' Copy / Paste): the
 * selected items go to the system clipboard as text, in the form of an
 * uploaded list (`###NAME` sections, `####NAME` subsections, `Name=SYMBOL`
 * named rows), a section with its rows and subsections. A paste reads that
 * text (from any list, or symbols copied elsewhere) into the open list, after
 * the selection.
 */
import { onCleanup, onMount } from "solid-js";
import type { Group, Row } from "../../../data/watchlist";
import { sectionToken } from "../../../data/watchlist";
import { isSectionId, listItems, sectionNameOf, watchlistStore, withSectionContent, type AddAnchor } from "../../../data/watchlist-store";
import { readClipboardText, writeSystemClipboard } from "../../../data/clipboard";
import { formatted, translatePlural } from "../../../i18n/translator";
import { isSpreadSymbol } from "../../../data/spread-symbol";
import { listText, listTextItems } from "./list-file";
import { type WatchlistCx } from "./context";

/** What createCopyPaste adds to the watchlist context. */
export interface CopyPasteApi {
  /** Copy the items `ids` (a section with its rows and subsections). */
  copyItems: (ids: string[]) => void;
  /** Paste the clipboard's text after the selection (the menus' Paste); `atEnd`: at the end of the list (the menu
   *  opened under the last row). */
  pasteFromClipboard: (atEnd?: boolean) => void;
  /** Whether a paste can add to the open list. */
  canPaste: () => boolean;
}

export function createCopyPaste(cx: WatchlistCx): CopyPasteApi {
  const { active, groups, highlightRows, inListOrder, selection, showToast } = cx;

  const copyItems = (ids: string[]) => {
    const a = active();
    if (!a || !ids.length) return;
    const items = withSectionContent(a, ids).flatMap((id): (Row | Group)[] => {
      if (isSectionId(id)) return a.groups.filter((g) => g.name === sectionNameOf(id));
      const r = [...a.extras, ...a.groups.flatMap((g) => g.rows)].find((x) => x.ticker === id);
      return r ? [r] : [];
    });
    if (!items.length) return;
    writeSystemClipboard(listText(items));
    const n = items.filter((it) => !("rows" in it)).length;
    showToast(formatted(translatePlural(n, { one: "{0} symbol copied", other: "{0} symbols copied" })));
  };

  const canPaste = () => !cx.locked() && !cx.inDeleted();

  // Where the pasted items go: after the last selected item; a paste holding
  // sections after the end of the section holding it (so the pasted sections
  // take no rows of it), before the first section for a row with no section;
  // the end of the list when nothing is selected.
  const anchorFor = (withSections: boolean): AddAnchor => {
    const a = active();
    const picked = inListOrder(selection());
    const last = picked[picked.length - 1];
    if (!a || !last) return null;
    const sectionOf = (id: string) => groups().find((g) => g.rows.some((r) => r.ticker === id))?.name ?? null;
    if (!withSections) return isSectionId(last) ? { section: sectionNameOf(last) } : { section: sectionOf(last), after: last };
    const items = listItems(a);
    // The section (not subsection) holding the last selected item.
    let top: string | null = null;
    for (const id of items.slice(0, items.indexOf(last) + 1)) {
      if (!isSectionId(id)) continue;
      const g = groups().find((x) => x.name === sectionNameOf(id));
      if (g?.level !== 2) top = id;
    }
    if (top == null) {
      const lastExtra = a.extras[a.extras.length - 1]?.ticker;
      return lastExtra ? { section: null, after: lastExtra } : { section: null };
    }
    const block = withSectionContent(a, [top]);
    const end = block[block.length - 1];
    return { section: isSectionId(end) ? sectionNameOf(end) : sectionOf(end), after: end };
  };

  const pasteText = (text: string, atEnd = false) => {
    if (!canPaste()) return;
    // A pasted word with spaces is not a symbol (a formula may hold spaces).
    const items = listTextItems(text).filter((r) => sectionToken(r.ticker) || !/\s/.test(r.ticker) || isSpreadSymbol(r.ticker));
    if (!items.length) return;
    const added = watchlistStore.addSymbols(items, atEnd ? null : anchorFor(items.some((r) => sectionToken(r.ticker))));
    if (added?.length) highlightRows(added);
  };

  const pasteFromClipboard = (atEnd = false) => {
    void readClipboardText().then((t) => {
      if (t) pasteText(t, atEnd);
    });
  };

  // Ctrl+V while the list has the focus: the paste event carries the
  // clipboard. Taken on the way down, so the chart's own paste (drawings)
  // does not run as well.
  onMount(() => {
    const onPaste = (e: ClipboardEvent) => {
      const el = cx.rowsEl;
      if (!el || !el.contains(document.activeElement)) return;
      const t = document.activeElement as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      const text = e.clipboardData?.getData("text/plain");
      if (!text) return;
      e.preventDefault();
      e.stopPropagation();
      pasteText(text);
    };
    document.addEventListener("paste", onPaste, true);
    onCleanup(() => document.removeEventListener("paste", onPaste, true));
  });

  return { canPaste, copyItems, pasteFromClipboard };
}
