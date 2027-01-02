// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeWebSocket } from "../test/fake-websocket";
import { joinRoomChannel, type RoomChannel } from "./realtime";

vi.mock("./env", () => ({ HAS_REMOTE_BACKEND: true }));

const onStatus = vi.fn();
const onError = vi.fn();
let channel: RoomChannel;

function join() {
  channel = joinRoomChannel({
    code: "ABCDEF",
    player: { id: "p1", name: "Ann" },
    onPlayers: () => {},
    onGame: () => {},
    onStatus,
    onError,
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", FakeWebSocket);
  FakeWebSocket.all = [];
  localStorage.clear();
  onStatus.mockClear();
  onError.mockClear();
});
afterEach(async () => {
  await channel.destroy();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("room connection", () => {
  it("reconnects after a drop and rejoins the same seat", () => {
    join();
    FakeWebSocket.latest.open();
    const first = FakeWebSocket.latest.sent[0];
    expect(first).toMatchObject({ t: "join", id: "p1", name: "Ann", token: expect.stringMatching(/.{32}/) });

    FakeWebSocket.latest.close();
    expect(onStatus).toHaveBeenLastCalledWith("error");
    vi.advanceTimersByTime(1000);
    expect(FakeWebSocket.all).toHaveLength(2);
    FakeWebSocket.latest.open();
    expect(FakeWebSocket.latest.sent[0]).toEqual(first);
    expect(onStatus).toHaveBeenLastCalledWith("connected");
  });

  it("keeps trying, more slowly each time, up to every 15 seconds", () => {
    join();
    const gaps = [1000, 2000, 4000, 8000, 15000, 15000];
    gaps.forEach((gap, i) => {
      FakeWebSocket.latest.close();
      vi.advanceTimersByTime(gap - 1);
      expect(FakeWebSocket.all).toHaveLength(i + 1);
      vi.advanceTimersByTime(1);
      expect(FakeWebSocket.all).toHaveLength(i + 2);
    });
  });

  it("reconnects at once when the network or the tab comes back", () => {
    join();
    FakeWebSocket.latest.open();
    const stale = FakeWebSocket.latest;
    window.dispatchEvent(new Event("online"));
    expect(FakeWebSocket.all).toHaveLength(2);
    expect(stale.readyState).toBe(FakeWebSocket.CLOSED);

    FakeWebSocket.latest.close();
    document.dispatchEvent(new Event("visibilitychange"));
    expect(FakeWebSocket.all).toHaveLength(3);
    FakeWebSocket.latest.open();
    vi.advanceTimersByTime(60_000);
    expect(FakeWebSocket.all).toHaveLength(3); // the waiting retry was replaced
  });

  it("stops for good once the player leaves", async () => {
    join();
    FakeWebSocket.latest.close();
    await channel.destroy();
    window.dispatchEvent(new Event("online"));
    vi.advanceTimersByTime(60_000);
    expect(FakeWebSocket.all).toHaveLength(1);
  });

  it("says so when a move can't be sent", () => {
    join();
    channel.sendAction({ type: "draw" });
    expect(onError).toHaveBeenCalledWith(expect.stringContaining("not connected"));
  });

  it("rejoins under a name changed while offline", () => {
    join();
    FakeWebSocket.latest.close();
    channel.setName("Bea");
    vi.advanceTimersByTime(1000);
    FakeWebSocket.latest.open();
    expect(FakeWebSocket.latest.sent).toEqual([expect.objectContaining({ t: "join", name: "Bea" })]);
  });
});
