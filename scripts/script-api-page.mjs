// The website's script API reference (docs/script-api.html), generated from the doc comments of the installed
// oakscriptjs: the same descriptions, parameters and examples the code editor shows on hover. Run after each
// oakscriptjs bump: `npm run docs:script-api` (a test checks that the page matches the installed version).
import ts from "typescript";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkgDir = path.join(root, "node_modules", "oakscriptjs");
const entryFile = path.join(pkgDir, "dist", "esm", "script", "index.d.ts");
const outFile = path.join(root, "docs", "script-api.html");

// ── Reading the declarations ────────────────────────────────────────────────

const program = ts.createProgram([entryFile], {
  target: ts.ScriptTarget.ESNext,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  skipLibCheck: true,
});
const checker = program.getTypeChecker();
const entrySource = program.getSourceFile(entryFile);

const FORMAT = ts.TypeFormatFlags.NoTruncation;

/** Text of a JSDoc tag. */
function tagText(tag) {
  return ts.displayPartsToString(tag.text ?? []).trim();
}

/** Description, parameters, return value, examples and errors of a symbol or a signature. */
function docOf(owner) {
  const description = ts.displayPartsToString(owner.getDocumentationComment(checker)).trim();
  const params = [];
  const examples = [];
  let returns = "";
  const throws = [];
  for (const tag of owner.getJsDocTags(checker)) {
    if (tag.name === "param") {
      const parts = tag.text ?? [];
      const name = parts.find((p) => p.kind === "parameterName")?.text ?? "";
      const text = ts.displayPartsToString(parts.filter((p) => p.kind !== "parameterName")).replace(/^\s*-\s+/, "").trim();
      if (name) params.push({ name, text });
    } else if (tag.name === "returns" || tag.name === "return") returns = tagText(tag);
    else if (tag.name === "example") examples.push(tagText(tag));
    else if (tag.name === "throws") throws.push(tagText(tag));
  }
  return { description, params, returns, examples, throws };
}

const isSeries = (type) => type.getSymbol()?.getName() === "Series";

/**
 * The documented fields of an options parameter (`{ color, linewidth }`, `{ qty, limit, stop }`): the object members
 * of its type, a union's included (`defval: number | InputArgs`). None for a Series, a function or a plain value.
 */
function optionFields(param, node) {
  const type = checker.getTypeOfSymbolAtLocation(param, node);
  const parts = type.isUnion() ? type.types : [type];
  const fields = [];
  const seen = new Set();
  for (const part of parts) {
    if (!(part.flags & ts.TypeFlags.Object) || isSeries(part) || part.getCallSignatures().length) continue;
    // options are the *Options / *Args types and inline objects; drawings, points and arrays are values
    if (checker.isArrayType(part) || checker.isTupleType(part)) continue;
    const typeName = (part.aliasSymbol ?? part.getSymbol())?.getName() ?? "";
    if (!/(Options|Args)$/.test(typeName) && typeName !== "__type" && typeName !== "__object") continue;
    for (const prop of part.getProperties()) {
      const doc = ts.displayPartsToString(prop.getDocumentationComment(checker)).trim();
      if (!doc || seen.has(prop.getName())) continue;
      seen.add(prop.getName());
      const optional = (prop.flags & ts.SymbolFlags.Optional) !== 0;
      const fieldType = checker.typeToString(checker.getTypeOfSymbolAtLocation(prop, node), undefined, FORMAT);
      fields.push({ name: prop.getName() + (optional ? "?" : ""), type: portable(fieldType.replace(/ \| undefined$/, "")), doc });
    }
  }
  return fields;
}

/** A type as written in the page: an import of the package's own files is named by the package, not by the folder of
 *  the machine that made the page ("D:/projects/…/node_modules/oakscriptjs/dist/esm/box/index" → "oakscriptjs/box"). */
