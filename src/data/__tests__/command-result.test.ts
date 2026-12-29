import { describe, expect, it } from "vitest";
import { dataOf, unwrap, unwrapText, type CommandResult } from "../command-result";
import { isTransientError } from "../connection";
import { isNotFoundError } from "../unknown-symbols";

const ok = <T>(data: T): CommandResult<T> => ({ status: "ok", data });
const failed = (error: string): CommandResult<never> => ({ status: "error", error });
const thrownBy = async (p: Promise<unknown>): Promise<unknown> => p.then(() => "nothing thrown", (e) => e);

describe("a command's answer", () => {
  it("gives its value", async () => {
    expect(dataOf(ok({ bars: [1] }))).toEqual({ bars: [1] });
    expect(await unwrap(Promise.resolve(ok(3)))).toBe(3);
    expect(await unwrapText(Promise.resolve(ok(null)))).toBeNull();
  });

  it("throws its error as an Error", async () => {
    expect(() => dataOf(failed("No data (NOT_FOUND)"))).toThrowError(new Error("No data (NOT_FOUND)"));
    const e = await thrownBy(unwrap(Promise.resolve(failed("No data (NOT_FOUND)"))));
    expect(e).toBeInstanceOf(Error);
    expect((e as Error).message).toBe("No data (NOT_FOUND)");
  });

  it("the market data requests throw the backend's text as it came", async () => {
    expect(await thrownBy(unwrapText(Promise.resolve(failed("Server busy (RATE_LIMITED, ref 12)"))))).toBe("Server busy (RATE_LIMITED, ref 12)");
  });

  it("a failure a later try can get past is told whichever way it was thrown", async () => {
    const busy = Promise.resolve(failed("Server busy (RATE_LIMITED, ref 12)"));
    expect(isTransientError(await thrownBy(unwrap(busy)))).toBe(true);
    expect(isTransientError(await thrownBy(unwrapText(busy)))).toBe(true);
    const unknown = Promise.resolve(failed("Unknown symbol (NOT_FOUND)"));
    for (const e of [await thrownBy(unwrap(unknown)), await thrownBy(unwrapText(unknown))]) {
      expect(isTransientError(e)).toBe(false);
      expect(isNotFoundError(e)).toBe(true);
    }
  });

  it("a command that could not be called rejects as it did", async () => {
    const down = new Error("no backend");
    expect(await thrownBy(unwrap(Promise.reject(down)))).toBe(down);
    expect(await thrownBy(unwrapText(Promise.reject(down)))).toBe(down);
  });
});
