/*
 * Colours for the code blocks of community posts: comments, strings, numbers, keywords, constants, function
 * calls and namespaces (`ta.`, `math.`), in the script editor's palette (community.css). The language is the
 * fence's (```pine, ```js, ```python…), else guessed from the code; text the tokenizer doesn't know stays plain.
 * Each line starts with an empty numbered span (its number drawn by CSS, so it isn't copied with the code).
 */

type Grammar = {
  /** Line comment starts. */
  line: string[];
  /** Block comments: start and end. */
  block: [string, string][];
  /** String quotes; `triple`: Python's """…""" and '''…'''. */
  quotes: string[];
  triple?: boolean;
  keywords: Set<string>;
  constants: Set<string>;
  /** Names read as namespaces or types wherever they appear (Pine's `ta`, `color`…). */
  namespaces?: Set<string>;
  /** Built-in values (Pine's `close`, `bar_index`). */
  builtins?: Set<string>;
  /** SQL: keywords in any case. */
  anyCase?: boolean;
};

const words = (s: string) => new Set(s.split(/\s+/).filter(Boolean));

const SCRIPT_NAMESPACES = words(`ta math str array map matrix input color strategy request line label box table plot
  syminfo timeframe barstate session chart polyline linefill runtime log location shape size position xloc yloc extend
  display hline format currency dividends earnings splits order alert ticker text font adjustment backadjustment
  settlement_as_close scale plot_style`);
const SCRIPT_BUILTINS = words("open high low close volume time time_close bar_index last_bar_index hl2 hlc3 ohlc4 hlcc4 timenow");

const JS: Grammar = {
  line: ["//"],
  block: [["/*", "*/"]],
  quotes: ['"', "'", "`"],
  keywords: words(`const let var function return if else for while do switch case break continue new class extends
    import export from of in typeof instanceof try catch finally throw async await yield default this super interface
    type enum implements readonly public private protected static as delete void`),
  constants: words("true false null undefined NaN Infinity na"),
  namespaces: SCRIPT_NAMESPACES,
  builtins: SCRIPT_BUILTINS,
};

const PINE: Grammar = {
  line: ["//"],
  block: [],
  quotes: ['"', "'"],
  keywords: words(`if else for to by while switch var varip import export method type and or not in series simple
    const indicator strategy library enum continue break`),
  constants: words("true false na"),
  namespaces: words([...SCRIPT_NAMESPACES].join(" ") + " int float bool string"),
  builtins: SCRIPT_BUILTINS,
};

const GRAMMARS: Record<string, Grammar> = {
  js: JS,
  pine: PINE,
  python: {
    line: ["#"],
    block: [],
    quotes: ['"', "'"],
    triple: true,
    keywords: words(`def class return if elif else for while in not and or is import from as with try except finally
      raise pass break continue lambda yield global nonlocal assert del async await match case`),
    constants: words("True False None self"),
  },
  rust: {
    line: ["//"],
    block: [["/*", "*/"]],
    quotes: ['"'],
    keywords: words(`fn let mut pub struct enum impl trait use mod crate self Self super match if else loop while for in
      return break continue as where const static ref move dyn async await unsafe type`),
    constants: words("true false None Some Ok Err"),
  },
  c: {
    line: ["//"],
    block: [["/*", "*/"]],
    quotes: ['"', "'"],
    keywords: words(`if else for while do switch case break continue return new class struct enum public private
      protected static const void int long short char float double bool boolean string var auto namespace using
      import package func go defer interface extends implements try catch finally throw this override virtual`),
    constants: words("true false null nullptr nil"),
  },
  sql: {
    line: ["--"],
    block: [["/*", "*/"]],
    quotes: ["'", '"'],
    keywords: words(`select from where and or not insert into values update set delete create table index join left
      right inner outer on group by order having limit offset as distinct union all is in like between case when then
      else end primary key asc desc with`),
    constants: words("null true false"),
    anyCase: true,
  },
  json: { line: [], block: [], quotes: ['"'], keywords: new Set(), constants: words("true false null") },
  shell: {
    line: ["#"],
    block: [],
    quotes: ['"', "'"],
    keywords: words("if then else elif fi for do done while until case esac function in export local return set unset"),
    constants: new Set(),
  },
};

/** The fence's names of each grammar. */
const ALIASES: Record<string, string> = {
  js: "js", javascript: "js", jsx: "js", mjs: "js", ts: "js", typescript: "js", tsx: "js", oak: "js", oakscript: "js",
  pine: "pine", pinescript: "pine",
  py: "python", python: "python",
  rs: "rust", rust: "rust",
  c: "c", cpp: "c", "c++": "c", h: "c", java: "c", cs: "c", csharp: "c", go: "c", kotlin: "c", swift: "c", mql5: "c", mq5: "c", mql4: "c",
  sql: "sql",
  json: "json",
  sh: "shell", bash: "shell", shell: "shell", zsh: "shell", console: "shell", powershell: "shell", ps1: "shell",
};

/** The languages' names shown on a block (names: not translated), per fence name. */
const NAMES: Record<string, string> = {
  js: "JavaScript", javascript: "JavaScript", jsx: "JavaScript", mjs: "JavaScript", ts: "TypeScript", typescript: "TypeScript", tsx: "TypeScript",
  oak: "OakScript", oakscript: "OakScript", pine: "Pine", pinescript: "Pine", py: "Python", python: "Python", rs: "Rust", rust: "Rust",
  c: "C", cpp: "C++", "c++": "C++", h: "C", java: "Java", cs: "C#", csharp: "C#", go: "Go", kotlin: "Kotlin", swift: "Swift",
  mql5: "MQL5", mq5: "MQL5", mql4: "MQL4", sql: "SQL", json: "JSON", sh: "Shell", bash: "Bash", shell: "Shell", zsh: "Shell",
  console: "Shell", powershell: "PowerShell", ps1: "PowerShell",
};

