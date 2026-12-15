/*
 * Monaco bootstrap for the OakScript editor.
 *
 * Lives in the lazily-imported editor chunk (OakScriptEditor.tsx) so monaco's
 * ~3 MB never touches the main bundle — the chart startup path is unchanged
 * until the drawer first opens.
 *
 * IntelliSense: every oakscriptjs .d.ts (the ESM build's) is inlined at
 * build time via import.meta.glob(?raw) and mounted into monaco's virtual FS
 * under file:///node_modules/oakscriptjs/, so `import { ta } from
 * "oakscriptjs"` in a user script resolves with full typings. The path glob
 * reaches into node_modules directly because the package's exports map only
 * exposes "." and "./runtime", not the individual declaration files.
 *
 * Theme: fixed token colors, backgrounds from the app theme tokens at apply
 * time so light/dark switches follow the app.
 */
import * as monaco from "monaco-editor";
import EditorWorker from "monaco-editor/esm/vs/editor/editor.worker?worker";
import TsWorker from "monaco-editor/esm/vs/language/typescript/ts.worker?worker";
import { importHints } from "./import-hints";
import { scriptGlobalsLib } from "./script-globals";
import { translate, translateWith } from "../../i18n/translator";

export { monaco };

/**
 * The editor's own colour swatches (a `#hex` or `rgb()` in the text) find colours with a look-behind regular
 * expression, which older WebKit (macOS before 13.3) cannot compile: every check of the text then throws. Off there.
 */
export const DEFAULT_COLOR_DECORATORS: "auto" | "never" = (() => {
  try {
    new RegExp("(?<=a)b");
    return "auto";
  } catch {
    return "never";
  }
})();

/**
 * The menus and tool bars of every editor take their tooltips from one factory, which each editor made sets to its
 * own services. An inline diff (a script's changes since its save) makes editors with services of their own, gone
 * once the diff closes: every menu opened after that threw "InstantiationService has been disposed" (app error report,
 * 0.6.5). A throwaway editor sets the factory back to the shared services.
 */
export function restoreMenuTooltips(): void {
  const editor = monaco.editor.create(document.createElement("div"), { automaticLayout: false });
  const model = editor.getModel();
  editor.dispose();
  model?.dispose();
}

