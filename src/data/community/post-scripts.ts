/*
 * Scripts in Community posts. A post's code block that declares an indicator or a strategy opens in the script
 * editor as a script tied to the post: the reader's copy is told when the author changes the code in the post, and
 * the author's script (shared from the editor, or opened from their own post) puts its new code in the post.
 */
import * as scripts from "../oakscript-store";
import { emitAppEvent } from "../app-events";
import { codeBlocks, replaceCodeBlock } from "./markdown";
import type { Post } from "./api";

/** The name a code block declares (`indicator("Name"`, `strategy("Name"`); null for other code, and for Pine
 *  source (`//@version=`), which the editor does not run. */
export function scriptTitle(code: string): string | null {
  if (/^\s*\/\/\s*@version\s*=/m.test(code)) return null;
  const m = /^\s*(?:indicator|strategy)\s*\(\s*(["'`])([^"'`\n]+)\1/m.exec(code);
  return m ? m[2].trim() : null;
}

/** The post's version: when it was last edited, else posted (epoch seconds). */
export const postVersion = (p: Pick<Post, "created_at" | "edited_at">): number => p.edited_at ?? p.created_at;

const same = (a: string, b: string) => a.replace(/\s+$/, "") === b.replace(/\s+$/, "");

/** The block of `body` a tied script is: its own place while it declares the same script, else the block that
 *  does (the author added or moved blocks), else none. */
function blockOf(body: string, link: scripts.ScriptPost): { block: number; code: string } | null {
  const blocks = codeBlocks(body);
  const title = scriptTitle(link.code);
  const at = blocks[link.block];
  if (at !== undefined && (title === null || scriptTitle(at) === title)) return { block: link.block, code: at };
  const moved = title === null ? -1 : blocks.findIndex((c) => scriptTitle(c) === title);
  return moved >= 0 ? { block: moved, code: blocks[moved] } : null;
}

/** `name`, or `name 2`, `name 3`… when a stored script already has it. */
function freeName(name: string): string {
  const taken = new Set(scripts.listScripts().map((m) => m.name));
  let free = name;
  for (let n = 2; taken.has(free); n++) free = `${name} ${n}`;
  return free;
}

/** Code block `block` of post `p` in the script editor: the script already tied to it, else a new one (named as
 *  the code declares). Returns the script's id. */
export function openPostScript(p: Post, block: number): string | null {
  const code = codeBlocks(p.body)[block];
  if (code === undefined) return null;
  const tied = scripts.scriptsOfPost(p.id).find((s) => s.post!.block === block);
  // Opened by the post's author (signed in since as them): their script, which updates the post.
  if (tied && p.own && !tied.post!.own) scripts.setScriptPost(tied.id, { ...tied.post!, own: true, skipped: undefined });
  const id =
    tied?.id ??
    (() => {
      const s = scripts.createScript(freeName(scriptTitle(code) ?? p.title), code.replace(/\s+$/, "") + "\n");
      scripts.setScriptPost(s.id, { id: p.id, own: p.own, block, code, version: postVersion(p) });
      return s.id;
    })();
  // The editor opens on it (App), as from a legend's "Source code".
  emitAppEvent("oakscript-open-script", { scriptId: id });
  return id;
}

/** A newer code for a reader's script, from its post. */
export type PostScriptUpdate = { block: number; code: string; version: number; author: string | null };

/** The code the post holds now for script `s`, when it changed since the reader took it and was not skipped; null
 *  otherwise (the author's own script, a block gone from the post). */
export function newerCode(s: scripts.OakScript, p: Post): PostScriptUpdate | null {
  const link = s.post;
  if (!link || link.own || p.id !== link.id || p.deleted || p.removed) return null;
  const now = blockOf(p.body, link);
  // Unchanged in the post, or the reader already has that code.
  if (!now || same(now.code, link.code) || same(now.code, s.source)) return null;
  const version = postVersion(p);
  if ((link.skipped ?? 0) >= version) return null;
  return { block: now.block, code: now.code, version, author: p.author };
}

/** The reader takes the post's code: the script's text becomes it (one edit the editor can undo). */
export function takeUpdate(scriptId: string, u: PostScriptUpdate): void {
  const s = scripts.loadScript(scriptId);
  if (!s?.post) return;
  const source = u.code.replace(/\s+$/, "") + "\n";
  scripts.saveSource(scriptId, source);
  scripts.setScriptPost(scriptId, { ...s.post, block: u.block, code: u.code, version: u.version, skipped: undefined });
  emitAppEvent("oakscript-source-changed", { scriptId, source });
}

/** The reader keeps their copy: this version is not offered again. */
export function skipUpdate(scriptId: string, version: number): void {
  const s = scripts.loadScript(scriptId);
  if (s?.post) scripts.setScriptPost(scriptId, { ...s.post, skipped: version });
}

/** The author's post with the script's code in its block; null when the post holds that script no more. */
export function bodyWithScript(p: Post, s: scripts.OakScript): string | null {
  const link = s.post;
  if (!link) return null;
  const now = blockOf(p.body, link);
  return now ? replaceCodeBlock(p.body, now.block, s.source) : null;
}

/** The post the author shared script `scriptId` in, or saved with its code: tied to the block holding its code. */
export function tieSharedPost(scriptId: string, p: Post): void {
  const s = scripts.loadScript(scriptId);
  if (!s) return;
  const blocks = codeBlocks(p.body);
  let block = blocks.findIndex((c) => same(c, s.source));
  if (block < 0 && s.post?.id === p.id) block = blockOf(p.body, s.post)?.block ?? -1;
  if (block < 0) return;
  scripts.setScriptPost(scriptId, { id: p.id, own: true, block, code: blocks[block], version: postVersion(p) });
}
