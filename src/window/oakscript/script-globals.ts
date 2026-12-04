// The script globals of the code editor. Scripts use the value exports of oakscriptjs/script without an import (the
// worker injects the same set); the editor declares each one as a global of the same type. A variable's description
// does not follow `typeof` (a function's does, through its signature), so each global also gets the doc comment of
// its declaration: hovering `close`, `bar_index` or `ta` shows what it is.

/** Value export names of oakscriptjs/script, scraped from its .d.ts. Skips `export type` and the host-only
 *  `executeScript`. */
export function scriptGlobalNames(dts: string): string[] {
  const names = new Set<string>();
  let m: RegExpExecArray | null;
  const reDecl = /export\s+declare\s+(?:function|const|let|var|class)\s+([A-Za-z_$][\w$]*)/g;
  while ((m = reDecl.exec(dts))) names.add(m[1]);
  const reStarAs = /export\s+\*\s+as\s+([A-Za-z_$][\w$]*)/g;
  while ((m = reStarAs.exec(dts))) names.add(m[1]);
  // `export { A, isNA as na, nz }` — value re-exports; skip `export type { … }`.
  const reNamed = /export\s+(?!type\b)\{([^}]*)\}/g;
  while ((m = reNamed.exec(dts))) {
    for (const part of m[1].split(",")) {
      const t = part.trim();
      if (!t || /^type\s/.test(t)) continue;
      const as = t.match(/\bas\s+([A-Za-z_$][\w$]*)$/);
      const name = as ? as[1] : t;
      if (/^[A-Za-z_$][\w$]*$/.test(name)) names.add(name);
    }
  }
  names.delete("executeScript");
  return [...names];
}

const escape = (name: string) => name.replace(/\$/g, "\\$");

/** The directory of a path, and a relative path from it, with forward slashes. */
function joinPath(file: string, relative: string): string {
  const parts = file.split("/").slice(0, -1);
  for (const seg of relative.split("/")) {
    if (seg === "..") parts.pop();
    else if (seg !== ".") parts.push(seg);
  }
  return parts.join("/");
}

/**
 * The doc comment of a variable or class exported by `file` (or by the file one of its `export { … } from` names),
 * undefined for a function (its signature carries it) or when there is none.
 */
function docOf(name: string, file: string, files: Record<string, string>, depth = 0): string | undefined {
  const text = files[file];
  if (text === undefined || depth > 3) return undefined;
  if (new RegExp(`export\\s+declare\\s+function\\s+${escape(name)}\\b`).test(text)) return undefined;
  const own = new RegExp(`(/\\*\\*(?:(?!\\*/)[\\s\\S])*?\\*/)\\s*export\\s+declare\\s+(?:const|let|var|class)\\s+${escape(name)}\\b`).exec(text);
  if (own) return own[1];
  const reExport = /export\s+(?!type\b)\{([^}]*)\}\s*from\s*["']([^"']+)["']/g;
  let m: RegExpExecArray | null;
  while ((m = reExport.exec(text))) {
    for (const part of m[1].split(",")) {
      const [orig, alias] = part.trim().split(/\s+as\s+/);
      if ((alias ?? orig) === name) return docOf(orig, joinPath(file, m[2].replace(/\.js$/, ".d.ts")), files, depth + 1);
    }
  }
  return undefined;
}

/**
 * The declaration file of the script globals: `declare global { const close: typeof import("oakscriptjs/script").close; … }`
 * with each variable's doc comment. `files`: the package's .d.ts sources by path (forward slashes); `entry`: the path of
 * `dist/esm/script/index.d.ts` among them.
 */
export function scriptGlobalsLib(files: Record<string, string>, entry: string): string | undefined {
  const dts = files[entry];
  if (dts === undefined) return undefined;
  const names = scriptGlobalNames(dts);
  if (!names.length) return undefined;
  const lines = names.map((n) => {
    const doc = docOf(n, entry, files);
    const decl = `  const ${n}: typeof import("oakscriptjs/script").${n};`;
    return doc ? `  ${doc.replace(/\n\s*\*/g, "\n   *")}\n${decl}` : decl;
  });
  return `declare global {\n${lines.join("\n")}\n}\nexport {};\n`;
}
