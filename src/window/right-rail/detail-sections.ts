/*
 * The sections of the Details panel below the price: their order, which the user changes by dragging a section's
 * heading, saved with the panel's settings. The data plugin's fields are a section too: they move with the others but
 * show whenever the plugin gives some, so the settings menu does not list them.
 */

export const SECTION_IDS = ["themes", "moves", "keyStats", "plugin", "performance", "profile"] as const;
export type SectionId = (typeof SECTION_IDS)[number];
/** The sections the settings menu shows or hides. */
export type ToggledSection = Exclude<SectionId, "plugin">;

const isSection = (v: unknown): v is SectionId => typeof v === "string" && (SECTION_IDS as readonly string[]).includes(v);

/**
 * A saved order made whole: unknown and repeated ids dropped, a section it lacks (one added since it was saved) put
 * back after the section that comes before it by default.
 */
export function reviveOrder(raw: unknown): SectionId[] {
  const order: SectionId[] = [];
  for (const id of Array.isArray(raw) ? raw : []) if (isSection(id) && !order.includes(id)) order.push(id);
  SECTION_IDS.forEach((id, i) => {
    if (order.includes(id)) return;
    const before = SECTION_IDS.slice(0, i).reverse().find((b) => order.includes(b));
    order.splice(before ? order.indexOf(before) + 1 : 0, 0, id);
  });
  return order;
}

/** `order` with `id` moved before `before` (to the end with null). */
export function moveSection(order: readonly SectionId[], id: SectionId, before: SectionId | null): SectionId[] {
  const out = order.filter((x) => x !== id);
  const at = before === null || before === id ? -1 : out.indexOf(before);
  out.splice(at < 0 ? out.length : at, 0, id);
  return out;
}
