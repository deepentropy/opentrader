import { afterEach, describe, expect, it, vi } from "vitest";
import { readAccountBeforeFire, setAccountReader } from "../device";

afterEach(() => {
  setAccountReader(null);
  vi.useRealTimers();
});

describe("reading the account before an alert fires", () => {
  it("reads once for fires that come together, and not at all without sync", async () => {
    await expect(readAccountBeforeFire()).resolves.toBeUndefined();
    const read = vi.fn(async () => {});
    setAccountReader(read);
    await Promise.all([readAccountBeforeFire(), readAccountBeforeFire()]);
    expect(read).toHaveBeenCalledTimes(1);
    await readAccountBeforeFire();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("waits 2 seconds at most, and fires when the account cannot be read", async () => {
    vi.useFakeTimers();
    setAccountReader(() => new Promise(() => {}));
    let done = false;
    void readAccountBeforeFire().then(() => (done = true));
    await vi.advanceTimersByTimeAsync(1900);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    expect(done).toBe(true);
    setAccountReader(() => Promise.reject(new Error("offline")));
    await expect(readAccountBeforeFire()).resolves.toBeUndefined();
  });
});
