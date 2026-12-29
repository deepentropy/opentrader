import { describe, expect, it, vi } from "vitest";

// kv falls back to localStorage outside the desktop app.
const storage = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (k: string) => storage.get(k) ?? null,
  setItem: (k: string, v: string) => void storage.set(k, v),
  removeItem: (k: string) => void storage.delete(k),
});

/** The store reads its kv blob when first imported: a fresh module per case. */
async function load(blob: object | null) {
  vi.resetModules();
  storage.clear();
  if (blob) storage.set("ot:app-settings", JSON.stringify(blob));
  return import("../app-settings");
}

describe("app settings: mouse wheel speeds", () => {
  it("default to the chart's own speed", async () => {
    const { settings } = await load(null);
    expect(settings.wheelScrollSpeed).toBe(1);
    expect(settings.wheelZoomSpeed).toBe(1);
  });

  it("keep a saved speed of the list", async () => {
    const { settings } = await load({ wheelScrollSpeed: 4, wheelZoomSpeed: 0.25, _v: 2 });
    expect(settings.wheelScrollSpeed).toBe(4);
    expect(settings.wheelZoomSpeed).toBe(0.25);
  });

  it("drop a saved value that is not one of the speeds", async () => {
    const { settings } = await load({ wheelScrollSpeed: 1000, wheelZoomSpeed: "2", _v: 2 });
    expect(settings.wheelScrollSpeed).toBe(1);
    expect(settings.wheelZoomSpeed).toBe(1);
  });
});
