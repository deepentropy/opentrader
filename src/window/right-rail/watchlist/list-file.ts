/*
 * Uploaded watchlist files ("Upload list…"): the text read into sections and
 * ungrouped rows, with the reference app's checks (#355).
 */
import { namedItem, sectionToken, type Group, type Row } from "../../../data/watchlist";
import { MAX_LIST_ITEMS } from "../../../data/watchlist-limit";
import { isSpreadSymbol, spreadShortName } from "../../../data/spread-symbol";

/** Largest file read, in KB. */
export const MAX_LIST_FILE_KB = 250;
/** Most symbols and sections a file may hold: as many as a list. */
export const MAX_LIST_FILE_ITEMS = MAX_LIST_ITEMS;

/** Why a file was refused: too big, not a list of symbols, too many symbols. */
export type ListFileError = "size" | "format" | "count";

/** A file larger than MAX_LIST_FILE_KB is not read. */
export const listFileTooBig = (bytes: number): boolean => bytes / 1024 > MAX_LIST_FILE_KB;

/** Parse an uploaded watchlist file into sections + ungrouped rows. Symbols
 *  are separated by commas, tabs or new lines (not spaces: a cell of several
 *  words stays one row); an item starting with `###` names a section, one
 *  starting with `####` a subsection of the section above it, and the symbols
 *  after it belong to it until the next one. Symbols before any section are
 *  ungrouped. Items may be bare ("AAPL"), exchange-qualified ("NASDAQ:AAPL")
 *  or formulas ("NASDAQ:AAPL/NASDAQ:MSFT"), and may take the name they are
 *  shown under ("BigCap=NVDA*2+AAPL*3", its case kept); dupes are dropped, and
 *  empty sections are discarded (a section is not empty when a subsection of
 *  it holds rows).
 *  Refused: text with control characters or no item ("format"), more than
 *  MAX_LIST_FILE_ITEMS items ("count"). */
export function parseWatchlistFile(text: string): { groups: Group[]; extras: Row[] } | { error: ListFileError } {
  if (/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/.test(text) || /^[\r\n\t,]*$/.test(text)) return { error: "format" };
  const items = text
    .split(/[\t\r\n,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (items.length > MAX_LIST_FILE_ITEMS) return { error: "count" };

  const seen = new Set<string>();
  const groups: Group[] = [];
  const extras: Row[] = [];
  let current = extras; // rows before the first section stay ungrouped
  for (const item of items) {
    const section = sectionToken(item);
    if (section) {
      // A subsection needs a section above it.
      const g: Group = section.level === 2 && groups.length ? { name: section.name.toUpperCase(), rows: [], level: 2 } : { name: section.name.toUpperCase(), rows: [] };
      groups.push(g);
      current = g.rows;
      continue;
    }
    const { symbol, name } = namedItem(item);
    // A formula ("NASDAQ:AAPL/NASDAQ:MSFT", "AAPL / MSFT") is kept without its spaces.
    const tok = symbol.toUpperCase();
    const ticker = isSpreadSymbol(tok) ? tok.replace(/\s+/g, "") : tok;
    if (!ticker || seen.has(ticker)) continue;
    seen.add(ticker);
    const short = isSpreadSymbol(ticker) ? spreadShortName(ticker) : ticker.includes(":") ? ticker.slice(ticker.indexOf(":") + 1) : ticker;
    current.push({ ticker, short, last: "—", changePercent: "0.00%", prePostChange: "0.00%", flag: null, ...(name ? { name } : {}) });
  }
  // A section is kept when it or one of its subsections holds rows (so a kept subsection keeps its section).
  const kept = groups.filter((g, i) => {
    if (g.rows.length) return true;
    if (g.level === 2) return false;
    for (let k = i + 1; k < groups.length && groups[k].level === 2; k++) if (groups[k].rows.length) return true;
    return false;
  });
  return { groups: kept, extras };
}
