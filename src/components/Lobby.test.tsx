// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { renamePlayer } from "@/lib/use-player";
import { FakeWebSocket } from "@/test/fake-websocket";
import { Lobby } from "./Lobby";

vi.mock("@/lib/env", async (original) => ({ ...(await original<object>()), HAS_REMOTE_BACKEND: true }));

it("renames over the open connection instead of leaving and rejoining the table", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("WebSocket", FakeWebSocket);
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ code: "ABCDEF", hostId: "someone" })));
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Lobby code="ABCDEF" />));
  await act(async () => FakeWebSocket.latest.open());

  await act(async () => void renamePlayer("Bea"));

  expect(FakeWebSocket.all).toHaveLength(1);
  expect(FakeWebSocket.latest.sent.slice(1)).toEqual([{ t: "rename", name: "Bea" }]);
  await act(async () => root.unmount());
});
