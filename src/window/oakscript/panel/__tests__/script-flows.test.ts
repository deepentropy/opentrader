import { beforeEach, describe, expect, it, vi } from "vitest";
import { createSignal } from "solid-js";

/*
 * The script menu's flows on the real script store (kept in memory) with fakes around them: the dialogs answer
 * through what they were opened with, the editor's "flush" and the file save are recorded.
 */

const store = new Map<string, string>();
vi.mock("../../../../data/kv", () => ({
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
  onExternalChange: () => () => {},
  onExternalChangePrefix: () => () => {},
}));

type Asked = { title: string; text?: string; initialValue?: string; onSave?: (name: string) => void; onConfirm?: () => void };
const fake = vi.hoisted(() => ({
  rename: null as Asked | null,
  remove: null as Asked | null,
  saved: [] as unknown[][],
  renamed: [] as string[],
  shared: [] as Record<string, unknown>[],
  postUpdates: [] as string[][],
  charts: 0,
}));
vi.mock("../../../../components/Dialogs", () => ({
  showRename: (o: Asked) => void (fake.rename = o),
  confirmDelete: (o: Asked) => void (fake.remove = o),
}));
vi.mock("../../../../data/save-file", () => ({ saveFile: async (...a: unknown[]) => void fake.saved.push(a) }));
vi.mock("../../../chart/indicators/user-scripts", () => ({ notifyScriptRenamed: (id: string) => void fake.renamed.push(id) }));
vi.mock("../../../shell/tabs", () => ({ chartsShowingScript: () => fake.charts }));
vi.mock("../../builtin-sources", () => ({ loadBuiltinSource: async (typeId: string) => (typeId === "gone" ? undefined : `// ${typeId}`) }));
vi.mock("../../../../data/community/api", () => ({ COMMUNITY_ENABLED: false, api: {} }));
vi.mock("../../../../data/community/post-scripts", () => ({ newerCode: () => null, takeUpdate: () => {}, skipUpdate: () => {} }));
vi.mock("../../../../data/community/share", () => ({
  requestShare: (seed: Record<string, unknown>) => void fake.shared.push(seed),
  requestPostUpdate: (postId: string, scriptId: string) => void fake.postUpdates.push([postId, scriptId]),
}));

import * as scripts from "../../../../data/oakscript-store";
import { createScriptFlows } from "../script-flows";

type Builtin = { typeId: string; name: string; source: string; script?: string };

/** The flows around a shown script, as the panel wires them. */
function setup(first: scripts.OakScript) {
  const [currentScript, setCurrentScript] = createSignal(first);
  const [builtin, setBuiltin] = createSignal<Builtin | null>(null);
  const [isStrategy, setIsStrategy] = createSignal(true);
  const seen = { logs: [] as string[], opened: [] as string[], compiled: [] as string[], flushed: 0, changes: [] as unknown[], minimized: [] as boolean[], builtinDialog: [] as boolean[], openDialog: [] as boolean[] };
  const openScript = (id: string) => {
    seen.opened.push(id);
    const s = scripts.loadScript(id);
    if (!s) return;
    setBuiltin(null);
    setCurrentScript(s);
  };
  const flows = createScriptFlows(
    { onScriptChange: (c) => void seen.changes.push(c) },
    {
      currentScript,
      setCurrentScript,
      builtin,
      shownName: () => builtin()?.name ?? currentScript().name,
      openScript,
      setIsStrategy,
      log: (_kind, text) => void seen.logs.push(text),
      compileScript: async (id) => void seen.compiled.push(id),
      setBuiltinDialog: (open) => void seen.builtinDialog.push(open),
      setOpenDialog: (open) => void seen.openDialog.push(open),
      setMinimized: (on) => void seen.minimized.push(on),
      editorApi: () => ({ flush: () => void seen.flushed++ }),
    },
  );
  return { flows, seen, currentScript, setBuiltin, isStrategy };
}

beforeEach(() => {
  store.clear();
  fake.rename = fake.remove = null;
  fake.saved.length = fake.renamed.length = fake.shared.length = fake.postUpdates.length = 0;
  fake.charts = 0;
});

