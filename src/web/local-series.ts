/*
 * Web version: the imported series (#266) live in this browser tab only, for
 * the session (the desktop app keeps them in its data folder). Answers the
 * `local_series_*` commands in place of the server: one entry per bar size of
 * a series (#431), as the desktop store.
 */
import type { LocalSeries } from "../bindings";

const NAME = /^[A-Z0-9._-]{1,42}$/;
/** Bar sizes by "NAME@BASE". */
const store = new Map<string, { meta: LocalSeries; rows: number[] }>();

function checkName(name: string): void {
  if (!NAME.test(name)) throw `invalid series name: ${name}`;
}

const key = (name: string, base: string) => `${name}@${base}`;
const ofSeries = (name: string) => [...store.keys()].filter((k) => store.get(k)!.meta.name === name);

export const localSeriesCommands: Record<string, (args: Record<string, unknown>) => Promise<unknown>> = {
  local_series_list: async () =>
    [...store.values()].map((s) => s.meta).sort((a, b) => a.name.localeCompare(b.name) || a.base.localeCompare(b.base)),
  local_series_save: async (a) => {
    const meta = a.meta as LocalSeries;
    checkName(meta.name);
    store.set(key(meta.name, meta.base), { meta, rows: a.rows as number[] });
    return null;
  },
  local_series_read: async (a) => {
    const s = store.get(key(String(a.name), String(a.base)));
    if (!s) throw `no ${String(a.base)} bars of ${String(a.name)}`;
    return s.rows;
  },
  local_series_delete: async (a) => {
    const name = String(a.name);
    for (const k of ofSeries(name)) if (a.base == null || store.get(k)!.meta.base === a.base) store.delete(k);
    return null;
  },
  local_series_rename: async (a) => {
    const [from, to] = [String(a.from), String(a.to)];
    checkName(to);
    if (from === to) return null;
    if (ofSeries(to).length > 0) throw `a series named ${to} exists`;
    const keys = ofSeries(from);
    if (keys.length === 0) throw `no series named ${from}`;
    for (const k of keys) {
      const s = store.get(k)!;
      store.delete(k);
      store.set(key(to, s.meta.base), { meta: { ...s.meta, name: to }, rows: s.rows });
    }
    return null;
  },
};
