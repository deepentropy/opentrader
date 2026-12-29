/*
 * The system clipboard: written through a "copy" event (works in every webview without asking), read through the
 * desktop app's command (the webview's clipboard API wants focus and may ask permission) or the browser's API.
 */
import { commands } from "../bindings";
import { isTauri } from "./runtime";

/** Fill the system clipboard (`html`: data the app reads back, a marker of what was copied) through a capturing
 *  "copy" listener during document.execCommand("copy"). */
export function writeSystemClipboard(text: string, html?: string): void {
  const onCopy = (e: ClipboardEvent) => {
    e.stopImmediatePropagation();
    e.preventDefault();
    e.clipboardData?.setData("text/plain", text);
    if (html != null) e.clipboardData?.setData("text/html", html);
  };
  document.addEventListener("copy", onCopy, true);
  try {
    document.execCommand("copy");
  } finally {
    document.removeEventListener("copy", onCopy, true);
  }
}

/** The clipboard's text; null when it holds none or cannot be read. */
export async function readClipboardText(): Promise<string | null> {
  try {
    if (isTauri()) return await commands.appClipboardText();
    return (await navigator.clipboard?.readText()) ?? null;
  } catch {
    return null;
  }
}
