/*
 * Dates, numbers and durations shown in the interface, written by the interface language (#288): each language gives
 * its locales and chart date patterns in its registry entry (languages.ts). English keeps the app's formats
 * ("Sep 10, 2003", "1,250.5", the chart's "Mon 26 Oct '26"); the call sites keep their Intl options, the language
 * only changes the locale.
 *
 * Prices and values keep the decimals of their symbol or study; a language writing numbers with other marks than
 * English ("1 234,5") has them put in by `localNumber` where the text is shown (the chart's scales and legends, the
 * watchlist, the screener).
 */
import { activeFormats, formatted, translate, translatePlural, translateWith } from "./translator";

const dateFormats = new Map<string, Intl.DateTimeFormat>();
const numberFormats = new Map<string, Intl.NumberFormat>();

/** A date formatter of the interface language, one per (locale, options, zone). */
export function dateFormat(options: Intl.DateTimeFormatOptions, timeZone?: string): Intl.DateTimeFormat {
  const locale = activeFormats().dateLocale;
  const key = `${locale}|${JSON.stringify(options)}|${timeZone ?? ""}`;
  let f = dateFormats.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat(locale, timeZone ? { ...options, timeZone } : options);
    dateFormats.set(key, f);
  }
  return f;
}

/** A date written out in the interface language: `dateText(ms, { month: "short", day: "numeric", year: "numeric" })`. */
export function dateText(date: Date | number, options: Intl.DateTimeFormatOptions, timeZone?: string): string {
  return formatted(dateFormat(options, timeZone).format(date));
}

/** Words listed in the interface language: "Notification, Sound" (no "and"; "通知、声音" in Chinese). */
export function listText(items: readonly string[]): string {
  return items.join(activeFormats().listSeparator ?? ", ");
}

/** A translated word put in lowercase inside a text, as English writes it ("SMA 9 close", "Value, line"); as the
 *  dictionary gives it in a language writing its nouns with a capital ("SMA 9 Schluss"). */
export function lowerWord(word: string): string {
  const f = activeFormats();
  return f.capitalNouns ? word : word.toLocaleLowerCase(f.dateLocale);
}

/** A number formatter of the interface language, one per (locale, options). */
export function numberFormat(options: Intl.NumberFormatOptions = {}): Intl.NumberFormat {
  const locale = activeFormats().numberLocale;
  const key = `${locale}|${JSON.stringify(options)}`;
  let f = numberFormats.get(key);
  if (!f) {
    f = new Intl.NumberFormat(locale, options);
    numberFormats.set(key, f);
  }
  return f;
}

/** A number in the interface language: `numberText(1250)` → "1,250". */
export function numberText(n: number, options?: Intl.NumberFormatOptions): string {
  return numberFormat(options).format(n);
}

/** What a figure shows when it has no value. */
const DASH = "—";
const missing = (n: number | null | undefined): n is null | undefined => n == null || !Number.isFinite(n);

/** A price where the symbol's own decimals are not known (the Scalping Desk, Themes): 2 decimals, up to 4 under 1
 *  ("189.84", "0.1234"); a dash without a value. */
export const priceText = (n: number | null | undefined): string =>
  missing(n) ? DASH : numberText(n, { minimumFractionDigits: 2, maximumFractionDigits: n !== 0 && Math.abs(n) < 1 ? 4 : 2 });

/** A change in percent with its sign ("+1.23%", "−17.30%", "0.00%"); a dash without a value. */
export const signedPercentText = (n: number | null | undefined, decimals = 2): string =>
  missing(n) ? DASH : `${n > 0 ? "+" : n < 0 ? "−" : ""}${numberText(Math.abs(n), { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}%`;

/** The class of a move: "is-up", "is-down", none for no move or no value. */
export const moveClass = (n: number | null | undefined): string => (missing(n) || n === 0 ? "" : n > 0 ? "is-up" : "is-down");

/** The numbers of an English number text: "1,234.5" (one run of digits, its groups and decimals). */
const ENGLISH_NUMBERS = /\d+(?:,\d{3})*(?:\.\d+)?/g;

/**
 * A number the code wrote in English ("−1,234.5", "103.47 M", "+5.81%", "123'16") in the marks of the interface
 * language ("−1 234,5", "103,47 M"): the text itself in English and in a language writing numbers as English does.
 * For text written once by one formatter: a text already in the language's marks is not one to give it again.
 */
export function localNumber(text: string): string {
  const m = activeFormats().numberMarks;
  if (!m) return text;
  return text
    .replace(ENGLISH_NUMBERS, (n) => n.replace(/[,.]/g, (c) => (c === "," ? m.group : m.decimal)))
    .replace(/(\d)[ \u202f](?=[KMBT](?![A-Za-z]))/g, `$1${m.unitSpace}`);
}

