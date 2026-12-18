/*
 * Symbols carried by a drag (watchlist rows dragged out of the list): a chart takes them as compared symbols. The
 * drag holds them under its own type, so a drop target knows them before the drop (`carriesSymbols`).
 */
const SYMBOLS_TYPE = "application/x-opentrader-symbols";

/** Put `symbols` on a drag that starts; the drag may then copy as well as move. */
export function setDraggedSymbols(dt: DataTransfer, symbols: readonly string[]): void {
  if (!symbols.length) return;
  dt.setData(SYMBOLS_TYPE, JSON.stringify(symbols));
  dt.effectAllowed = "copyMove";
}

/** The drag over a target carries symbols. */
export const carriesSymbols = (dt: DataTransfer | null): boolean => !!dt && [...dt.types].includes(SYMBOLS_TYPE);

/** The symbols of a drop, none when it carries none. */
export function droppedSymbols(dt: DataTransfer | null): string[] {
  try {
    const v: unknown = JSON.parse(dt?.getData(SYMBOLS_TYPE) || "[]");
    return Array.isArray(v) ? v.filter((s): s is string => typeof s === "string" && s.trim() !== "") : [];
  } catch {
    return [];
  }
}