const OAKSCRIPT_DTS = import.meta.glob("../../../node_modules/oakscriptjs/dist/esm/**/*.d.ts", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

/** Typings of the indicator library's helpers entry (`lightweight-charts-indicators/helpers`, imported by the
 *  source of a built-in indicator) and the modules it re-exports. */
const HELPERS_DTS = import.meta.glob(
  [
    "../../../node_modules/lightweight-charts-indicators/dist/helpers.d.ts",
    "../../../node_modules/lightweight-charts-indicators/dist/chart-context.d.ts",
    "../../../node_modules/lightweight-charts-indicators/dist/anchor-period.d.ts",
    "../../../node_modules/lightweight-charts-indicators/dist/other-symbol.d.ts",
    "../../../node_modules/lightweight-charts-indicators/dist/lower-tf-volume.d.ts",
    "../../../node_modules/lightweight-charts-indicators/dist/bar-time.d.ts",
  ],
  { query: "?raw", import: "default", eager: true },
) as Record<string, string>;

/** Resolve a CSS custom property to #rrggbb for monaco (which rejects CSS
 *  color functions). Handles the #hex and rgb()/rgba() forms our tokens use. */
function cssHexColor(name: string, fallback: string): string {
  const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  if (/^#[0-9a-f]{6}$/i.test(raw)) return raw;
  if (/^#[0-9a-f]{3}$/i.test(raw)) {
    return "#" + raw.slice(1).split("").map((c) => c + c).join("");
  }
  const m = raw.match(/^rgba?\(\s*(\d+)\s*[, ]\s*(\d+)\s*[, ]\s*(\d+)/);
  if (m) {
    const hex = (v: string) => Number(v).toString(16).padStart(2, "0");
    return `#${hex(m[1])}${hex(m[2])}${hex(m[3])}`;
  }
  return fallback;
}

let installed = false;

/** One-time worker + language service setup. Idempotent. */
export function setupMonaco(): void {
  if (installed) return;
  installed = true;

  self.MonacoEnvironment = {
    getWorker: (_workerId: string, label: string) =>
      label === "javascript" || label === "typescript" ? new TsWorker() : new EditorWorker(),
  };

  // monaco-editor 0.55 moved languages.typescript to the top-level
  // `typescript` export (CHANGELOG 0.53).
  const ts = monaco.typescript;
  const js = ts.javascriptDefaults;
  js.setCompilerOptions({
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.NodeJs,
    // No DOM lib: user scripts never touch the DOM, and its globals (close,
    // open, name, …) would collide with oakscriptjs's global Series (close,
    // open) declared below, mistyping them as Window methods.
    lib: ["esnext"],
    allowNonTsExtensions: true,
    allowJs: true,
    // Type-check user JS against the oakscriptjs typings (the API is fully
    // typed; default laxness — no noImplicitAny — keeps untyped code quiet).
    checkJs: true,
    noEmit: true,
    esModuleInterop: true,
    // Belt and braces for the bare "oakscriptjs" import: node resolution
    // finds it via the virtual node_modules + package.json below; the paths
    // mapping short-circuits it even if that lookup regresses.
    baseUrl: "file:///",
    paths: {
      oakscriptjs: ["node_modules/oakscriptjs/dist/esm/index"],
      "oakscriptjs/script": ["node_modules/oakscriptjs/dist/esm/script/index"],
      "oakscriptjs/runtime": ["node_modules/oakscriptjs/dist/esm/runtime/index"],
      "lightweight-charts-indicators/helpers": ["node_modules/lightweight-charts-indicators/dist/helpers"],
    },
  });
  js.setDiagnosticsOptions({ noSemanticValidation: false, noSyntaxValidation: false });

  // Inlay hints for imports (Editor settings): the editor's inlayHints option turns them on or off.
  monaco.languages.registerInlayHintsProvider("javascript", {
    provideInlayHints(model) {
      if (!model.uri.path.startsWith("/oakscript/")) return { hints: [], dispose() {} };
      const hints = importHints(model.getValue()).map((h) => ({
        position: { lineNumber: h.line, column: h.column },
        label: h.version ? translateWith("v{0}", h.version) : translate("cannot be loaded"),
        paddingLeft: true,
      }));
      return { hints, dispose() {} };
    },
  });

  for (const [path, source] of Object.entries(OAKSCRIPT_DTS)) {
    // The package's own script globals have no doc comments and would be the ones a hover shows: the documented
    // globals are declared below instead.
    if (path.replace(/\\/g, "/").endsWith("/script/globals.d.ts")) continue;
    const rel = path.slice(path.indexOf("oakscriptjs/"));
    js.addExtraLib(source, `file:///node_modules/${rel.replace(/\\/g, "/")}`);
  }
  js.addExtraLib(
    JSON.stringify({ name: "oakscriptjs", types: "./dist/esm/index.d.ts" }),
    "file:///node_modules/oakscriptjs/package.json",
  );
  for (const [path, source] of Object.entries(HELPERS_DTS)) {
    const rel = path.slice(path.indexOf("lightweight-charts-indicators/"));
    js.addExtraLib(source, `file:///node_modules/${rel.replace(/\\/g, "/")}`);
  }

  // Script-style sources use the API as implicit globals (no import; the worker injects the same set), declared from
  // the installed .d.ts so they track the package.
  const files = Object.fromEntries(Object.entries(OAKSCRIPT_DTS).map(([p, s]) => [p.replace(/\\/g, "/"), s]));
  const entry = Object.keys(files).find((p) => p.endsWith("oakscriptjs/dist/esm/script/index.d.ts"));
  const lib = entry && scriptGlobalsLib(files, entry);
  if (lib) js.addExtraLib(lib, "file:///oakscript-globals.d.ts");
}

/** (Re)define + activate the oak theme for the given app theme. Re-run on
 *  theme switches: backgrounds re-read the app tokens at call time. */
export function applyOakTheme(theme: "dark" | "light"): void {
  const bg = cssHexColor("--ot-chart-bg", theme === "dark" ? "#0f0f0f" : "#ffffff");
  if (theme === "dark") {
    // Token palette (DESIGN.md).
    monaco.editor.defineTheme("oak-dark", {
      base: "vs-dark",
      inherit: true,
      rules: [
        { token: "comment", foreground: "808080" },
        { token: "keyword", foreground: "42BDA8" },
        { token: "number", foreground: "F57F17" },
        { token: "string", foreground: "F77C80" },
        { token: "identifier", foreground: "DBDBDB" },
        { token: "type.identifier", foreground: "5B9CF6" },
      ],
      colors: {
        "editor.background": bg,
        "editorLineNumber.foreground": "#808080",
        "editorLineNumber.activeForeground": "#DBDBDB",
        // Import hints (the reference's colours).
        "editorInlayHint.foreground": "#9C9C9C",
        "editorInlayHint.background": "#222222",
      },
    });
    monaco.editor.setTheme("oak-dark");
  } else {
    // No light token palette — monaco's stock light plus our bg.
    monaco.editor.defineTheme("oak-light", {
      base: "vs",
      inherit: true,
      rules: [],
      colors: { "editor.background": bg },
    });
    monaco.editor.setTheme("oak-light");
  }
}
