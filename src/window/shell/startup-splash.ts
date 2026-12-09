/*
 * The startup splash (index.html) stays up, its wheel turning, until the charts
 * the app opens on have their first bars: an app that starts on empty charts
 * reads as one that does not work.
 */

/** Minimum time the splash stays up, from page start, so it does not flash.
 *  Charts that mount in that time are waited for. */
const SPLASH_MIN_MS = 1500;
/** Longest wait for the charts, from page start: a server that cannot be
 *  reached keeps a chart loading (it fills in by itself once connected). */
const SPLASH_MAX_MS = 12_000;

let loading = 0;
let minPassed = false;
let gone = false;

/** A chart starts its first load; the returned function marks it landed (or
 *  the chart gone). Calls after the first do nothing. */
export function chartLoadStarted(): () => void {
  if (gone) return () => {};
  loading++;
  let open = true;
  return () => {
    if (!open) return;
    open = false;
    loading--;
    maybeHide();
  };
}

/** The window has rendered: the splash fades out once its charts have
 *  loaded and the minimum time has passed, or at the latest after SPLASH_MAX_MS. */
export function hideSplashWhenReady(): void {
  if (!document.getElementById("splash")) {
    gone = true;
    return;
  }
  window.setTimeout(() => {
    minPassed = true;
    maybeHide();
  }, Math.max(0, SPLASH_MIN_MS - performance.now()));
  window.setTimeout(hide, Math.max(0, SPLASH_MAX_MS - performance.now()));
}

function maybeHide(): void {
  if (minPassed && loading === 0) hide();
}

function hide(): void {
  if (gone) return;
  gone = true;
  const splash = document.getElementById("splash");
  if (!splash) return;
  // After the landed bars are painted.
  requestAnimationFrame(() => {
    splash.classList.add("is-hidden");
    splash.addEventListener("transitionend", () => splash.remove(), { once: true });
  });
}
