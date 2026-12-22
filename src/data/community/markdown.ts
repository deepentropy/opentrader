/*
 * Markdown of community posts and comments, to safe HTML. The text is escaped first, then a small subset is
 * rendered: paragraphs (a line break stays one), headings, bold / italic / strikethrough, inline code and code
 * blocks (coloured, highlight.ts; `data-lang` names their language when known), quotes, lists, tables, rules, links (http and https only) and bare addresses. No raw HTML, no images.
 * Links carry `data-external`: the panel opens them in the browser. `$AAPL` mentions carry `data-ticker`: the
 * panel shows the symbol on the chart (the website opens its community).
 */

import { codeLanguage, highlightCode } from "./highlight";

const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ESC[c]);

const link = (url: string, text: string) => `<a href="${url}" data-external="1" rel="noopener noreferrer">${text}</a>`;

/** `$AAPL`, `$BRK.B`: a dollar sign, a capital, up to 6 capitals or digits (not `$5`, not `US$`). */
const TICKER = /(^|[^\w$])\$([A-Z][A-Z0-9]{0,5}(?:\.[A-Z])?)(?![\w.]*\w)/g;

/** Bare address: trailing punctuation stays outside. */
const AUTOLINK = /\bhttps?:\/\/[^\s<]+[^\s<.,:;!?'")\]]/g;

function emphasis(s: string): string {
  return s
    .replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^\w])__(?=\S)([\s\S]*?\S)__(?!\w)/g, "$1<strong>$2</strong>")
    .replace(/(^|[^*\w])\*(?=[^\s*])([^*\n]*?[^\s*])\*(?![*\w])/g, "$1<em>$2</em>")
    .replace(/(^|[^\w])_(?=[^\s_])([^_\n]*?[^\s_])_(?!\w)/g, "$1<em>$2</em>")
    .replace(/~~(?=\S)([\s\S]*?\S)~~/g, "<del>$1</del>");
}

export function renderInline(src: string): string {
  const kept: string[] = [];
  const keep = (html: string) => `\u0000${kept.push(html) - 1}\u0000`;
  const putBack = (html: string) => html.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => kept[Number(i)]);
  // Code spans and links first: nothing inside them is formatted again.
  let s = src.replace(/\u0000/g, "").replace(/`([^`\n]+)`/g, (_m, code: string) => keep(`<code>${esc(code)}</code>`));
  // The code in a link's text is put back here, in the text alone: never in an address, where its HTML would end the attribute.
  s = s.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, (_m, text: string, url: string) => keep(link(esc(url), putBack(emphasis(esc(text))))));
  s = s.replace(AUTOLINK, (url) => keep(link(esc(url), esc(url))));
  s = s.replace(TICKER, (_m, before: string, t: string) => before + keep(`<a href="/t/${t}" data-ticker="${t}" class="cm-ticker">$${t}</a>`));
  s = emphasis(esc(s));
  return putBack(s);
}

const FENCE = /^\s*```/;
/** The language a fence names (```pine). */
const FENCE_NAME = /^\s*```\s*([^\s`]*)/;
const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const RULE = /^\s*([-*_])(\s*\1){2,}\s*$/;
const QUOTE = /^\s*>\s?/;
const ITEM = /^\s*([-*+]|\d{1,9}[.)])\s+(.*)$/;
/** The line under a table's head: at least two columns of dashes. */
const TABLE_SEP = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)+\|?\s*$/;

const cells = (line: string) => line.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());

function startsBlock(line: string, next: string | undefined): boolean {
  return FENCE.test(line) || HEADING.test(line) || RULE.test(line) || QUOTE.test(line) || ITEM.test(line) || (line.includes("|") && next !== undefined && TABLE_SEP.test(next));
}

/** `quoted`: inside a quote, whose code blocks are not numbered (codeBlocks does not see them). `found`: takes the
 *  numbered code blocks instead of rendering them (codeBlocksOf: one reading of the lines gives both). */
