import { describe, expect, it } from "vitest";
import { deleteScriptText, exportFileName, importedScriptName, sharePostBody } from "../script-files";

describe("exportFileName", () => {
  it("is the script's name with .js", () => {
    expect(exportFileName("My RSI")).toBe("My RSI.js");
  });

  it("replaces each character a file name cannot have", () => {
    expect(exportFileName('a\\b/c:d*e?f"g<h>i|j')).toBe("a_b_c_d_e_f_g_h_i_j.js");
    expect(exportFileName("EMA 9/21 cross")).toBe("EMA 9_21 cross.js");
  });

  it("keeps dots, spaces and other letters", () => {
    expect(exportFileName("v1.2 – Écart type")).toBe("v1.2 – Écart type.js");
  });
});

describe("importedScriptName", () => {
  it("is the file's name without its extension", () => {
    expect(importedScriptName("My RSI.js")).toBe("My RSI");
    expect(importedScriptName("strategy.ts")).toBe("strategy");
  });

  it("drops the last extension only", () => {
    expect(importedScriptName("v1.2.mjs")).toBe("v1.2");
  });

  it("keeps a name without extension", () => {
    expect(importedScriptName("notes")).toBe("notes");
  });

  it("names a file that is only an extension", () => {
    expect(importedScriptName(".js")).toBe("Imported script");
  });
});

describe("sharePostBody", () => {
  it("puts the code in a js block, trimmed, ending with a line break", () => {
    expect(sharePostBody("\n\nindicator('x');\nplot(close);\n\n")).toBe("```js\nindicator('x');\nplot(close);\n```\n");
  });
});

describe("deleteScriptText", () => {
  it("says the source goes with it, for a script on no chart", () => {
    expect(deleteScriptText("My RSI", 0)).toBe("\"My RSI\" will be deleted with its source code. This cannot be undone.");
  });

  it("says how many charts lose it", () => {
    expect(deleteScriptText("My RSI", 1)).toBe("\"My RSI\" will be deleted with its source code, and removed from 1 chart. This cannot be undone.");
    expect(deleteScriptText("My RSI", 3)).toBe("\"My RSI\" will be deleted with its source code, and removed from 3 charts. This cannot be undone.");
  });
});
