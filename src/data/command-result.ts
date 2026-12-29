/*
 * command-result — the value of a backend command's answer.
 *
 * Why: a command answers `{ status: "ok", data }` or `{ status: "error",
 * error }` (src/bindings.ts) and each file unwrapped it its own way. Two ways
 * are kept, because callers tell them apart: most throw an Error; the market
 * data requests throw the backend's text as it came. `isTransientError` and
 * `isNotFoundError` (./connection, ./unknown-symbols) read both.
 */

export type CommandResult<T> = { status: "ok"; data: T } | { status: "error"; error: string };

/** The value of an answer already received; its error thrown as an Error. */
export function dataOf<T>(result: CommandResult<T>): T {
  if (result.status === "error") throw new Error(result.error);
  return result.data;
}

/** A command's value; its error thrown as an Error. */
export async function unwrap<T>(result: Promise<CommandResult<T>>): Promise<T> {
  return dataOf(await result);
}

/** A command's value, or its error thrown as the backend sent it (a string):
 *  what the market data requests have always thrown. */
export async function unwrapText<T>(result: Promise<CommandResult<T>>): Promise<T> {
  const r = await result;
  if (r.status === "error") throw r.error;
  return r.data;
}
