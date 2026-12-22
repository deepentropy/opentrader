import { describe, expect, it, vi } from "vitest";

// The editor opening (a window event) is App's; kv falls back to localStorage.
vi.mock("../../app-events", () => ({ emitAppEvent: vi.fn() }));
const storage = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (k: string) => storage.get(k) ?? null,
  setItem: (k: string, v: string) => void storage.set(k, v),
  removeItem: (k: string) => void storage.delete(k),
});
import { codeBlocks, renderMarkdown, replaceCodeBlock } from "../markdown";
import { bodyWithScript, newerCode, openPostScript, scriptTitle, skipUpdate, takeUpdate, tieSharedPost } from "../post-scripts";
import { createScript, loadScript, scriptsOfPost, setScriptPost } from "../../oakscript-store";
import type { Post } from "../api";

const v1 = 'indicator("Gaps", { overlay: true });\nplot(close);';
const v2 = 'indicator("Gaps", { overlay: true });\nplot(open);';
const body = (code: string) => "My indicator:\n\n```js\n" + code + "\n```\n\nNotes:\n\n```\nnot a script\n```";
let n = 0;
const post = (over: Partial<Post> = {}): Post =>
  ({ id: `p${++n}`, title: "Gaps post", author: "vetrivel", body: body(v1), created_at: 1000, edited_at: null, own: false, deleted: false, removed: false, ...over }) as Post;

describe("code blocks of a post", () => {
  it("lists and numbers the code blocks, not the quoted ones", () => {
    const text = body(v1) + "\n\n> ```\n> quoted\n> ```";
    expect(codeBlocks(text)).toEqual([v1, "not a script"]);
    const html = renderMarkdown(text);
    expect(html).toContain('<pre data-block="0" data-lang="OakScript">');
    expect(html).toContain('<pre data-block="1">');
    expect(html).not.toContain('data-block="2"');
  });

  it("replaces one block, keeping its fences and the rest of the text", () => {
    expect(replaceCodeBlock(body(v1), 0, v2 + "\n\n")).toBe(body(v2));
    expect(replaceCodeBlock("a\n```\nold", 0, "new")).toBe("a\n```\nnew\n```");
    expect(replaceCodeBlock("no code", 0, "x")).toBe("no code");
  });

  it("gives each rendered block its own code, whatever is fenced elsewhere", () => {
    const unescape = (html: string) => html.replace(/<[^>]+>/g, "").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
    const rendered = (text: string) => [...renderMarkdown(text).matchAll(/<pre data-block="(\d+)"[^>]*><code>([\s\S]*?)<\/code><\/pre>/g)].map((m, i) => (expect(Number(m[1])).toBe(i), unescape(m[2])));
    const texts = {
      "under a list's item": "How to use it:\n\n- install it:\n  ```\n  npm install something\n  ```\n- then add the script:\n\n```\n" + v1 + "\n```",
      "under an item, its code not indented": "- step:\n  ```\ncode\n  ```\n\ntext\n```\n" + v1 + "\n```\nend",
      "indented under a paragraph": "text\n  ```\n" + v1 + "\n  ```\n\n1. a\n\n   b\n\n```\nlast",
      "in a table's row": "| A | B |\n|---|---|\n``` | x |\n\n```\n" + v1 + "\n```",
    };
    for (const [where, text] of Object.entries(texts)) {
      expect(rendered(text).length, where).toBeGreaterThan(0);
      expect(codeBlocks(text), where).toEqual(rendered(text));
    }
    // The author's update goes in the script's block, not in the list's.
    const listed = texts["under a list's item"];
    expect(codeBlocks(listed)).toEqual([v1]);
    expect(replaceCodeBlock(listed, 0, v2)).toBe(listed.replace(v1, v2));
  });

  it("knows an OakScript indicator or strategy, not Pine or other code", () => {
    expect(scriptTitle(v1)).toBe("Gaps");
    expect(scriptTitle("// x\nstrategy('Cross', {})")).toBe("Cross");
    expect(scriptTitle('//@version=5\nindicator("Pine")')).toBeNull();
    expect(scriptTitle("const a = 1;")).toBeNull();
  });
});

describe("scripts tied to posts", () => {
  it("opens a block as a tied script once, then the same script", () => {
    const p = post();
    const id = openPostScript(p, 0)!;
    expect(loadScript(id)).toMatchObject({ name: "Gaps", source: v1 + "\n", post: { id: p.id, own: false, block: 0, code: v1, version: 1000 } });
    expect(openPostScript(p, 0)).toBe(id);
    expect(scriptsOfPost(p.id)).toHaveLength(1);
    expect(openPostScript(p, 5)).toBeNull();
  });

  it("offers a reader the author's new code once, until taken or skipped", () => {
    const p = post();
    const id = openPostScript(p, 0)!;
    expect(newerCode(loadScript(id)!, p)).toBeNull();
    const edited = { ...p, body: "Update:\n\n```js\n" + v2 + "\n```", edited_at: 2000 };
    // The block moved after a new one: found by the script's name.
    const moved = { ...edited, body: "```\nsetup\n```\n\n" + edited.body };
    const u = newerCode(loadScript(id)!, moved)!;
    expect(u).toEqual({ block: 1, code: v2, version: 2000, author: "vetrivel" });
    takeUpdate(id, u);
    expect(loadScript(id)).toMatchObject({ source: v2 + "\n", post: { block: 1, code: v2, version: 2000 } });
    expect(newerCode(loadScript(id)!, moved)).toBeNull();

    const v3 = { ...moved, body: moved.body.replace("plot(open)", "plot(high)"), edited_at: 3000 };
    expect(newerCode(loadScript(id)!, v3)?.version).toBe(3000);
    skipUpdate(id, 3000);
    expect(newerCode(loadScript(id)!, v3)).toBeNull();
    expect(newerCode(loadScript(id)!, { ...v3, deleted: true, edited_at: 4000 })).toBeNull();
  });

  it("finds the script of a post whose blocks were counted with a list's", () => {
    const listed = "- install it:\n  ```\n  npm install something\n  ```\n\n```\n" + v1 + "\n```";
    const p = post({ own: true, body: listed });
    const s = createScript("Shared before", v2);
    // As saved by the versions that counted the list's block too.
    setScriptPost(s.id, { id: p.id, own: true, block: 1, code: v1, version: 1000 });
    expect(bodyWithScript(p, loadScript(s.id)!)).toBe(listed.replace(v1, v2));
  });

  it("never offers the author their own post's code", () => {
    const p = post({ own: true });
    const id = openPostScript(p, 0)!;
    expect(newerCode(loadScript(id)!, { ...p, body: body(v2), edited_at: 2000 })).toBeNull();
  });

  it("puts the author's new code in the post they shared", () => {
    const s = createScript("Shared gaps", v1 + "\n");
    const p = post({ own: true });
    tieSharedPost(s.id, p);
    expect(loadScript(s.id)?.post).toMatchObject({ id: p.id, own: true, block: 0 });
    const changed = { ...loadScript(s.id)!, source: v2 + "\n" };
    expect(bodyWithScript(p, changed)).toBe(body(v2));
    // Saved: tied to the block that now holds the new code.
    tieSharedPost(s.id, { ...p, body: body(v2), edited_at: 5000 });
    expect(loadScript(s.id)?.post).toMatchObject({ block: 0, code: v2, version: 5000 });
    expect(bodyWithScript({ ...p, body: "no code left" }, changed)).toBeNull();
  });
});
