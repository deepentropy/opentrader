import { describe, expect, it, vi } from "vitest";
import * as kv from "../kv";

const saved = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (k: string) => saved.get(k) ?? null,
  setItem: (k: string, v: string) => void saved.set(k, v),
  removeItem: (k: string) => void saved.delete(k),
});

describe("an account value put in place for the next start", () => {
  it("is saved without its owner re-reading it; a setting is re-read at once", () => {
    const heard: string[] = [];
    const stopA = kv.onExternalChange("ot:test:panel", (v) => heard.push(`panel=${v}`));
    const stopB = kv.onExternalChange("ot:test:setting", (v) => heard.push(`setting=${v}`));
    kv.applyFromSync("ot:test:panel", "300", true);
    kv.applyFromSync("ot:test:setting", '"dark"');
    expect(kv.getItem("ot:test:panel")).toBe("300");
    expect(heard).toEqual(['setting="dark"']);
    stopA();
    stopB();
  });
});