const portable = (text) => text.replace(/import\("[^"]*\/node_modules\/([^/"]+)\/dist\/esm\/([^"]+?)(?:\/index)?"\)/g, 'import("$1/$2")');

/** A callable's entry: its signatures and the doc of each (overloads may share one). */
function functionEntry(name, type, symbol) {
  const symbolDoc = symbol ? docOf(symbol) : null;
  const signatures = type.getCallSignatures().map((sig) => {
    const own = docOf(sig);
    const doc = own.description || own.params.length || own.examples.length ? own : symbolDoc;
    // a signature documented without an example takes the one written on the symbol (plot, alertcondition...)
    if (doc && doc !== symbolDoc && !doc.examples.length && symbolDoc?.examples.length) doc.examples = symbolDoc.examples;
    const node = sig.getDeclaration() ?? entrySource;
    const options = {};
    for (const param of sig.getParameters()) {
      const fields = optionFields(param, node);
      if (fields.length) options[param.getName()] = fields;
    }
    return { text: name + portable(checker.signatureToString(sig, undefined, FORMAT)), doc: doc && { ...doc, options } };
  });
  return { kind: "function", name, signatures };
}

function valueEntry(name, type, symbol) {
  return { kind: "value", name, type: portable(checker.typeToString(type, undefined, FORMAT)), doc: docOf(symbol) };
}

/** The members of a namespace object, nested namespaces after the functions and values. */
function membersOf(prefix, type, node) {
  const entries = [];
  const nested = [];
  for (const prop of type.getProperties()) {
    const name = `${prefix}.${prop.getName()}`;
    const propType = checker.getTypeOfSymbolAtLocation(prop, node);
    const sigs = propType.getCallSignatures();
    if (sigs.length) entries.push(functionEntry(name, propType, prop));
    else if (isNamespace(propType)) nested.push(namespaceOf(name, propType, prop, node));
    else entries.push(valueEntry(name, propType, prop));
  }
  return { entries, nested };
}

/** An object of functions and constants (ta, input, chart.point...), not a Series or a plain value. */
function isNamespace(type) {
  if (isSeries(type) || type.getCallSignatures().length) return false;
  if (!(type.flags & ts.TypeFlags.Object)) return false;
  const props = type.getProperties();
  return props.length > 0 && props.some((p) => !p.getName().startsWith("_"));
}

function namespaceOf(name, type, symbol, node) {
  const { entries, nested } = membersOf(name, type, node);
  return { kind: "namespace", name, doc: docOf(symbol), entries, nested };
}

function isHostSide(symbol, type) {
  const docs = [symbol, ...type.getCallSignatures()].map((o) => ts.displayPartsToString(o.getDocumentationComment(checker)));
  return docs.some((d) => d.trim().startsWith("Host-side:"));
}

/** The script globals: the value exports of oakscriptjs/script (as the editor and the script worker see them). */
function readApi() {
  const exports = checker.getExportsOfModule(checker.getSymbolAtLocation(entrySource));
  const series = [];
  const functions = [];
  const namespaces = [];
  const values = [];
  for (const exported of exports) {
    const symbol = exported.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exported) : exported;
    const name = exported.getName();
    if (!(symbol.flags & ts.SymbolFlags.Value) || name === "executeScript") continue;
    // classes are host types (Series is documented through its methods below)
    if (symbol.flags & ts.SymbolFlags.Class) continue;
    const node = symbol.valueDeclaration ?? symbol.declarations?.[0] ?? entrySource;
    const type = checker.getTypeOfSymbolAtLocation(symbol, node);
    // functions for the host program that runs scripts, not for scripts
    if (isHostSide(symbol, type)) continue;
    if (isSeries(type)) series.push(valueEntry(name, type, symbol));
    else if (type.getCallSignatures().length) {
      const fn = functionEntry(name, type, symbol);
      const { entries, nested } = membersOf(name, type, node);
      // a callable with constants (plot.style_*, dayofweek.monday) or functions (strategy.entry)
      if (entries.length || nested.length) namespaces.push({ kind: "namespace", name, doc: docOf(symbol), call: fn, entries, nested });
      else functions.push(fn);
    } else if (isNamespace(type)) namespaces.push(namespaceOf(name, type, symbol, node));
    else values.push(valueEntry(name, type, symbol));
  }
  const byName = (a, b) => a.name.localeCompare(b.name);
  return {
    series: series.sort(byName),
    functions: functions.sort(byName),
    namespaces: namespaces.sort(byName),
    values: values.sort(byName),
    seriesMethods: seriesMethods(),
  };
}

