import { beforeEach, describe, expect, it, vi } from "vitest";

const replay = vi.hoisted(() => ({ finished: false, enabled: false, broker: false, calls: [] as string[] }));
vi.mock("../../../data/replay", () => ({
  replayFinished: () => replay.finished,
  replayEnabled: () => replay.enabled,
  forgetSavedReplay: () => replay.calls.push("forget"),
  closeReplay: () => replay.calls.push("close"),
}));
vi.mock("../../../data/trading/plugin-broker", () => ({
  pluginBroker: { status: () => (replay.broker ? { active: true } : null) },
}));
vi.mock("../../../data/trading/trading-ui", () => ({
  tradingUi: { setBrokerPicker: (on: boolean) => replay.calls.push(`picker:${on}`) },
}));

import { leaveReplayForBroker, tradeOrConnect } from "../connect-broker";

beforeEach(() => {
  replay.finished = false;
  replay.enabled = false;
  replay.broker = false;
  replay.calls = [];
});

describe("leaveReplayForBroker", () => {
  it("closes a running replay without asking, then opens the broker selection", () => {
    leaveReplayForBroker();
    expect(replay.calls).toEqual(["close", "picker:true"]);
  });

  it("forgets a finished replay first", () => {
    replay.finished = true;
    leaveReplayForBroker();
    expect(replay.calls).toEqual(["forget", "close", "picker:true"]);
  });
});

describe("tradeOrConnect", () => {
  const open = () => replay.calls.push("ticket");

  it("opens the broker selection when no broker takes orders", () => {
    tradeOrConnect(open);
    expect(replay.calls).toEqual(["picker:true"]);
  });

  it("opens the ticket with a connected broker plugin", () => {
    replay.broker = true;
    tradeOrConnect(open);
    expect(replay.calls).toEqual(["ticket"]);
  });

  it("opens the ticket in Bar Replay", () => {
    replay.enabled = true;
    tradeOrConnect(open);
    expect(replay.calls).toEqual(["ticket"]);
  });
});
