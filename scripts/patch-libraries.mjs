// Fixes in installed library builds, applied after `npm install` / `npm ci` (postinstall).
//
// Chart library: a price scale keeps one price-range snapshot for both gestures: dragging the chart (scroll) and
// dragging the price axis (scale). Ending an axis drag clears it even when no axis drag started, so a press and release
// on the price axis while the chart is being dragged (a second finger on a phone) leaves the chart drag without its
// snapshot: every later drag of the chart throws "Value is null". The fix: ending an axis drag that never started
// changes nothing.
//
// Code editor: the script API's documentation gives each function an example as a fenced code block (`@example`).
// The editor's TypeScript mode writes a tag as "@example — text" on one line and joins the text's parts with spaces,
// so the fence is not at the start of a line and the code is shown as plain text. The fix: an example starts on its
// own line, its text as written. It also writes a parameter as "name — text" while the documentation writes
// "name - text": the hover and the parameter hints showed "— -". The fix: the text's own leading dash is dropped.
//
// Script polylines: a point sits on a bar only, so a step line drawn by a script has its corners on the bars, while the
// reference app centres each step on its bar. The fix: a point's bar index can be half-way between two bars (10.5: between
// bars 10 and 11). The script API gives such a point the time of the bar before it and `half`, and the renderer draws it
// half a bar further right. Before, a point with such an index was dropped.
//
// Each fix names the exact text it replaces; a library update that changes it stops the install, so the fix is looked
// at again instead of silently dropped.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const modules = fileURLToPath(new URL("../node_modules/", import.meta.url));

export const FIXES = [
  {
    file: "lightweight-charts/dist/lightweight-charts.production.mjs",
    from: "f_(){this.qe()||this.Fo()||(this.Po=null,this.co=null)}",
    to: "f_(){this.qe()||this.Fo()||null===this.Po||(this.Po=null,this.co=null)}",
  },
  {
    file: "lightweight-charts/dist/lightweight-charts.development.mjs",
    from: `    _internal_endScale() {
        if (this._internal_isPercentage() || this._internal_isIndexedTo100()) {
            return;
        }
        this._private__scaleStartPoint = null;`,
    to: `    _internal_endScale() {
        if (this._internal_isPercentage() || this._internal_isIndexedTo100()) {
            return;
        }
        if (this._private__scaleStartPoint === null) {
            return;
        }
        this._private__scaleStartPoint = null;`,
  },
  {
    file: "monaco-editor/esm/vs/language/typescript/languageFeatures.js",
    from: `    if (rest.length > 0) tagLabel += \` \\u2014 \${rest.map((r) => r.text).join(" ")}\`;
  } else if (Array.isArray(tag.text)) {`,
    to: `    if (rest.length > 0) tagLabel += \` \\u2014 \${rest.map((r) => r.text).join(" ").replace(/^\\s*-\\s+/, "")}\`;
  } else if (tag.name === "example" && tag.text) {
    tagLabel += "  \\n" + (Array.isArray(tag.text) ? tag.text.map((r) => r.text).join("") : tag.text);
  } else if (Array.isArray(tag.text)) {`,
  },
  {
    file: "monaco-editor/esm/vs/language/typescript/languageFeatures.js",
    from: `          documentation: {
            value: displayPartsToString(p.documentation)
          }`,
    to: `          documentation: {
            value: displayPartsToString(p.documentation).replace(/^\\s*-\\s+/, "")
          }`,
  },
  {
    file: "oakscriptjs/dist/esm/drawing/output.js",
    from: `            const time = x === null ? NaN : xTime(x, p.xloc);
            if (ok(time, point.price))
                points.push({ time, price: point.price });`,
    to: `            const half = p.xloc === 'bar_index' && x !== null && x - Math.floor(x) === 0.5;
            const time = x === null ? NaN : xTime(half ? Math.floor(x) : x, p.xloc);
            if (ok(time, point.price))
                points.push(half ? { time, price: point.price, half } : { time, price: point.price });`,
  },
  {
    file: "lightweight-charts-indicators/dist/render.mjs",
    from: `  const pts = [];
  for (const p of poly.points) {
    const x = drawingX(env, poly, p.time);
    const y = drawingY(env, poly, p.price);
    if (x != null && y != null)
      pts.push([x, y]);`,
    to: `  const pts = [];
  const halfBar = poly.points.some((p) => p.half) ? (env.timeScale.logicalToCoordinate(1) - env.timeScale.logicalToCoordinate(0)) / 2 : 0;
  for (const p of poly.points) {
    const x = drawingX(env, poly, p.time);
    const y = drawingY(env, poly, p.price);
    if (x != null && y != null)
      pts.push([p.half ? x + halfBar : x, y]);`,
  },
];

/** Applies the fixes; returns the files changed. Throws when a build has neither the old nor the fixed text. */
export function patchLibraries(dir = modules) {
  const changed = [];
  for (const { file, from, to } of FIXES) {
    const path = dir + file;
    const text = readFileSync(path, "utf8").replace(/\r\n/g, "\n");
    if (text.includes(to)) continue;
    if (text.split(from).length !== 2) throw new Error(`patch-libraries: ${file} changed, check the fix by hand`);
    writeFileSync(path, text.replace(from, to));
    changed.push(file);
  }
  return changed;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const changed = patchLibraries();
  if (changed.length) console.log(`patch-libraries: ${changed.join(", ")}`);
}
