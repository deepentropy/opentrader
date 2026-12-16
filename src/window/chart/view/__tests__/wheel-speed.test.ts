import { describe, expect, it, vi } from "vitest";

// Settings > General > Mouse wheel: the chart's wheel scroll and zoom take the speeds of the app settings.
const speeds = vi.hoisted(() => ({ wheelScrollSpeed: 1, wheelZoomSpeed: 1 }));
vi.mock("../../../header/app-settings/store", () => ({ settings: speeds }));
vi.mock("../../axis-width", () => ({ priceAxisWidth: () => 0 }));
import { createPointer } from "../pointer";
import type { ChartCx } from "../context";

/** Anything the pointer setup reads besides the wheel: a callable that returns itself. */
const anything: unknown = new Proxy(function () {}, { get: (_t, k) => (k === Symbol.toPrimitive ? () => 0 : anything), apply: () => anything });
const withAnything = <T extends object>(o: T): T => new Proxy(o, { get: (t, k) => (k in t ? t[k as keyof T] : anything) });

vi.stubGlobal("window", { addEventListener: () => {}, removeEventListener: () => {} });
vi.stubGlobal("WheelEvent", { DOM_DELTA_PIXEL: 0, DOM_DELTA_LINE: 1, DOM_DELTA_PAGE: 2 });

/** A chart showing bars 100..200 over 1000 px; the wheel listener of its host. */
function chartUnderWheel() {
  let range = { from: 100, to: 200 };
  const listeners: ((e: WheelEvent) => void)[] = [];
  const timeScale = {
    getVisibleLogicalRange: () => range,
    setVisibleLogicalRange: (r: typeof range) => { range = r; },
    width: () => 1000,
    coordinateToLogical: () => null,
  };
  const host = withAnything({
    addEventListener: (type: string, fn: (e: WheelEvent) => void) => { if (type === "wheel") listeners.push(fn); },
    removeEventListener: () => {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 500, right: 1000, bottom: 500 }),
  });
  const cx = withAnything({
    chart: withAnything({ timeScale: () => timeScale }),
    host,
    props: {},
    paneBoxes: () => [],
    leftAxisWidth: () => 0,
    mainLastIndex: () => 200,
  }) as unknown as ChartCx;
  createPointer(cx).installPointer();
  const wheel = (over: Partial<WheelEvent>) => {
    const e = { deltaX: 0, deltaY: 0, deltaMode: 0, shiftKey: false, ctrlKey: false, metaKey: false, clientX: 500, clientY: 200, timeStamp: 1000, preventDefault() {}, stopPropagation() {}, ...over } as WheelEvent;
    for (const fn of listeners) fn(e);
  };
  return { wheel, range: () => range };
}

describe("chart wheel speeds", () => {
  it("scrolls 80 px per wheel step at 1×, 4 times as far at 4×", () => {
    speeds.wheelScrollSpeed = 1;
    let c = chartUnderWheel();
    c.wheel({ deltaX: 100 });
    // 80 px of 10 px bars: 8 bars toward the newest.
    expect(c.range().from).toBeCloseTo(108);
    speeds.wheelScrollSpeed = 4;
    c = chartUnderWheel();
    c.wheel({ deltaX: 100 });
    expect(c.range().from).toBeCloseTo(132);
    expect(c.range().to).toBeCloseTo(232);
  });

  it("zooms by 1.1 per wheel step at 1×, 1.1² at 2×", () => {
    speeds.wheelZoomSpeed = 1;
    let c = chartUnderWheel();
    c.wheel({ deltaY: -100 });
    expect(c.range().to - c.range().from).toBeCloseTo(100 / 1.1);
    speeds.wheelZoomSpeed = 2;
    c = chartUnderWheel();
    c.wheel({ deltaY: -100 });
    expect(c.range().to - c.range().from).toBeCloseTo(100 / 1.21);
    c = chartUnderWheel();
    c.wheel({ deltaY: 100 });
    expect(c.range().to - c.range().from).toBeCloseTo(100 * 0.9 ** -2);
  });
});
