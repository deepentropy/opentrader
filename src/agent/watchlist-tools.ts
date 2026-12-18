/*
 * Watchlist tools of Settings > Coding agents: read, create, rename and delete the user's watchlists, add and remove
 * symbols, flag them. They call the same store functions as the watchlist's menus (watchlist-store.ts), so every change
 * is saved and shows at once; a list the agent changes becomes the one shown, as when the user picks it.
 */
import { resolveSymbol } from "../data/datafeed";
import { levelOf, namedItem, type Group, type Row } from "../data/watchlist";
import { isDeletedList, isPluginList, isSectionId, listItems, sectionId, watchlistStore, type AddAnchor, type WatchList } from "../data/watchlist-store";
import { allFlags, FLAG_COLORS as FLAGS } from "../data/symbol-flags";
import { MAX_LIST_ITEMS, listItemCount } from "../data/watchlist-limit";
import { setActiveRailTab } from "../window/shell/app-dialogs";
import { AgentError, type AgentTool } from "./mcp";
import { shownTicker } from "../data/symbol-name";

const names = () => watchlistStore.shownLists().map((l) => l.name).join(", ");

/** A list by name (any case), or the one shown when no name is given. */
export function listNamed(name: unknown): WatchList {
  const n = typeof name === "string" ? name.trim().toLowerCase() : "";
  const l = n ? watchlistStore.lists().find((x) => x.name.toLowerCase() === n) : watchlistStore.active();
  if (!l) throw new AgentError(n ? `No watchlist named "${name}". Lists: ${names()}.` : "No watchlist yet: create_watchlist first.");
  return l;
}

/** Symbols as given ("AAPL", "NASDAQ:AAPL", a formula, "BigCap=NVDA*2+AAPL*3" for a formula shown under a name) →
 *  their full names and the names given; the ones that resolve to nothing are left out. */
async function fullNames(raw: unknown): Promise<{ full: string[]; unknown: string[]; names: Map<string, string> }> {
  if (!Array.isArray(raw) || !raw.length || !raw.every((s) => typeof s === "string" && s.trim())) {
    throw new AgentError('"symbols": a non-empty array of symbols ("AAPL" or "NASDAQ:AAPL").');
  }
  const out = await Promise.all(
    raw.map(async (s: string) => {
      const { symbol, name } = namedItem(s);
      const t = symbol.toUpperCase();
      try {
        return { t, name, full: (await resolveSymbol(t)).fullName.toUpperCase() };
      } catch {
        return { t, name, full: null };
      }
    }),
  );
  const names = new Map(out.flatMap((o) => (o.full && o.name ? [[o.full, o.name] as const] : [])));
  return { full: [...new Set(out.flatMap((o) => (o.full ? [o.full] : [])))], unknown: out.filter((o) => !o.full).map((o) => o.t), names };
}

/** A list may hold MAX_LIST_ITEMS symbols and sections: a change past it is refused whole, before the store would
 *  show the user its warning. */
function checkRoom(have: number, adding: number, what: string): void {
  if (have + adding > MAX_LIST_ITEMS) {
    throw new AgentError(`${what} would hold ${have + adding} symbols and sections: a watchlist holds at most ${MAX_LIST_ITEMS}. Nothing was changed.`);
  }
}

/** The list's ticker for a symbol as given: matched on the full name or the ticker, as the list holds it. */
function tickerIn(l: WatchList, s: unknown): string | undefined {
  const t = String(s).trim().toUpperCase();
  const short = t.split(":").pop() ?? t;
  return [...l.extras, ...l.groups.flatMap((g) => g.rows)].find((r) => r.ticker === t || r.ticker.split(":").pop() === short)?.ticker;
}

const notPluginList = (l: WatchList): void => {
  if (isPluginList(l)) throw new AgentError(`"${l.name}" is a data plugin's list: the plugin keeps it up to date. Make a copy to change it.`);
};