/** The methods of a Series (close.gt(open), ta.sma(close, 20).offset(1)...). */
function seriesMethods() {
  const seriesFile = path.join(pkgDir, "dist", "esm", "runtime", "series.d.ts");
  const source = program.getSourceFile(seriesFile);
  const cls = source && checker.getExportsOfModule(checker.getSymbolAtLocation(source)).find((s) => s.getName() === "Series");
  if (!cls) return [];
  const instance = checker.getDeclaredTypeOfSymbol(cls);
  const out = [];
  for (const prop of instance.getProperties()) {
    const decl = prop.valueDeclaration;
    if (!decl || ts.getCombinedModifierFlags(decl) & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected)) continue;
    if (prop.getName().startsWith("_")) continue;
    const type = checker.getTypeOfSymbolAtLocation(prop, decl);
    if (!type.getCallSignatures().length) continue;
    const doc = docOf(prop);
    if (!doc.description) continue; // internal helpers carry no description
    out.push(functionEntry(`series.${prop.getName()}`, type, prop));
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

// ── Writing the page ────────────────────────────────────────────────────────

const escapeHtml = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Inline markup of a doc text: `code`, **bold**, {@link name}. */
function inline(text) {
  return escapeHtml(text)
    .replace(/\{@link\s+([^}|\s]+)(?:[\s|]+([^}]*))?\}/g, (_, target, label) => `<code>${label || target}</code>`)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
}

