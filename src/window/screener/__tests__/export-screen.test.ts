import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ scan: vi.fn(), save: vi.fn(), confirm: vi.fn() }));
vi.mock("../../../components/Dialogs", () => ({ showConfirm: mocks.confirm }));
vi.mock("../../../data/save-file", () => ({ saveFile: mocks.save }));
vi.mock("../../../data/screener-api", () => ({ screenerFields: async () => [{ id: "close", available: true }], screenerScan: mocks.scan }));
vi.mock("../../../data/screener-query", () => ({ planScreen: () => ({ fields: ["close"], filter: [], sort: null, tickers: null, columns: [] }) }));
vi.mock("../../../data/screener-store", () => ({ screenerStore: { screen: () => ({ title: "All stocks" }) } }));
vi.mock("../../../data/screener-telemetry", () => ({ trackScreener: vi.fn() }));
vi.mock("../FilterPills", () => ({ watchlistTickers: () => null }));

import { downloadScreenCsv } from "../export-screen";

describe("a screen downloaded as CSV", () => {
  beforeEach(() => vi.clearAllMocks());

  it("saves the rows", async () => {
    mocks.scan.mockResolvedValue({ rows: [] });
    await downloadScreenCsv();
    expect(mocks.save).toHaveBeenCalledTimes(1);
    expect(mocks.confirm).not.toHaveBeenCalled();
  });

  it("tells the refusal of the web version's server, and what to do about it", async () => {
    // crates/server/src/invoke.rs, scan_size.
    mocks.scan.mockRejectedValue(new Error("too many columns for so many rows in one scan"));
    await downloadScreenCsv();
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: "Export failed", text: expect.stringContaining("too many columns for so many rows. Remove") }));
  });

  it("tells any other error as it is", async () => {
    mocks.scan.mockRejectedValue(new Error("server unreachable: offline"));
    await downloadScreenCsv();
    expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({ text: "server unreachable: offline" }));
  });
});