export function renderMarkdown(src: string, quoted = false, found?: CodeBlock[]): string {
  const lines = src.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  let i = 0;
  let block = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    if (FENCE.test(line)) {
      const fence = FENCE_NAME.exec(line)![1];
      const from = i;
      const code: string[] = [];
      for (i++; i < lines.length && !FENCE.test(lines[i]); i++) code.push(lines[i]);
      i++;
      const text = code.join("\n");
      if (found) {
        found.push({ code: text, from, to: Math.min(i, lines.length) - 1 });
        continue;
      }
      const lang = codeLanguage(fence, text);
      const attrs = (quoted ? "" : ` data-block="${block++}"`) + (lang.name ? ` data-lang="${esc(lang.name)}"` : "");
      out.push(`<pre${attrs}><code>${highlightCode(text, lang.grammar, !quoted && code.length > 1)}</code></pre>`);
      continue;
    }
    const h = HEADING.exec(line);
    if (h) {
      const level = Math.min(h[1].length + 2, 6);
      out.push(`<h${level}>${renderInline(h[2])}</h${level}>`);
      i++;
      continue;
    }
    if (RULE.test(line)) {
      out.push("<hr>");
      i++;
      continue;
    }
    if (QUOTE.test(line)) {
      const inner: string[] = [];
      for (; i < lines.length && QUOTE.test(lines[i]); i++) inner.push(lines[i].replace(QUOTE, ""));
      out.push(`<blockquote>${renderMarkdown(inner.join("\n"), true)}</blockquote>`);
      continue;
    }
    if (ITEM.test(line)) {
      const ordered = /^\s*\d/.test(line);
      const sameKind = (l: string | undefined) => l !== undefined && ITEM.test(l) && /^\s*\d/.test(l) === ordered;
      const items: string[] = [];
      for (; i < lines.length; i++) {
        const m = ITEM.exec(lines[i]);
        if (m) items.push(m[2]);
        // A continuation line, indented under its item.
        else if (/^\s{2,}\S/.test(lines[i]) && items.length) items[items.length - 1] += "\n" + lines[i].trim();
        else if (!lines[i].trim()) {
          // Blank lines between items keep one list ("1." ... "2." numbered 1 and 2, not 1 and 1).
          let next = i;
          while (next < lines.length && !lines[next].trim()) next++;
          if (!sameKind(lines[next])) break;
          i = next - 1;
        } else break;
      }
      // An ordered list counts from its first number, as written.
      const first = ordered ? parseInt(line.trim(), 10) : 1;
      const tag = ordered ? "ol" : "ul";
      const start = first !== 1 ? ` start="${first}"` : "";
      out.push(`<${tag}${start}>${items.map((t) => `<li>${renderInline(t).replace(/\n/g, "<br>")}</li>`).join("")}</${tag}>`);
      continue;
    }
    if (line.includes("|") && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1])) {
      const head = cells(line);
      const rows: string[][] = [];
      for (i += 2; i < lines.length && lines[i].includes("|") && lines[i].trim(); i++) rows.push(cells(lines[i]));
      out.push(
        `<table><thead><tr>${head.map((c) => `<th>${renderInline(c)}</th>`).join("")}</tr></thead><tbody>` +
          rows.map((r) => `<tr>${head.map((_c, k) => `<td>${renderInline(r[k] ?? "")}</td>`).join("")}</tr>`).join("") +
          "</tbody></table>",
      );
      continue;
    }
    const para: string[] = [];
    for (; i < lines.length && lines[i].trim() && (para.length === 0 || !startsBlock(lines[i], lines[i + 1])); i++) para.push(lines[i].trim());
    out.push(`<p>${para.map(renderInline).join("<br>")}</p>`);
  }
  return out.join("");
}

/** A code block of a text: its code and its lines (the opening fence, the closing one or the text's end). */
type CodeBlock = { code: string; from: number; to: number };

/** The blocks renderMarkdown numbers, in its order: a fence it takes as the text of a list's item is not one. */
function codeBlocksOf(lines: string[]): CodeBlock[] {
  const blocks: CodeBlock[] = [];
  renderMarkdown(lines.join("\n"), false, blocks);
  return blocks;
}

/** The code of each code block of a text, in the order renderMarkdown numbers them (`data-block`). */
export function codeBlocks(src: string): string[] {
  return codeBlocksOf(src.replace(/\r\n?/g, "\n").split("\n")).map((b) => b.code);
}

/** The text with code block `index` holding `code` instead (its fences kept); the text as it was without that block. */
export function replaceCodeBlock(src: string, index: number, code: string): string {
  const lines = src.replace(/\r\n?/g, "\n").split("\n");
  const b = codeBlocksOf(lines)[index];
  if (!b) return src;
  const closed = b.to > b.from && FENCE.test(lines[b.to]);
  return [...lines.slice(0, b.from + 1), ...code.replace(/\r\n?/g, "\n").replace(/\n+$/, "").split("\n"), closed ? lines[b.to] : "```", ...lines.slice(b.to + 1)].join("\n");
}

/** The text without its Markdown marks, on one line (previews in the list). */
export function plainText(src: string): string {
  return src
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, "$1")
    .replace(/^\s*(#{1,6}|>|[-*+]|\d{1,9}[.)])\s+/gm, "")
    .replace(/^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)+\|?\s*$/gm, "")
    .replace(/(\*\*|__|~~|`)/g, "")
    .replace(/\|/g, " ")
    .replace(/(^|[^\w*])\*(?=\S)([^*\n]*?\S)\*/g, "$1$2")
    .replace(/(^|[^\w])_(?=\S)([^_\n]*?\S)_(?!\w)/g, "$1$2")
    .replace(/\s+/g, " ")
    .trim();
}
