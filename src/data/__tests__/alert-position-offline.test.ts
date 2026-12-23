import { describe, expect, it, vi } from "vitest";
import type { AlertRule } from "../alert-store";

// A long / short position's alert ends at its stop or profit level, whether it was hit live or found in the bars missed
// while the app was closed; its entry does not end it.
const mocks = vi.hoisted(() => ({ setEnabled: vi.fn(), recordFire: vi.fn((f: object) => ({ ...f, fireId: "f1" })) }));

vi.mock("../alert-store", () => ({
  alertStore: { setEnabled: mocks.setEnabled, recordFire: mocks.recordFire, setFireWebhook: vi.fn() },
  alertWebhook: () => null,
}));
vi.mock("../../window/drawings/persistence", () => ({
  loadDrawings: () => [{ id: "pos", kind: "long-position", points: [{ time: 1000, price: 100 }, { time: 2000, price: 100 }], style: { stopLevel: 5, profitLevel: 10 } }],
}));
vi.mock("../session", () => ({ cachedSymbolSessions: () => ({ formatPrice: (v: number) => v.toFixed(2), mintick: 0.01 }) }));
vi.mock("../chart-state-registry", () => ({ chartBars: () => null, indicatorPlotValue: () => null }));
vi.mock("../datafeed", () => ({ getBars: vi.fn(), getTickerInfo: vi.fn(), isSupportedResolution: () => true, tickerOf: (s: string) => s.split(":").pop() }));
vi.mock("../../bindings", () => ({ commands: {} }));
vi.mock("../alert-sounds", () => ({ playAlertSound: vi.fn() }));
vi.mock("../alert-studies", () => ({ CLOSED_BARS: {}, liveBarState: vi.fn(), runStudy: vi.fn() }));
vi.mock("../alert-bars", () => ({ DEFAULT_SESSION: "RTH", resolutionMs: () => 60_000 }));
vi.mock("../../window/chart/indicators/registry", () => ({ getIndicatorEntry: () => undefined }));
vi.mock("../../window/chart/indicators/strategy-entries", () => ({ isStrategyId: () => false }));
vi.mock("../../window/chart/profiles/tpo", () => ({ isTpoEntry: () => false }));
vi.mock("../providers", () => ({ defaultExchange: () => "NASDAQ" }));

import { deliverFire } from "../alert-delivery";

const rule: AlertRule = {
  id: "r1", symbol: "NASDAQ:AAPL", resolution: "5", left: { kind: "price" }, op: "hits_level", right: { kind: "drawing", drawingId: "pos", band: "position" },
  frequency: "only_once", name: "", message: "", sound: "", popup: false, enabled: true, createdAt: 0, expiresAt: null,
};

describe("a position's alert and the levels hit while the app was closed", () => {
  it("live: the stop ends the alert", () => {
    mocks.setEnabled.mockClear();
    deliverFire(rule, 95, null);
    expect(mocks.setEnabled).toHaveBeenCalledWith("r1", false, "triggered");
  });

  it("offline: the stop ends the alert too", () => {
    mocks.setEnabled.mockClear();
    deliverFire(rule, 95, null, { fireTime: 1_800_000_000_000 });
    expect(mocks.setEnabled).toHaveBeenCalledWith("r1", false, "triggered");
  });

  it("offline: the profit level ends it, the entry does not", () => {
    mocks.setEnabled.mockClear();
    deliverFire(rule, 100, null, { fireTime: 1_800_000_000_000 });
    expect(mocks.setEnabled).not.toHaveBeenCalled();
    deliverFire(rule, 110, null, { fireTime: 1_800_000_060_000 });
    expect(mocks.setEnabled).toHaveBeenCalledWith("r1", false, "triggered");
  });
});
