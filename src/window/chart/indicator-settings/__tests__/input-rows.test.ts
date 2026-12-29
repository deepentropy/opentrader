/*
 * The rows the Inputs tab makes of a script's inputs (groups, inline rows) and the parts of a session value.
 */
import { describe, expect, it } from "vitest";
import type { DialogInput } from "../context";
import { inputRows, sessionParts } from "../input-rows";

const input = (id: string, over: Partial<DialogInput> = {}) => ({ id, type: "int", title: id, defval: 0, ...over }) as DialogInput;
/** The rows as text: "G:<title>" (with "*" for the first row of the tab), "gap", or the ids of a row's inputs. */
const shape = (config: DialogInput[]) =>
  inputRows(config).map((r) => (r.kind === "group" ? `G:${r.title}${r.first ? "*" : ""}` : r.kind === "gap" ? "gap" : r.items.map((c) => c.id).join("+")));

describe("Inputs tab rows", () => {
  it("one row per input, in the script's order; hidden inputs have none", () => {
    expect(shape([input("a"), input("b", { hidden: true }), input("c")])).toEqual(["a", "c"]);
    expect(shape([])).toEqual([]);
  });

  it("inputs sharing an inline id share a row, at the place of the first, adjacent or not", () => {
    expect(shape([input("a", { inline: "x" }), input("b", { inline: "x" }), input("c")])).toEqual(["a+b", "c"]);
    expect(shape([input("a", { inline: "x" }), input("b"), input("c", { inline: "x" }), input("d", { inline: "y" })])).toEqual(["a+c", "b", "d"]);
  });

  it("a group has a title row, collects its inputs where its first one is, and is followed by a gap", () => {
    expect(shape([input("a", { group: "Bands" }), input("b"), input("c", { group: "Bands" })])).toEqual(["G:Bands*", "a", "c", "gap", "b"]);
    expect(shape([input("a"), input("b", { group: "Bands" }), input("c", { group: "Lines" })])).toEqual(["a", "G:Bands", "b", "gap", "G:Lines", "c"]);
    // The last group has no gap after it.
    expect(shape([input("a", { group: "Bands" })])).toEqual(["G:Bands*", "a"]);
    // An empty group name is still a group.
    expect(shape([input("a", { group: "" }), input("b")])).toEqual(["G:*", "a", "gap", "b"]);
  });

  it("an inline row stays inside its group: the same id elsewhere is another row", () => {
    const config = [
      input("a", { group: "Bands", inline: "x" }),
      input("b", { inline: "x" }),
      input("c", { group: "Bands", inline: "x" }),
      input("d", { group: "Lines", inline: "x" }),
      input("e", { inline: "x" }),
    ];
    expect(shape(config)).toEqual(["G:Bands*", "a+c", "gap", "b+e", "G:Lines", "d"]);
  });
});

describe("session input value", () => {
  it("its two times, and what follows them kept as it is", () => {
    expect(sessionParts("0930-1600")).toEqual({ from: "09:30", to: "16:00", rest: "" });
    expect(sessionParts("1800-0500:23456")).toEqual({ from: "18:00", to: "05:00", rest: ":23456" });
  });

  it("no time range: nothing", () => {
    expect(sessionParts("")).toBeNull();
    expect(sessionParts("930-1600")).toBeNull();
    expect(sessionParts("Regular")).toBeNull();
  });
});