/** A doc text as paragraphs, lists and code blocks. */
function block(text) {
  if (!text) return "";
  const out = [];
  const parts = text.split(/```[a-z]*\n?/);
  parts.forEach((part, k) => {
    if (k % 2 === 1) {
      out.push(`<pre><code>${escapeHtml(part.replace(/\n+$/, ""))}</code></pre>`);
      return;
    }
    for (const para of part.split(/\n\s*\n/)) {
      const lines = para.split("\n").map((l) => l.trim()).filter(Boolean);
      if (!lines.length) continue;
      if (/^[-*] /.test(lines[0])) {
        // list items, continuation lines joined to their item
        const items = [];
        for (const l of lines) {
          if (/^[-*] /.test(l)) items.push(l.slice(2));
          else items[items.length - 1] += " " + l;
        }
        out.push(`<ul>${items.map((i) => `<li>${inline(i)}</li>`).join("")}</ul>`);
        continue;
      }
      out.push(`<p>${inline(lines.join(" "))}</p>`);
    }
  });
  return out.join("\n");
}

function example(text) {
  const code = text.replace(/^```[a-z]*\n?/, "").replace(/\n?```\s*$/, "");
  return `<pre class="api-example"><code>${escapeHtml(code)}</code></pre>`;
}

const anchor = (name) => name.replace(/[^\w.$-]/g, "_");

/** The fields of an options parameter, under its description. */
function optionsHtml(fields) {
  if (!fields?.length) return "";
  return `<dl class="api-options">${fields
    .map((f) => `<dt><code>${escapeHtml(f.name)}</code> <span>${escapeHtml(f.type)}</span></dt><dd>${inline(f.doc)}</dd>`)
    .join("")}</dl>`;
}

function docBody(doc) {
  if (!doc) return "";
  const out = [];
  if (doc.description) out.push(block(doc.description));
  if (doc.params.length) {
    out.push(
      `<dl class="api-params">${doc.params
        .map((p) => `<dt><code>${escapeHtml(p.name)}</code></dt><dd>${inline(p.text)}${optionsHtml(doc.options?.[p.name])}</dd>`)
        .join("")}</dl>`,
    );
  }
  if (doc.returns) out.push(`<p class="api-returns"><span>Returns</span> ${inline(doc.returns)}</p>`);
  for (const t of doc.throws) out.push(`<p class="api-returns"><span>Throws</span> ${inline(t)}</p>`);
  for (const e of doc.examples) out.push(example(e));
  return out.join("\n");
}

/** One function: its signatures, then the doc of each distinct one. */
function functionHtml(entry) {
  const docs = [];
  const seen = new Set();
  for (const sig of entry.signatures) {
    const key = JSON.stringify(sig.doc);
    if (!sig.doc || seen.has(key)) continue;
    seen.add(key);
    docs.push(sig.doc);
  }
  const sigs = entry.signatures.map((s) => `<pre class="api-sig"><code>${escapeHtml(s.text)}</code></pre>`).join("");
  const body = docs.map((d, k) => (k === 0 ? docBody(d) : `<div class="api-overload">${docBody(d)}</div>`)).join("\n");
  return `<article class="api-entry" id="${anchor(entry.name)}" data-name="${escapeHtml(entry.name.toLowerCase())}">
<h3><a href="#${anchor(entry.name)}"><code>${escapeHtml(entry.name)}()</code></a></h3>
${sigs}
${body}
</article>`;
}

function valueHtml(entry) {
  return `<article class="api-entry" id="${anchor(entry.name)}" data-name="${escapeHtml(entry.name.toLowerCase())}">
<h3><a href="#${anchor(entry.name)}"><code>${escapeHtml(entry.name)}</code></a></h3>
<pre class="api-sig"><code>${escapeHtml(entry.name)}: ${escapeHtml(entry.type)}</code></pre>
${docBody(entry.doc)}
</article>`;
}

/** A namespace's functions first, then its constants grouped in one compact list. */
function membersHtml(entries) {
  const functions = entries.filter((e) => e.kind === "function");
  const constants = entries.filter((e) => e.kind === "value");
  const out = functions.map((e) => functionHtml(e));
  // constants without their own description in one list; documented ones (plot.style_line...) as entries
  const plain = constants.filter((c) => !c.doc.description && !c.doc.examples.length);
  for (const c of constants) if (!plain.includes(c)) out.push(valueHtml(c));
  if (plain.length) {
    out.push(`<div class="api-constants">${plain
      .map((c) => `<code id="${anchor(c.name)}" data-name="${escapeHtml(c.name.toLowerCase())}" title="${escapeHtml(c.type)}">${escapeHtml(c.name)}</code>`)
      .join("")}</div>`);
  }
  return out.join("\n");
}

function namespaceHtml(ns, level = 2) {
  const h = `h${level}`;
  const call = ns.call ? functionHtml(ns.call) : "";
  const intro = ns.call ? "" : block(ns.doc.description);
  return `<section class="api-section" id="${anchor(ns.name)}">
<${h}><code>${escapeHtml(ns.name)}</code></${h}>
${intro}
${call}
${membersHtml(ns.entries)}
${ns.nested.map((n) => namespaceHtml(n, 3)).join("\n")}
</section>`;
}

function page(api, version) {
  const groups = [
    { id: "series", title: "Prices and bar values", lede: "Series of the chart's bars: one value per bar. Combine them with the Series methods and pass them to the functions.", html: api.series.map(valueHtml).join("\n") },
    { id: "series-methods", title: "Series methods", lede: "Arithmetic, comparisons, logic and history on any Series: <code>close.sub(open)</code>, <code>close.gt(ta.sma(close, 20))</code>, <code>close.offset(1)</code>.", html: api.seriesMethods.map((e) => functionHtml(e)).join("\n") },
    { id: "functions", title: "Functions", lede: "Declarations, plots, alerts and helpers called without a namespace.", html: api.functions.map((e) => functionHtml(e)).join("\n") },
    ...(api.values.length ? [{ id: "values", title: "Other values", lede: "", html: api.values.map(valueHtml).join("\n") }] : []),
  ];
  const nav = [
    ...groups.map((g) => `<a href="#${g.id}">${g.title}</a>`),
    ...api.namespaces.map((n) => `<a href="#${anchor(n.name)}"><code>${escapeHtml(n.name)}</code></a>`),
  ].join("\n");
  const count =
    api.series.length + api.functions.length + api.values.length + api.seriesMethods.length +
    api.namespaces.reduce(function total(sum, n) {
      return sum + n.entries.length + n.nested.reduce(total, 0) + (n.call ? 1 : 0);
    }, 0);
  const description = `Reference of the OakScript API: ${count} functions, series and constants for indicators and strategies, with their parameters and examples.`;
  const body = [
    ...groups.map((g) => `<section class="api-section" id="${g.id}">
<h2>${g.title}</h2>
${g.lede ? `<p class="api-lede">${g.lede}</p>` : ""}
${g.html}
</section>`),
    ...api.namespaces.map((n) => namespaceHtml(n)),
  ].join("\n");
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Script API reference · OpenTrader</title>
  <meta name="description" content="${escapeHtml(description)}">
  <meta name="oakscriptjs-version" content="${version}">
  <link rel="canonical" href="https://opentrader.markets/script-api.html">
  <meta name="theme-color" content="#0f0f0f">
  <meta property="og:site_name" content="OpenTrader">
  <meta property="og:title" content="Script API reference · OpenTrader">
  <meta property="og:description" content="${escapeHtml(description)}">
  <meta property="og:url" content="https://opentrader.markets/script-api.html">
  <meta property="og:image" content="https://opentrader.markets/assets/site/editor.png">
  <meta property="og:type" content="website">
  <link rel="icon" href="assets/site/icon-64.png">
  <link rel="apple-touch-icon" href="assets/site/apple-touch-icon.png">
  <link rel="preload" href="assets/fonts/Outfit-Variable.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="stylesheet" href="site.css">
  <script type="application/ld+json">{"@context": "https://schema.org", "@type": "BreadcrumbList", "itemListElement": [{"@type": "ListItem", "position": 1, "name": "OpenTrader", "item": "https://opentrader.markets/"}, {"@type": "ListItem", "position": 2, "name": "Scripting", "item": "https://opentrader.markets/scripting.html"}, {"@type": "ListItem", "position": 3, "name": "Script API reference", "item": "https://opentrader.markets/script-api.html"}]}</script>
</head>
<body>

<header class="wrap top">
  <a class="top-logo" href="./"><img src="assets/site/logo.png" alt="OpenTrader" width="190" height="53"></a>
  <nav aria-label="Main">
    <details class="menu">
      <summary>Features</summary>
      <div class="menu-list">
        <a href="stock-screener.html">Stock screener</a>
        <a href="backtesting.html">Backtesting</a>
        <a href="bar-replay.html">Bar replay</a>
        <a href="technical-indicators.html">Indicators</a>
        <a href="drawing-tools.html">Drawing tools</a>
        <a href="scripting.html">Scripting</a>
        <a href="embed.html">Embed on your site</a>
        <a href="plugins.html">Plugins</a>
        <a href="./#features">All features</a>
      </div>
    </details>
    <details class="menu">
      <summary aria-current="true">Docs</summary>
      <div class="menu-list">
        <a href="guide.html">User guide</a>
        <a href="script-api.html" aria-current="page">Script API reference</a>
        <a href="plugin-metatrader.html">MetaTrader 5 plugin setup</a>
        <a href="plugin-interactive-brokers.html">Interactive Brokers plugin setup</a>
        <a href="plugin-ninjatrader.html">NinjaTrader 8 plugin setup</a>
        <a href="https://github.com/deepentropy/opentrader/issues">Report a problem</a>
      </div>
    </details>
    <a href="./#libraries">Libraries</a>
    <a href="https://github.com/deepentropy/opentrader">GitHub</a>
    <a class="btn" href="https://demo.opentrader.markets/">Try the demo</a>
    <a class="btn btn-main" href="download.html">Download</a>
  </nav>
</header>

<main class="wrap api">
  <nav class="crumbs" aria-label="Breadcrumb"><a href="./">OpenTrader</a> / <a href="scripting.html">Scripting</a> / <span aria-current="page">Script API reference</span></nav>
  <h1>Script API reference</h1>
  <p class="api-intro">Every function, series and constant a script can use, with its parameters and an example. The code editor shows the same help when you hover a name, complete it or type its arguments. Generated from <a href="https://github.com/deepentropy/oakscriptJS">oakscriptjs</a> ${version}.</p>
  <div class="api-layout">
    <aside class="api-side">
      <input class="api-search" type="search" placeholder="Search, e.g. sma, plot, entry" aria-label="Search the API" autocomplete="off">
      <nav class="api-toc" aria-label="Sections">
${nav}
      </nav>
    </aside>
    <div class="api-main">
${body}
      <p class="api-empty" hidden>Nothing matches this search.</p>
    </div>
  </div>
</main>

<footer class="foot">
  <div class="wrap">
    <p>OpenTrader is an independent project, not affiliated with any trading platform or data provider. It is for charting and research only and is not financial advice. MIT license.</p>
    <nav aria-label="Footer">
      <a href="./">Home</a>
      <a href="download.html">Download</a>
      <a href="https://demo.opentrader.markets/">Online demo</a>
      <a href="https://github.com/deepentropy/opentrader">GitHub</a>
      <a href="https://community.opentrader.markets/">Community</a>
      <a href="script-api.html">Script API</a>
      <a href="terms.html">Terms</a>
      <a href="privacy.html">Privacy</a>
      <a href="legal.html">Legal notice</a>
    </nav>
  </div>
</footer>

<script src="site.js"></script>
<script src="script-api.js"></script>
</body>
</html>
`;
}

const version = JSON.parse(readFileSync(path.join(pkgDir, "package.json"), "utf8")).version;
const html = page(readApi(), version);
// The website names no other platform or its language: a library description that does is fixed in the library.
const named = [...new Set(html.match(/\bPine(?:\s?Script)?\b|Trading\s?View/gi) ?? [])];
if (named.length) {
  const where = [...html.matchAll(/<(?:article|section)[^>]*id="([^"]+)"[^>]*>[^]*?(?=<article|<section|<\/section>)/g)]
    .filter((m) => /\bPine|Trading\s?View/i.test(m[0]))
    .map((m) => m[1]);
  console.error(`The descriptions of ${where.join(", ")} name ${named.join(", ")}: reword them in oakscriptjs.`);
  process.exit(1);
}
writeFileSync(outFile, html);
console.log(`docs/script-api.html: oakscriptjs ${version}, ${(html.length / 1024).toFixed(0)} KB`);
