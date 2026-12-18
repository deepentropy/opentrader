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

/** The items of a list's text, in order: symbols separated by commas, tabs
 *  or new lines (not spaces: a cell of several words stays one row). An item
 *  starting with `###` names a section, one starting with `####` a subsection
 *  of the section above it: they come back as rows whose ticker is that text,
 *  upper-cased (`###TECH`). Symbols may be bare ("AAPL"), exchange-qualified
 *  ("NASDAQ:AAPL") or formulas ("NASDAQ:AAPL/NASDAQ:MSFT", kept without
 *  spaces), and may take the name they are shown under ("BigCap=NVDA*2+AAPL*3",
 *  its case kept). */
export function listTextItems(text: string): Row[] {
  return text
    .split(/[\t\r\n,]+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .flatMap((item): Row[] => {
      const section = sectionToken(item);
      if (section) return section.name ? [rowOf(`${section.level === 2 ? "####" : "###"}${section.name.toUpperCase()}`)] : [];
      const { symbol, name } = namedItem(item);
      const tok = symbol.toUpperCase();
      const ticker = isSpreadSymbol(tok) ? tok.replace(/\s+/g, "") : tok;
      return ticker ? [{ ...rowOf(ticker), ...(name ? { name } : {}) }] : [];
    });
}

function rowOf(ticker: string): Row {
  const short = isSpreadSymbol(ticker) ? spreadShortName(ticker) : ticker.includes(":") ? ticker.slice(ticker.indexOf(":") + 1) : ticker;
  return { ticker, short, last: "—", changePercent: "0.00%", prePostChange: "0.00%", flag: null };
}

/** A list's items as text, in the form `listTextItems` reads: one item per
 *  line, `###NAME` / `####NAME` for a section / subsection, `Name=SYMBOL` for
 *  a row shown under a name. */
export function listText(items: readonly (Row | Group)[]): string {
  return items
    .map((it) => ("rows" in it ? `${it.level === 2 ? "####" : "###"}${it.name}` : it.name ? `${it.name}=${it.ticker}` : it.ticker))
    .join("\n");
}

/** Parse an uploaded watchlist file into sections + ungrouped rows (items as
 *  `listTextItems` reads them). The symbols after a section header belong to
 *  it until the next one; symbols before any section are ungrouped; a
 *  subsection needs a section above it. Dupes are dropped, and empty sections
 *  are discarded (a section is not empty when a subsection of it holds rows).
 *  Refused: text with control characters or no item ("format"), more than
 *  MAX_LIST_FILE_ITEMS items ("count"). */
export function parseWatchlistFile(text: string): { groups: Group[]; extras: Row[] } | { error: ListFileError } {
  if (/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/.test(text) || /^[\r\n\t,]*$/.test(text)) return { error: "format" };
  const items = listTextItems(text);
  if (items.length > MAX_LIST_FILE_ITEMS) return { error: "count" };

  const seen = new Set<string>();
  const groups: Group[] = [];
  const extras: Row[] = [];
  let current = extras; // rows before the first section stay ungrouped
  for (const item of items) {
    const section = sectionToken(item.ticker);
    if (section) {
      const g: Group = section.level === 2 && groups.length ? { name: section.name, rows: [], level: 2 } : { name: section.name, rows: [] };
      groups.push(g);
      current = g.rows;
      continue;
    }
    if (seen.has(item.ticker)) continue;
    seen.add(item.ticker);
    current.push(item);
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
