/*
 * window-events — what the windows of the desktop app tell each other, and
 * what they read again when the backend says it changed.
 *
 * Why: an app-wide event also comes back to the window that sent it, and each
 * store skipped its own with an id of its own; each plugin store wrote the
 * same "read now, again on the event" start. Outside the desktop app there is
 * one window and no backend event: nothing is sent or followed.
 */
import { emit, listen } from "@tauri-apps/api/event";
import { isTauri, WINDOW_ID } from "./runtime";

type Told<T> = { from: string; payload: T };

/** The app-wide event `name` between this window and the others. */
export function otherWindows<T>(name: string): { tell: (payload: T) => void; follow: (cb: (payload: T) => void) => void } {
  return {
    /** Send `payload` to the other windows. */
    tell(payload) {
      if (isTauri()) void emit(name, { from: WINDOW_ID, payload } satisfies Told<T>).catch(() => {});
    },
    /** Call `cb` with what another window tells (never with this window's own). */
    follow(cb) {
      if (!isTauri()) return;
      void listen<Told<T>>(name, (e) => {
        if (e.payload.from !== WINDOW_ID) cb(e.payload.payload);
      }).catch(() => {});
    },
  };
}

/** Run `read` now and again each time the backend sends the event `event`
 *  gives (a list the plugins change). False outside the desktop app, where
 *  nothing is read and the backend's events are not asked for. */
export function followCommand(read: () => void, event: () => { listen: (cb: () => void) => Promise<unknown> }): boolean {
  if (!isTauri()) return false;
  void event().listen(read);
  read();
  return true;
}
