/*
 * persisted — one kv setting as a Solid signal: read and checked once at
 * import, saved on every set and, when asked, following the writes of the
 * other windows (kv's onExternalChange).
 *
 * Why: most stores hand-rolled the same read / parse / validate / save steps,
 * and only some remembered to follow the other windows. Kept apart from kv.ts,
 * which loads before anything else and has no dependency, and built on kv's
 * own functions so a test that replaces kv replaces it here too.
 */
import { createSignal, type Accessor } from "solid-js";
import * as kv from "./kv";

export type PersistedOptions<T> = {
  /** The value of a stored string; undefined when it is not one (the default
   *  is used). A parse that throws (bad JSON) counts as undefined. */
  parse: (raw: string) => T | undefined;
  /** The stored string of a value: JSON unless the setting stores plain text.
   *  null: the key is removed (a setting whose default is "nothing stored"). */
  format?: (value: T) => string | null;
  /** The value when nothing valid is stored. */
  default: T;
  /** Follow the writes of the other windows (a removed key: the default). */
  sync?: boolean;
};

/** `save` false: the value is still changing (a panel edge being dragged) and
 *  is not stored; the last one is set again with it. */
export type Persisted<T> = [get: Accessor<T>, set: (value: T, save?: boolean) => void];

/** The setting stored under `key`. */
export function persisted<T>(key: string, opts: PersistedOptions<T>): Persisted<T> {
  const format = opts.format ?? ((v: T) => JSON.stringify(v));
  const read = (raw: string | null): T => {
    if (raw === null) return opts.default;
    try {
      return opts.parse(raw) ?? opts.default;
    } catch {
      return opts.default;
    }
  };
  const [get, setSignal] = createSignal<T>(read(kv.getItem(key)));
  if (opts.sync) kv.onExternalChange(key, (raw) => setSignal(() => read(raw)));
  const set = (value: T, save = true) => {
    setSignal(() => value);
    if (!save) return;
    const stored = format(value);
    if (stored === null) kv.removeItem(key);
    else kv.setItem(key, stored);
  };
  return [get, set];
}

/** Parse of a setting stored as one of `values` in plain text. */
export const oneOf =
  <V extends string>(...values: V[]) =>
  (raw: string): V | undefined =>
    (values as string[]).includes(raw) ? (raw as V) : undefined;

type Follow = { sync?: boolean };

/** A setting stored as JSON. `check` gives the value of what was parsed, or
 *  undefined (or throws) when it is not one: the default is used. */
export function persistedJson<T>(key: string, check: (value: unknown) => T | undefined, fallback: T, opts: Follow = {}): Persisted<T> {
  return persisted<T>(key, { parse: (raw) => check(JSON.parse(raw)), default: fallback, ...opts });
}

/** A number stored in plain text (a panel's width or height in pixels):
 *  `fallback` when nothing is stored or it is under `min`. */
export function persistedNumber<D extends number | null>(key: string, min: number, fallback: D, opts: Follow = {}): Persisted<number | D> {
  return persisted<number | D>(key, {
    parse: (raw) => {
      const n = Number(raw);
      return Number.isFinite(n) && n >= min ? n : undefined;
    },
    format: String,
    default: fallback,
    ...opts,
  });
}

/** A switch stored as "1" or "0": on only for "1", `fallback` when nothing is stored. */
export function persistedFlag(key: string, fallback: boolean, opts: Follow = {}): Persisted<boolean> {
  return persisted(key, { parse: (raw) => raw === "1", format: (v) => (v ? "1" : "0"), default: fallback, ...opts });
}

/** The JSON stored under `key`, for a store that reads a key without holding
 *  it as one signal; `fallback` when nothing is stored or it is not JSON. */
export function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = kv.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}