const rowOf = (ticker: string, name?: string): Row => ({
  ticker,
  short: shownTicker(ticker),
  last: "—",
  changePercent: "0.00%",
  prePostChange: "0.00%",
  flag: null,
  ...(name ? { name } : {}),
});
const rowsOf = (r: { full: string[]; names: Map<string, string> }): Row[] => r.full.map((t) => rowOf(t, r.names.get(t)));

/** Show a list in the watchlist panel. */
function show(l: WatchList): void {
  watchlistStore.setActive(l.id);
  setActiveRailTab("base");
}

function describe(l: WatchList) {
  const flags = allFlags();
  const sym = (r: Row) =>
    flags[r.ticker] || r.name ? { symbol: r.ticker, ...(r.name ? { name: r.name } : {}), ...(flags[r.ticker] ? { flag: flags[r.ticker] } : {}) } : r.ticker;
  const section = (g: Group) => ({ name: g.name, symbols: g.rows.map(sym) });
  // Subsections are listed under their section.
  const sections: (ReturnType<typeof section> & { subsections?: ReturnType<typeof section>[] })[] = [];
  for (const g of l.groups) {
    const parent = sections[sections.length - 1];
    if (levelOf(g) === 2 && parent) (parent.subsections ??= []).push(section(g));
    else sections.push(section(g));
  }
  return { name: l.name, symbols: l.extras.map(sym), sections };
}

