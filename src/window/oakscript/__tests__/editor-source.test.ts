import { beforeEach, describe, expect, it, vi } from "vitest";

// The script editor keeps one model per script for the life of the window. The same script saved in the editor's own
// window, another chart window or on another computer reaches this window as an outside change of its key.
const stored = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (k: string) => stored.get(k) ?? null,
  setItem: (k: string, v: string) => void stored.set(k, v),
  removeItem: (k: string) => void stored.delete(k),
  key: (i: number) => [...stored.keys()][i] ?? null,
  get length() { return stored.size; },
});
const kv = await import("../../../data/kv");
const scripts = await import("../../../data/oakscript-store");
const { noteSource, takeStoredSource } = await import("../editor-source");

/** A monaco model: its line ends are all made alike, and an edit can be undone. */
function model(source: string) {
  const text = (s: string) => s.replace(/\r\n/g, "\n");
  let value = text(source);
  const undo: string[] = [];
  const m = {
    getValue: () => value,
    getFullModelRange: () => ({}) as never,
    pushEditOperations: (_: unknown, edits: { text: string | null }[]) => {
      undo.push(value);
      value = text(edits[0].text ?? "");
      return null;
    },
    type: (more: string) => void (value += more),
    undo: () => void (value = undo.pop() ?? value),
    edits: () => undo.length,
  };
  noteSource(m, source);
  return m;
}

describe("a script saved elsewhere", () => {
  let id = "";
  const savedElsewhere = (source: string) => {
    const s = scripts.loadScript(id)!;
    kv.applyFromSync(`ot:oakscript:script:${id}`, JSON.stringify({ ...s, source, updatedAt: s.updatedAt + 1000 }));
  };
  beforeEach(() => {
    stored.clear();
    id = scripts.createScript("Mine", "v1").id;
  });

  it("is the text of a kept model shown again, as one edit to undo", () => {
    const m = model("v1");
    savedElsewhere("v2");
    expect(takeStoredSource(m, id)).toBe(true);
    expect(m.getValue()).toBe("v2");
    // Nothing more to take.
    expect(takeStoredSource(m, id)).toBe(false);
    m.undo();
    expect(m.getValue()).toBe("v1");
  });

  it("does not replace unsaved text; once that is saved or taken back, the model follows again", () => {
    const m = model("v1");
    m.type(" typed");
    savedElsewhere("v2");
    expect(takeStoredSource(m, id)).toBe(false);
    expect(m.getValue()).toBe("v1 typed");
    // The autosave writes it.
    scripts.saveSource(id, m.getValue());
    noteSource(m, m.getValue());
    expect(takeStoredSource(m, id)).toBe(false);
    savedElsewhere("v3");
    expect(takeStoredSource(m, id)).toBe(true);
    expect(m.getValue()).toBe("v3");
  });

  it("a save that did not reach the store counts as unsaved text", () => {
    const m = model("v1");
    m.type(" typed");
    // Not noted: the store still holds "v1".
    expect(takeStoredSource(m, id)).toBe(false);
    expect(m.getValue()).toBe("v1 typed");
  });

  it("other line ends are not a change, nor is a save of the same source or of a deleted script", () => {
    scripts.saveSource(id, "a\r\nb");
    const m = model("a\r\nb");
    savedElsewhere("a\r\nb");
    expect(takeStoredSource(m, id)).toBe(false);
    scripts.deleteScript(id);
    expect(takeStoredSource(m, id)).toBe(false);
    expect(m.edits()).toBe(0);
  });

  it("is told to the open editor, a deletion and this window's own saves are not", () => {
    const told: string[] = [];
    const off = scripts.onScriptSavedElsewhere((x) => told.push(x));
    scripts.saveSource(id, "here");
    expect(told).toEqual([]);
    savedElsewhere("v2");
    expect(told).toEqual([id]);
    kv.applyFromSync(`ot:oakscript:script:${id}`, null);
    off();
    expect(told).toEqual([id]);
  });
});