describe("rename", () => {
  it("renames the stored script, tells the charts and the chart window, and shows the new name", () => {
    const a = scripts.createScript("Alpha", "plot(close)");
    const { flows, seen, currentScript } = setup(a);
    flows.commitRename("Alpha 2");
    expect(scripts.loadScript(a.id)?.name).toBe("Alpha 2");
    expect(currentScript().name).toBe("Alpha 2");
    expect(fake.renamed).toEqual([a.id]);
    expect(seen.changes).toEqual([{ kind: "renamed", scriptId: a.id }]);
  });
});

describe("export and import", () => {
  it("exports the latest text: the editor's pending save is written first, the file is named after the script", () => {
    const a = scripts.createScript("EMA 9/21", "plot(close)");
    const { flows, seen } = setup(a);
    flows.exportScript();
    expect(seen.flushed).toBe(1);
    expect(fake.saved).toEqual([["EMA 9_21.js", "plot(close)", "text/javascript"]]);
  });

  it("exports a read-only script from what is shown, without asking the editor", () => {
    const a = scripts.createScript("Alpha", "plot(close)");
    const { flows, seen, setBuiltin } = setup(a);
    setBuiltin({ typeId: "rsi", name: "Relative strength index", source: "// rsi" });
    flows.exportScript();
    expect(seen.flushed).toBe(0);
    expect(fake.saved).toEqual([["Relative strength index.js", "// rsi", "text/javascript"]]);
  });

  it("imports a file as a new script named after it, and opens it", async () => {
    const a = scripts.createScript("Alpha", "plot(close)");
    const { flows, seen, currentScript } = setup(a);
    flows.importScript({ name: "My idea.js", text: async () => "plot(open)" } as File);
    await vi.waitFor(() => expect(seen.opened).toHaveLength(1));
    expect(currentScript().name).toBe("My idea");
    expect(scripts.loadScript(currentScript().id)?.source).toBe("plot(open)");
  });
});

describe("copies and new scripts", () => {
  it("Make a copy asks for a name starting from \"<name> copy\" and opens the copy of the stored script", () => {
    const a = scripts.createScript("Alpha", "plot(close)");
    const { flows, currentScript } = setup(a);
    flows.copyScript();
    expect(fake.rename).toMatchObject({ title: "Make copy of script", initialValue: "Alpha copy" });
    fake.rename!.onSave!("Alpha bis");
    expect(currentScript().name).toBe("Alpha bis");
    expect(currentScript().id).not.toBe(a.id);
    expect(currentScript().source).toBe("plot(close)");
  });

  it("Make a copy of a read-only script stores its source under the name given", () => {
    const a = scripts.createScript("Alpha", "plot(close)");
    const { flows, currentScript, setBuiltin } = setup(a);
    setBuiltin({ typeId: "rsi", name: "Relative strength index", source: "// rsi" });
    flows.copyScript();
    expect(fake.rename!.initialValue).toBe("Relative strength index copy");
    fake.rename!.onSave!("My RSI");
    expect(currentScript()).toMatchObject({ name: "My RSI", source: "// rsi" });
  });

  it("the read-only notice's copy is a new script with the source, named as a new script", () => {
    const a = scripts.createScript("Alpha", "plot(close)");
    const { flows, currentScript, setBuiltin } = setup(a);
    flows.copyBuiltinQuick();
    expect(currentScript().id).toBe(a.id);
    setBuiltin({ typeId: "rsi", name: "Relative strength index", source: "// rsi" });
    flows.copyBuiltinQuick();
    expect(currentScript()).toMatchObject({ name: scripts.DEFAULT_SCRIPT_NAME, source: "// rsi" });
  });

  it("a built-in picked in the dialog closes it and opens a new script with its source; one without source opens nothing", async () => {
    const a = scripts.createScript("Alpha", "plot(close)");
    const { flows, seen, currentScript } = setup(a);
    await flows.newFromBuiltin("macd");
    expect(seen.builtinDialog).toEqual([false]);
    expect(currentScript().source).toBe("// macd");
    const shown = currentScript().id;
    await flows.newFromBuiltin("gone");
    expect(currentScript().id).toBe(shown);
  });

  it("a script picked in the list closes it, opens the script and shows the panel", () => {
    const a = scripts.createScript("Alpha", "plot(close)");
    const b = scripts.createScript("Beta", "plot(open)");
    const { flows, seen, currentScript } = setup(a);
    flows.openFromList(b.id);
    expect(seen.openDialog).toEqual([false]);
    expect(currentScript().id).toBe(b.id);
    expect(seen.minimized).toEqual([false]);
  });
});

