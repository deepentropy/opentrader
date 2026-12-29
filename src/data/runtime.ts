/*
 * runtime — where the page runs: inside the desktop app's shell or in a
 * browser (the web build, vite alone, the tests).
 *
 * No import: kv.ts, which loads before anything else, reads it.
 */

/** Inside the desktop app, where its commands and events exist. A function,
 *  read when asked: a test puts the shell in place after the modules load. */
export function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

/** This window, for as long as its page lives: what it sends to the other
 *  windows carries it, so that it can tell its own messages coming back. */
export const WINDOW_ID = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
