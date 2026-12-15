import { describe, expect, it } from "vitest";
import { codeLanguage, highlightCode } from "../highlight";
import { renderMarkdown } from "../markdown";

describe("code block languages", () => {
  it("reads the fence, and tells a script from its code", () => {
    expect(codeLanguage("python", "x = 1")).toEqual({ grammar: "python", name: "Python" });
    expect(codeLanguage("js", 'indicator("Gaps");')).toEqual({ grammar: "js", name: "OakScript" });
    expect(codeLanguage("js", "const a = 1;")).toEqual({ grammar: "js", name: "JavaScript" });
    expect(codeLanguage("", "//@version=6\nindicator(\"x\")")).toEqual({ grammar: "pine", name: "Pine" });
    expect(codeLanguage("", 'strategy("x")')).toEqual({ grammar: "js", name: "OakScript" });
    expect(codeLanguage("text", "if x")).toEqual({ grammar: null, name: null });
    expect(codeLanguage("", "def f(x):\n  return x")).toEqual({ grammar: "python", name: null });
  });
});

describe("code colours", () => {
  it("colours comments, strings, numbers, keywords, calls and namespaces", () => {
    expect(highlightCode('const n = ta.sma(close, 14); // "avg"', "js", false)).toBe(
      '<span class="hl-kw">const</span> n = <span class="hl-ns">ta</span>.<span class="hl-fn">sma</span>(<span class="hl-bi">close</span>, <span class="hl-num">14</span>); <span class="hl-com">// &quot;avg&quot;</span>',
    );
    // A member named as a keyword stays a member: color.new is a call.
    expect(highlightCode("color.new(x)", "js", false)).toBe('<span class="hl-ns">color</span>.<span class="hl-fn">new</span>(x)');
    expect(highlightCode("SELECT a FROM t -- note", "sql", false)).toBe('<span class="hl-kw">SELECT</span> a <span class="hl-kw">FROM</span> t <span class="hl-com">-- note</span>');
  });
  it("escapes the code and keeps each line its own number", () => {
    expect(highlightCode("/* a\nb */ x<y", "js", true)).toBe(
      '<span class="cm-ln" data-n="1"></span><span class="hl-com">/* a</span>\n<span class="cm-ln" data-n="2"></span><span class="hl-com">b */</span> x&lt;y',
    );
    expect(highlightCode("<b>", null, false)).toBe("&lt;b&gt;");
  });
  it("leaves an unclosed string at its line's end", () => {
    expect(highlightCode('a = "open\nb', "python", false)).toBe('a = <span class="hl-str">&quot;open</span>\nb');
  });
  it("names the block's language in the rendered text", () => {
    expect(renderMarkdown("```python\nx = 1\n```")).toBe('<pre data-block="0" data-lang="Python"><code>x = <span class="hl-num">1</span></code></pre>');
  });
});