export function createWatchlistTools(): AgentTool[] {
  return [
    {
      name: "list_watchlists",
      title: "List watchlists",
      description:
        "The user's watchlists: name, symbol count, sections, whether it is the one shown and flagged as a favourite. The colour lists (Red list…) hold the symbols flagged with that colour. fromPlugin: a data plugin's list, kept up to date by the plugin and read-only (make a copy to change it).",
      inputSchema: { type: "object", properties: {} },
      annotations: { readOnlyHint: true },
      run: async () => ({
        watchlists: watchlistStore.shownLists().map((l) => ({
          name: l.name,
          symbols: l.extras.length + l.groups.reduce((n, g) => n + g.rows.length, 0),
          sections: l.groups.map((g) => g.name),
          ...(l.id === watchlistStore.activeId() ? { shown: true } : {}),
          ...(l.favorite ? { favorite: true } : {}),
          // Kept up to date by a data plugin: read-only.
          ...(l.source ? { fromPlugin: true } : {}),
        })),
      }),
    },
    {
      name: "get_watchlist",
      title: "Get watchlist",
      description:
        "The symbols of a watchlist (default: the one shown): the ones with no section first, then each section with its symbols and its subsections, with their colour flag and the name a formula is shown under.",
      inputSchema: { type: "object", properties: { name: { type: "string", description: "Watchlist name (default: the one shown)." } } },
      annotations: { readOnlyHint: true },
      run: async (args) => describe(listNamed(args.name)),
    },
    {
      name: "create_watchlist",
      title: "Create watchlist",
      description:
        "Create a watchlist and show it. symbols: put with no section; sections: [{name, symbols, subsections: [{name, symbols}]}] (section names are upper-cased, as in the app; sections nest two levels deep). A symbol may be a formula, and \"Name=formula\" shows the formula under that name (\"BigCap=NVDA*2+AAPL*3\"). A name already in use takes \" 2\". A list holds at most 1000 symbols and sections.",
      inputSchema: {
        type: "object",
        properties: {
          name: { type: "string" },
          symbols: { type: "array", items: { type: "string" } },
          sections: {
            type: "array",
            items: {
              type: "object",
              properties: {
                name: { type: "string" },
                symbols: { type: "array", items: { type: "string" } },
                subsections: {
                  type: "array",
                  items: { type: "object", properties: { name: { type: "string" }, symbols: { type: "array", items: { type: "string" } } }, required: ["name"] },
                },
              },
              required: ["name"],
            },
          },
        },
        required: ["name"],
      },
      run: async (args) => {
        const name = typeof args.name === "string" ? args.name.trim() : "";
        if (!name) throw new AgentError('"name" is required.');
        const items: (Row | string)[] = [];
        const unknown: string[] = [];
        const subs = new Set<string>();
        if (args.symbols !== undefined) {
          const r = await fullNames(args.symbols);
          items.push(...rowsOf(r));
          unknown.push(...r.unknown);
        }
        type SectionArg = { name?: unknown; symbols?: unknown; subsections?: unknown };
        const addSection = async (s: SectionArg, sub: boolean) => {
          const sec = typeof s?.name === "string" ? s.name.trim().toUpperCase() : "";
          if (!sec) throw new AgentError(sub ? "Each subsection needs a name." : "Each section needs a name.");
          items.push(sec);
          if (sub) subs.add(sec);
          if (Array.isArray(s.symbols) && s.symbols.length) {
            const r = await fullNames(s.symbols);
            items.push(...rowsOf(r));
            unknown.push(...r.unknown);
          }
        };
        if (args.sections !== undefined) {
          if (!Array.isArray(args.sections)) throw new AgentError('"sections": an array of {name, symbols, subsections}.');
          for (const s of args.sections as SectionArg[]) {
            await addSection(s, false);
            if (s.subsections === undefined) continue;
            if (!Array.isArray(s.subsections)) throw new AgentError('"subsections": an array of {name, symbols}.');
            for (const sub of s.subsections as SectionArg[]) await addSection(sub, true);
          }
        }
        // Counted as the store counts: every row, each section name once.
        checkRoom(0, items.filter((it) => typeof it !== "string").length + new Set(items.filter((it) => typeof it === "string")).size, `"${name}"`);
        const made = watchlistStore.createListWith(items, name, subs);
        if (!made) throw new AgentError(`"${name}" was not created.`);
        const l = listNamed(made);
        show(l);
        return { ...describe(l), ...(unknown.length ? { unknownSymbols: unknown } : {}) };
      },
    },
    {
      name: "add_to_watchlist",
      title: "Add to watchlist",
      description:
        "Add symbols to a watchlist (default: the one shown) and show it: at the end of the list, or at the end of a section (made when the list has none of that name); position \"top\": at the top of the list or of the section instead. \"Name=formula\" shows a formula under that name. Symbols already in the list are skipped (move_in_watchlist moves them). A list holds at most 1000 symbols and sections: symbols that would pass it are refused, none added.",
      inputSchema: {
        type: "object",
        properties: {
          symbols: { type: "array", items: { type: "string" } },
          name: { type: "string", description: "Watchlist name (default: the one shown)." },
          section: { type: "string" },
          position: { type: "string", enum: ["top", "bottom"], description: "Default: bottom." },
        },
        required: ["symbols"],
      },
      run: async (args) => {
        const l = listNamed(args.name);
        if (isDeletedList(l.id)) throw new AgentError('"Deleted symbols" only takes the symbols removed from the other lists.');
        notPluginList(l);
        if (args.position !== undefined && args.position !== "top" && args.position !== "bottom") throw new AgentError('"position": "top" or "bottom".');
        const top = args.position === "top";
        const named = await fullNames(args.symbols);
        const { full, unknown } = named;
        const sec = typeof args.section === "string" ? args.section.trim().toUpperCase() : "";
        const newSection = sec && !l.groups.some((g) => g.name === sec) ? 1 : 0;
        checkRoom(listItemCount(l), full.filter((s) => !watchlistStore.listHas(l.id, s)).length + newSection, `"${l.name}"`);
        show(l);
        if (sec) watchlistStore.addSectionTo(l.id, sec);
        const cur = listNamed(l.name);
        const rows = sec ? cur.groups.find((g) => g.name === sec)?.rows : null;
        const last = rows?.[rows.length - 1]?.ticker;
        // A section's top is under its header; the list's top is before the rows with no section.
        const anchor: AddAnchor = top ? { section: sec || null } : sec ? (last ? { section: sec, after: last } : { section: sec }) : null;
        const added = watchlistStore.addSymbols(rowsOf(named), anchor) ?? [];
        return {
          watchlist: cur.name,
          added,
          ...(full.length > added.length ? { alreadyThere: full.filter((s) => !added.includes(s)) } : {}),
          ...(unknown.length ? { unknownSymbols: unknown } : {}),
        };
      },
    },
    {
      name: "remove_from_watchlist",
      title: "Remove from watchlist",
      description: 'Remove symbols from a watchlist (default: the one shown). They go to the "Deleted symbols" list, where the user can take them back.',
      inputSchema: {
        type: "object",
        properties: { symbols: { type: "array", items: { type: "string" } }, name: { type: "string" } },
        required: ["symbols"],
      },
      annotations: { destructiveHint: true },
      run: async (args) => {
        const l = listNamed(args.name);
        notPluginList(l);
        if (!Array.isArray(args.symbols) || !args.symbols.length) throw new AgentError('"symbols": a non-empty array.');
        const removed: string[] = [];
        const missing: string[] = [];
        for (const s of args.symbols) {
          const t = tickerIn(l, s);
          if (!t) {
            missing.push(String(s).trim().toUpperCase());
            continue;
          }
          watchlistStore.removeRowFrom(l.id, t);
          removed.push(t);
        }
        return { watchlist: l.name, removed, ...(missing.length ? { notInList: missing } : {}) };
      },
    },
    {
      name: "move_in_watchlist",
      title: "Move in watchlist",
      description:
        "Move symbols of a watchlist (default: the one shown) and show it. They go together, in the order given, to the top or the bottom of the list (position), of a section (section), or right before / after one of its symbols (before, after). To sort a list in any order, move all its symbols to the top in that order. The list's top is above its first section; its bottom is the end of its last section.",
      inputSchema: {
        type: "object",
        properties: {
          symbols: { type: "array", items: { type: "string" } },
          name: { type: "string", description: "Watchlist name (default: the one shown)." },
          position: { type: "string", enum: ["top", "bottom"], description: "Default: top." },
          section: { type: "string", description: "The top or bottom of this section instead of the list's." },
          before: { type: "string", description: "A symbol of the list: right before it (instead of position)." },
          after: { type: "string", description: "A symbol of the list: right after it (instead of position)." },
        },
        required: ["symbols"],
      },
      run: async (args) => {
        const l = listNamed(args.name);
        notPluginList(l);
        if (!Array.isArray(args.symbols) || !args.symbols.length) throw new AgentError('"symbols": a non-empty array.');
        if (args.position !== undefined && args.position !== "top" && args.position !== "bottom") throw new AgentError('"position": "top" or "bottom".');
        const target = [args.before, args.after, args.section].filter((v) => v !== undefined);
        if (target.length > 1 || (target.length && args.position !== undefined && args.section === undefined)) {
          throw new AgentError('Give one place: "position" (with "section" or not), "before" or "after".');
        }
        const moved: string[] = [];
        const missing: string[] = [];
        for (const s of args.symbols) {
          const t = tickerIn(l, s);
          if (!t) missing.push(String(s).trim().toUpperCase());
          else if (!moved.includes(t)) moved.push(t);
        }
        if (!moved.length) throw new AgentError(`None of these symbols is in "${l.name}". Nothing was moved.`);
        const rest = listItems(l).filter((id) => !moved.includes(id));
        let at: number;
        if (args.before !== undefined || args.after !== undefined) {
          const t = tickerIn(l, args.before ?? args.after);
          if (!t) throw new AgentError(`"${String(args.before ?? args.after)}" is not in "${l.name}".`);
          if (moved.includes(t)) throw new AgentError(`"${t}" is one of the symbols moved: give another symbol to move them next to.`);
          at = rest.indexOf(t) + (args.after !== undefined ? 1 : 0);
        } else if (args.section !== undefined) {
          const sec = String(args.section).trim().toUpperCase();
          const h = rest.indexOf(sectionId(sec));
          if (h < 0) throw new AgentError(`"${l.name}" has no section "${sec}". Sections: ${l.groups.map((g) => g.name).join(", ") || "none"}.`);
          const next = rest.findIndex((id, i) => i > h && isSectionId(id));
          at = args.position === "bottom" ? (next < 0 ? rest.length : next) : h + 1;
        } else at = args.position === "bottom" ? rest.length : 0;
        rest.splice(at, 0, ...moved);
        show(l);
        if (!watchlistStore.arrangeActive(rest)) throw new AgentError(`"${l.name}" was not changed.`);
        return { watchlist: l.name, moved, ...(missing.length ? { notInList: missing } : {}) };
      },
    },
    {
      name: "rename_watchlist",
      title: "Rename watchlist",
      description: "Rename a watchlist.",
      inputSchema: { type: "object", properties: { name: { type: "string" }, newName: { type: "string" } }, required: ["name", "newName"] },
      run: async (args) => {
        const l = listNamed(args.name);
        const next = typeof args.newName === "string" ? args.newName.trim() : "";
        if (!next) throw new AgentError('"newName" is required.');
        if (isDeletedList(l.id) || l.id.startsWith("color-") || isPluginList(l)) throw new AgentError(`"${l.name}" cannot be renamed.`);
        if (watchlistStore.lists().some((x) => x.id !== l.id && x.name.toLowerCase() === next.toLowerCase())) throw new AgentError(`A watchlist is already named "${next}".`);
        watchlistStore.renameList(l.id, next);
        return { renamed: l.name, to: next };
      },
    },
    {
      name: "delete_watchlist",
      title: "Delete watchlist",
      description: "Delete a watchlist. The colour lists, \"Deleted symbols\" and the last list cannot be deleted. Ask the user first: it cannot be undone.",
      inputSchema: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
      annotations: { destructiveHint: true },
      run: async (args) => {
        const l = listNamed(args.name);
        if (l.id.startsWith("color-") || isDeletedList(l.id)) throw new AgentError(`"${l.name}" cannot be deleted.`);
        if (watchlistStore.lists().filter((x) => !x.id.startsWith("color-") && !isDeletedList(x.id)).length <= 1) throw new AgentError("The last watchlist cannot be deleted.");
        watchlistStore.deleteList(l.id);
        return { deleted: l.name };
      },
    },
    {
      name: "open_watchlist",
      title: "Open watchlist",
      description: "Show a watchlist in the watchlist panel.",
      inputSchema: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
      run: async (args) => {
        const l = listNamed(args.name);
        show(l);
        return { shown: l.name };
      },
    },
    {
      name: "flag_symbols",
      title: "Flag symbols",
      description: `Flag symbols with a colour (${FLAGS.join(", ")}), or remove their flag (color: null). A flag belongs to the symbol: it shows in every list and adds it to that colour's list.`,
      inputSchema: {
        type: "object",
        properties: { symbols: { type: "array", items: { type: "string" } }, color: { type: ["string", "null"], enum: [...FLAGS, null] } },
        required: ["symbols", "color"],
      },
      run: async (args) => {
        const color = args.color === null ? null : FLAGS.find((c) => c === args.color);
        if (color === undefined) throw new AgentError(`"color": one of ${FLAGS.join(", ")}, or null to remove the flag.`);
        const { full, unknown } = await fullNames(args.symbols);
        if (color) {
          const flags = allFlags();
          const have = Object.values(flags).filter((c) => c === color).length;
          checkRoom(have, full.filter((s) => flags[s] !== color).length, `The ${color} list`);
        }
        watchlistStore.setRowsFlag(full, color);
        return { flagged: full, color, ...(unknown.length ? { unknownSymbols: unknown } : {}) };
      },
    },
  ];
}
