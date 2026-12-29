/*
 * Lists read a page at a time: the address carries `offset`, the query reads
 * one row past the page, and the answer says where the next page starts.
 */

/** The `offset` of a list's address: 0 or more; `max`: how deep the list may be read. */
export function readOffset(url: URL, max = Infinity): number {
  return Math.max(0, Math.min(max, Number(url.searchParams.get("offset")) || 0));
}

/** Rows read one past the page (LIMIT size + 1): the page, and the next one's offset (null: this is the last). */
export function pageOf<T>(rows: T[], offset: number, size: number): { page: T[]; next_offset: number | null } {
  return { page: rows.slice(0, size), next_offset: rows.length > size ? offset + size : null };
}