/** The interface language writes numbers with other marks than English ("1 234,5"). */
export function ownNumberMarks(): boolean {
  return activeFormats().numberMarks !== undefined;
}

/** A number text of the interface language back in English marks, to be read as a number ("1 234,5" → "1234.5"). */
export function englishNumber(text: string): string {
  const m = activeFormats().numberMarks;
  if (!m) return text;
  const group = new RegExp(`(\\d)[${m.group} \u00a0](?=\\d)`, "g");
  return text.replace(group, "$1").replace(new RegExp(`(\\d)\\${m.decimal}(?=\\d)`, "g"), "$1.");
}

/*
 * Price fields. In a language with its own decimal sign, a price is typed with that sign or with a dot ("1234,56",
 * "1 234,56", "1234.56"), shown in the language's marks, and kept in English marks once the field is left, so the
 * code reads it as it always has. In English all three give the text itself. Plain number settings take a dot.
 */

/**
 * A number typed in a price field in English marks, without its grouping ("1 234,5", "1.234,5", "1234.5" → "1234.5"):
 * spaces group; with both a "," and a "." the last is the decimal sign ("1,234.5", "1.234,5"); a sign repeated groups
 * ("1.234.567"); one "," or one "." is the decimal sign ("588,5", "588.5": a dot typed in German is not taken for a
 * grouping mark). In a field of whole amounts shown grouped (`grouped`, the initial capital "100.000"), groups of
 * three digits are groups. The text itself in English and in a language writing numbers as English does.
 */
export function typedNumber(text: string, grouped = false): string {
  if (!activeFormats().numberMarks) return text;
  if (grouped && /^\s*[+\-\u2212]?\d{1,3}([.,])\d{3}(\1\d{3})*\s*$/.test(text)) return text.replace(/[.,]/g, "");
  const t = text.replace(/(\d)[\s\u202f\u00a0](?=\d)/g, "$1");
  const comma = t.lastIndexOf(",");
  const dot = t.lastIndexOf(".");
  if (comma >= 0 && dot >= 0) {
    const decimal = comma > dot ? "," : ".";
    const group = decimal === "," ? /\./g : /,/g;
    return t.replace(group, "").replace(decimal, ".");
  }
  const mark = comma >= 0 ? "," : dot >= 0 ? "." : null;
  if (!mark) return t;
  return t.indexOf(mark) === t.lastIndexOf(mark) ? t.replace(mark, ".") : t.split(mark).join("");
}

/** An English number ("1,234.5", "−0.25"), as the code writes it in a field. */
const ENGLISH_FIELD = /^[+\-\u2212]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/;

/** What a price field shows of its English text ("1,234.5" → "1 234,5"); a text being typed as it is. */
export function shownNumber(text: string): string {
  return activeFormats().numberMarks && ENGLISH_FIELD.test(text.trim()) ? localNumber(text) : text;
}

/** A price field left: the number typed in English marks, not grouped ("1 234,5" → "1234.5": a grouped "1,234" would
 *  be read back with a decimal comma); the text itself when it isn't one number, and in English. */
export function leftNumber(text: string): string {
  if (!activeFormats().numberMarks) return text;
  const t = typedNumber(text.trim());
  return /^[+\-\u2212]?\d+(\.\d+)?$/.test(t) ? t : text;
}

/** The weekday heads of a calendar, Monday first: the language's, or `english` ("Mo", "Tu"…). */
export function calendarWeekdays<T extends string>(english: readonly T[]): readonly string[] {
  return (activeFormats().calendarWeekdays ?? english).map(formatted);
}

/** A calendar's title: "November 2026", "Julio 2026", "7月 2026" (its first letter upper case). */
export function calendarTitle(year: number, month: number): string {
  const pattern = activeFormats().calendarTitle;
  const text = pattern
    ? pattern.replace(/\{(MMMM|M|yyyy)\}/g, (_, t: string) =>
        t === "yyyy" ? String(year) : t === "M" ? String(month) : dateText(Date.UTC(2000, month - 1, 1), { month: "long", timeZone: "UTC" }))
    : dateText(new Date(year, month - 1, 1), { month: "long", year: "numeric" });
  return formatted(text.charAt(0).toUpperCase() + text.slice(1));
}

/** A quarter (1 to 4): "Q3", "T3" in Spanish. */
export function quarterText(q: number): string {
  return formatted((activeFormats().quarter ?? "Q{q}").replace("{q}", String(q)));
}