const PLAIN = new Set(["text", "txt", "plain", "plaintext", "none", "csv", "log"]);

/** A script declared by the code (`indicator("…"`, `strategy("…"`): Pine with its `//@version`, else OakScript. */
const DECLARES = /^\s*(?:indicator|strategy|library)\s*\(/m;
const PINE_VERSION = /^\s*\/\/\s*@version\s*=/m;

/** The grammar of a block (null: plain text) and its name, from its fence's name or its code. */
export function codeLanguage(fence: string, code: string): { grammar: string | null; name: string | null } {
  const name = fence.toLowerCase();
  if (PLAIN.has(name)) return { grammar: null, name: null };
  if (PINE_VERSION.test(code)) return { grammar: "pine", name: "Pine" };
  if (name in ALIASES) {
    const script = DECLARES.test(code) && ALIASES[name] === "js";
    return { grammar: ALIASES[name], name: script ? "OakScript" : NAMES[name] };
  }
  if (DECLARES.test(code)) return { grammar: "js", name: "OakScript" };
  if (name) return { grammar: "c", name: null };
  if (/^\s*(def|class)\s+\w+.*:\s*$/m.test(code) || /^\s*(from\s+\S+\s+)?import\s+\w+\s*$/m.test(code)) return { grammar: "python", name: null };
  if (/^\s*[{[]/.test(code) && /^\s*"[^"]+"\s*:/m.test(code)) return { grammar: "json", name: null };
  return { grammar: "c", name: null };
}

const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ESC[c]);

const NUMBER = /(?:0[xX][\da-fA-F_]+|0[bB][01_]+|(?:\d[\d_]*\.?[\d_]*|\.\d[\d_]*)(?:[eE][+-]?\d+)?)[a-zA-Z]*/y;
const IDENT = /[A-Za-z_$][\w$]*/y;
/** The next character after spaces. */
const NEXT = /\s*(\S)/y;

const at = (re: RegExp, code: string, i: number) => {
  re.lastIndex = i;
  return re.exec(code);
};

/** The code's tokens: [class or "" for plain, text]. */
function tokens(code: string, g: Grammar): [string, string][] {
  const out: [string, string][] = [];
  const push = (cls: string, text: string) => {
    const last = out[out.length - 1];
    if (last && last[0] === cls) last[1] += text;
    else out.push([cls, text]);
  };
  let i = 0;
  let prevSignificant = "";
  while (i < code.length) {
    const lineStart = g.line.find((s) => code.startsWith(s, i));
    if (lineStart) {
      const end = code.indexOf("\n", i);
      const to = end < 0 ? code.length : end;
      push("hl-com", code.slice(i, to));
      i = to;
      continue;
    }
    const block = g.block.find(([s]) => code.startsWith(s, i));
    if (block) {
      const end = code.indexOf(block[1], i + block[0].length);
      const to = end < 0 ? code.length : end + block[1].length;
      push("hl-com", code.slice(i, to));
      i = to;
      continue;
    }
    const ch = code[i];
    if (g.quotes.includes(ch)) {
      const triple = g.triple && code.startsWith(ch.repeat(3), i);
      const close = triple ? ch.repeat(3) : ch;
      let j = i + close.length;
      while (j < code.length) {
        if (code[j] === "\\") j += 2;
        else if (code.startsWith(close, j)) {
          j += close.length;
          break;
        } else if (code[j] === "\n" && !triple && ch !== "`") break;
        else j++;
      }
      push("hl-str", code.slice(i, Math.min(j, code.length)));
      i = Math.min(j, code.length);
      prevSignificant = "x";
      continue;
    }
    if (/\d/.test(ch) || (ch === "." && /\d/.test(code[i + 1] ?? ""))) {
      if (!/[\w$]/.test(code[i - 1] ?? "")) {
        const m = at(NUMBER, code, i)!;
        push("hl-num", m[0]);
        i += m[0].length;
        prevSignificant = "x";
        continue;
      }
    }
    const id = at(IDENT, code, i);
    if (id) {
      const w = id[0];
      const key = g.anyCase ? w.toLowerCase() : w;
      const after = at(NEXT, code, i + w.length)?.[1];
      const member = prevSignificant === ".";
      let cls = "";
      if (!member && g.keywords.has(key)) cls = "hl-kw";
      else if (!member && g.constants.has(key)) cls = "hl-con";
      else if (after === "(") cls = "hl-fn";
      else if (!member && (g.namespaces?.has(w) || (after === "." && /^[A-Z]/.test(w)))) cls = "hl-ns";
      else if (!member && g.builtins?.has(w)) cls = "hl-bi";
      push(cls, w);
      i += w.length;
      prevSignificant = "x";
      continue;
    }
    push("", ch);
    if (!/\s/.test(ch)) prevSignificant = ch;
    i++;
  }
  return out;
}

/** The code as HTML: escaped, its tokens in coloured spans, each line led by its numbered span (`numbered`). */
export function highlightCode(code: string, grammar: string | null, numbered: boolean): string {
  const list: [string, string][] = grammar && GRAMMARS[grammar] ? tokens(code, GRAMMARS[grammar]) : [["", code]];
  let n = 1;
  const num = () => (numbered ? `<span class="cm-ln" data-n="${n++}"></span>` : "");
  let html = num();
  for (const [cls, text] of list) {
    // A token over several lines (a block comment, a long string) is closed and opened again on each line.
    text.split("\n").forEach((part, k) => {
      if (k) html += "\n" + num();
      if (part) html += cls ? `<span class="${cls}">${esc(part)}</span>` : esc(part);
    });
  }
  return html;
}
