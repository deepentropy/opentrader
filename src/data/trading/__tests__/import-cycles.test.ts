/*
 * No trading module imports itself back through what it imports. Such a loop worked only by the order the modules
 * happened to load in (the broker plugin read the ticket's state, which read the brokers): this follows the imports
 * of every module of src/data/trading, type imports included, and fails on one that comes back to it.
 */
import { describe, expect, it } from "vitest";

/** A relative path from a module, as a path under src/. */
function pathFrom(from: string, spec: string): string {
  const parts = from.split("/").slice(0, -1);
  for (const p of spec.split("/")) {
    if (p === "..") parts.pop();
    else if (p !== ".") parts.push(p);
  }
  return parts.join("/");
}

/** Every module of the app by its path under src/, with its source. */
const SOURCES = new Map(
  Object.entries(import.meta.glob(["../../../**/*.{ts,tsx}"], { query: "?raw", import: "default", eager: true }) as Record<string, string>).map(([path, source]) => [
    pathFrom("data/trading/__tests__/import-cycles.test.ts", path),
    source,
  ]),
);

/** The module a relative import names, when it is one of the app's. */
function moduleOf(from: string, spec: string): string | null {
  const base = pathFrom(from, spec);
  return [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`].find((p) => SOURCES.has(p)) ?? null;
}

const known = new Map<string, string[]>();
function importsOf(file: string): string[] {
  let out = known.get(file);
  if (!out) {
    const found = [...(SOURCES.get(file) ?? "").matchAll(/\bfrom\s+["'](\.[^"']+)["']/g)].map((m) => moduleOf(file, m[1]));
    out = [...new Set(found.filter((p): p is string => p !== null))];
    known.set(file, out);
  }
  return out;
}

/** The imports that lead from a module back to it, null when none does. */
function wayBack(start: string): string[] | null {
  const seen = new Set<string>();
  const walk = (file: string, path: string[]): string[] | null => {
    for (const next of importsOf(file)) {
      if (next === start) return [...path, next];
      if (seen.has(next)) continue;
      seen.add(next);
      const found = walk(next, [...path, next]);
      if (found) return found;
    }
    return null;
  };
  return walk(start, [start]);
}

describe("the trading modules' imports", () => {
  const modules = [...SOURCES.keys()].filter((f) => /^data\/trading\/[^/]+$/.test(f));

  it("are read", () => {
    expect(modules).toContain("data/trading/broker.ts");
    expect(importsOf("data/trading/broker.ts")).toContain("data/trading/plugin-broker.ts");
  });

  it.each(modules)("%s is not imported back by what it imports", (name) => {
    expect(wayBack(name)?.join(" -> ") ?? null).toBeNull();
  });
});