/** The short name of a month (1 to 12): "Oct", 10月. */
export function monthName(month: number, width: "short" | "long" = "short"): string {
  const own = width === "short" ? activeFormats().shortMonths : undefined;
  if (own) return formatted(own[month - 1]);
  return dateText(Date.UTC(2000, month - 1, 1), { month: width, timeZone: "UTC" });
}

/** The name of a day of the week (0 Sunday to 6 Saturday): "Wednesday", "mercredi". */
export function weekdayText(day: number): string {
  // 2023-01-01 was a Sunday.
  return dateText(Date.UTC(2023, 0, 1 + day), { weekday: "long", timeZone: "UTC" });
}

/** Calendar parts of a date, as the chart reads them (`partsOf`). */
export type DateParts = { y: number; m: number; d: number; wd: string };

const pad = (n: number, w: number) => String(n).padStart(w, "0");

/** The short weekday name of the interface language for an English one ("Mon" → 周一). */
function weekdayName(wd: string): string {
  const i = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(wd);
  // 2 January 2000 was a Sunday.
  return i < 0 ? wd : dateText(Date.UTC(2000, 0, 2 + i), { weekday: "short", timeZone: "UTC" });
}

/** A language's date pattern filled with the parts (see `Formats`). */
function fillPattern(pattern: string, p: DateParts): string {
  return pattern.replace(/\{(yyyy|yy|MMM|MM|M|dd|d|wd)\}/g, (_, t: string) => {
    switch (t) {
      case "yyyy": return pad(p.y, 4);
      case "yy": return pad(p.y % 100, 2);
      case "MMM": return monthName(p.m);
      case "MM": return pad(p.m, 2);
      case "M": return String(p.m);
      case "dd": return pad(p.d, 2);
      case "d": return String(p.d);
      default: return weekdayName(p.wd);
    }
  });
}

/** The chart's date label in its default format, with or without the day of the week: "Mon 26 Oct '26". */
export function chartDateText(p: DateParts, withWeekday: boolean): string {
  const f = activeFormats();
  return formatted(fillPattern(withWeekday ? f.chartWeekdayDate : f.chartDate, p));
}

/** The short weekday prefix of a chart date label in another format ("Mon 2026-10-26"). */
export function chartWeekday(wd: string): string {
  return weekdayName(wd);
}

/**
 * A lone short month name drawn by a library study (a seasonality table's "Jan") in the interface language. A text
 * rule because the study writes the English name itself; the app's own month names come from `monthName`.
 */
export function libraryMonthRule(dateLocale: string, shortMonths?: readonly string[]): (text: string) => string {
  const english = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const f = new Intl.DateTimeFormat(dateLocale, { month: "short", timeZone: "UTC" });
  const names = shortMonths ?? english.map((_, i) => f.format(Date.UTC(2000, i, 1)));
  return (t) => (english.includes(t) ? names[english.indexOf(t)] : t);
}

/** Days, hours and minutes as whole phrases: "2 hours and 28 minutes", "1 day and 3 hours", "less than 1 minute";
 *  "2時間28分" (the language's `durationJoin`). */
export function durationText(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const days = Math.floor(s / 86400);
  const hours = Math.floor((s - days * 86400) / 3600);
  const minutes = Math.floor((s - days * 86400 - hours * 3600) / 60);
  const day = (n: number) => translatePlural(n, { one: "{0} day", other: "{0} days" });
  const hour = (n: number) => translatePlural(n, { one: "{0} hour", other: "{0} hours" });
  const minute = (n: number) => translatePlural(n, { one: "{0} minute", other: "{0} minutes" });
  if (days === 0 && hours === 0 && minutes === 0) return translateWith("less than 1 minute");
  const join = activeFormats().durationJoin;
  const both = (larger: string, smaller: string, own?: string) =>
    own ? formatted(own.replace("{0}", larger).replace("{1}", smaller)) : translateWith("{0} and {1}", larger, smaller);
  if (days > 0) return both(day(days), hour(hours), join?.daysHours);
  if (hours > 0) return both(hour(hours), minute(minutes), join?.hoursMinutes);
  return minute(minutes);
}

/** A duration in its largest whole unit: "412 days", "1 day", "2 hours", "1 minute", "< 1 minute". */
export function largestUnitText(ms: number): string {
  const days = Math.floor(ms / 86_400_000);
  if (days > 0) return translatePlural(days, { one: "{0} day", other: "{0} days" }, numberText(days));
  const hours = Math.floor(ms / 3_600_000);
  if (hours > 0) return translatePlural(hours, { one: "{0} hour", other: "{0} hours" }, numberText(hours));
  const minutes = Math.floor(ms / 60_000);
  if (minutes > 0) return translatePlural(minutes, { one: "{0} minute", other: "{0} minutes" }, numberText(minutes));
  return translate("< 1 minute");
}
