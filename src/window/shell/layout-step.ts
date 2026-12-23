/*
 * A tab and the saved layout it shows, when the layout may also be saved on another computer (account sync) or in
 * another window: who changed what since the two were last in step, and so what Autosave does.
 *
 * Both sides are compared part by part (the charts, the sync toggles, the drawings of each scope), as fingerprints: the
 * tab keeps the ones of its last step (`TabChart.layoutStep`), so the answer is known after a restart too.
 */

/** Fingerprint of each part of a snapshot (data/layout-store.ts `layoutParts`): `charts`, `sync`, `drawings` (it holds
 *  drawings) and `d:<scope>` for each list of drawings that is not empty. */
export type LayoutParts = Record<string, string>;

export type LayoutStep = {
  layoutId: string;
  /** The tab's chart when it was last in step with the layout, and the save of the layout known here then. */
  live: LayoutParts;
  saved: LayoutParts;
  /** The chart is not that save, though nothing was changed here since (another tab of this window saved the layout,
   *  or the chart does not read exactly as the layout it opened): only a change made here is saved. */
  apart?: true;
  /** Never seen in step (a tab kept by an earlier version): either side may be the newer one. */
  unsure?: true;
};

/** What to do: nothing (in step, or nothing of ours to save), save the chart, load the layout, or ask which to keep. */
export type LayoutAction = "same" | "wait" | "save" | "load" | "ask";

/** A 53-bit hash of a text (cyrb53), enough to tell two states of one layout apart. */
export function hash(text: string): string {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}

/** Snapshots saved by earlier versions may lack the drawings or the sync toggles: nothing to compare then. */
function differs(a: LayoutParts, b: LayoutParts, part: string): boolean {
  if (part === "sync") return a.sync !== undefined && b.sync !== undefined && a.sync !== b.sync;
  if (part.startsWith("d:")) return !!a.drawings && !!b.drawings && a[part] !== b[part];
  return part !== "drawings" && a[part] !== b[part];
}

/** The drawings synced globally are kept (and sent to the other windows and computers) by symbol, whatever the layout
 *  does: they are never a reason to load a layout or to ask. */
const travelsAlone = (part: string) => part.startsWith("d:") && !/^d:[lp]:[^:]*:/.test(part);

export function layoutAction(step: LayoutStep, live: LayoutParts, saved: LayoutParts): LayoutAction {
  const open = [...new Set([live, saved].flatMap(Object.keys))].filter((p) => differs(live, saved, p));
  if (!open.length) return "same";
  const own = open.filter((p) => !travelsAlone(p));
  const here = (p: string) => differs(live, step.live, p);
  const there = (p: string) => differs(saved, step.saved, p);
  if (step.unsure) {
    if (own.length) return open.some(here) || open.some(there) ? "ask" : "wait";
  } else if (own.some(there)) return own.some(here) ? "ask" : "load";
  // The layout holds the save known here: every difference was made here. Else only a change made since is saved.
  return (!step.apart && !open.some(there)) || open.some(here) ? "save" : "wait";
}

/** A stored step read back (dropped when malformed). */
export function reviveLayoutStep(raw: unknown): LayoutStep | undefined {
  const r = raw as LayoutStep | null | undefined;
  const parts = (p: unknown) => !!p && typeof p === "object" && Object.values(p).every((v) => typeof v === "string");
  if (!r || typeof r.layoutId !== "string" || !parts(r.live) || !parts(r.saved)) return undefined;
  return { layoutId: r.layoutId, live: r.live, saved: r.saved, ...(r.apart === true ? { apart: true } : {}), ...(r.unsure === true ? { unsure: true } : {}) };
}