describe("delete", () => {
  it("asks first, saying how many charts lose the script, and deletes on the answer only", () => {
    const a = scripts.createScript("Alpha", "plot(close)");
    scripts.createScript("Beta", "plot(open)");
    const { flows } = setup(a);
    fake.charts = 2;
    flows.deleteScript();
    expect(fake.remove).toMatchObject({ title: "Delete script?", text: "\"Alpha\" will be deleted with its source code, and removed from 2 charts. This cannot be undone." });
    expect(scripts.loadScript(a.id)).not.toBeNull();
    fake.remove!.onConfirm!();
    expect(scripts.loadScript(a.id)).toBeNull();
  });

  it("the shown script deleted: logged, and the next stored one is opened", () => {
    const a = scripts.createScript("Alpha", "plot(close)");
    const b = scripts.createScript("Beta", "plot(open)");
    const { flows, seen, currentScript } = setup(a);
    flows.deleteScript();
    fake.remove!.onConfirm!();
    expect(seen.logs).toEqual(["\"Alpha\" deleted."]);
    expect(currentScript().id).toBe(b.id);
  });

  it("the last script deleted: a fresh one takes its place", () => {
    const a = scripts.createScript("Alpha", "plot(close)");
    const { flows, currentScript, isStrategy } = setup(a);
    flows.askDeleteScript(a.id, a.name);
    fake.remove!.onConfirm!();
    expect(currentScript().id).not.toBe(a.id);
    expect(scripts.listScripts()).toHaveLength(1);
    expect(isStrategy()).toBe(false);
  });

  it("another script deleted from the list leaves the shown one alone", () => {
    const a = scripts.createScript("Alpha", "plot(close)");
    const b = scripts.createScript("Beta", "plot(open)");
    const { flows, seen, currentScript } = setup(a);
    flows.askDeleteScript(b.id, b.name);
    fake.remove!.onConfirm!();
    expect(currentScript().id).toBe(a.id);
    expect(seen.logs).toEqual([]);
  });

  it("a read-only script cannot be deleted", () => {
    const a = scripts.createScript("Alpha", "plot(close)");
    const { flows, setBuiltin } = setup(a);
    setBuiltin({ typeId: "rsi", name: "Relative strength index", source: "// rsi" });
    flows.deleteScript();
    expect(fake.remove).toBeNull();
  });
});

describe("Community", () => {
  it("shares the latest text as a post in General with the chart, tied to the stored script", () => {
    const a = scripts.createScript("Alpha", "\nplot(close)\n");
    const { flows, seen } = setup(a);
    flows.shareScript();
    expect(seen.flushed).toBe(1);
    expect(fake.shared).toEqual([{ to: "c:general", attach: true, title: "Alpha", body: "```js\nplot(close)\n```\n", script: a.id }]);
  });

  it("a read-only script is shared without a script to tie the post to", () => {
    const a = scripts.createScript("Alpha", "plot(close)");
    const { flows, setBuiltin } = setup(a);
    setBuiltin({ typeId: "rsi", name: "Relative strength index", source: "// rsi" });
    flows.shareScript();
    expect(fake.shared[0]).toMatchObject({ title: "Relative strength index", script: undefined });
  });

  it("only the author's own post can be updated from the script", () => {
    const a = scripts.createScript("Alpha", "plot(close)");
    const { flows } = setup(a);
    expect(flows.ownPost()).toBe(false);
    flows.updatePost();
    expect(fake.postUpdates).toEqual([]);
    scripts.setScriptPost(a.id, { id: "p1", own: false, block: 0, code: "plot(close)", version: 1 });
    expect(flows.ownPost()).toBe(false);
    flows.updatePost();
    expect(fake.postUpdates).toEqual([]);
    scripts.setScriptPost(a.id, { id: "p1", own: true, block: 0, code: "plot(close)", version: 1 });
    expect(flows.ownPost()).toBe(true);
    flows.updatePost();
    expect(fake.postUpdates).toEqual([["p1", a.id]]);
  });
});
