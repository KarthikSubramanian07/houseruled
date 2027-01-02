// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { initGame, viewGame } from "@/lib/engine/registry";
import { GameTable } from "./GameTable";

it("lets only the host end a running game, after confirming", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const state = initGame("crazyeights", [{ id: "a", name: "Ann" }, { id: "b", name: "Bo" }], [], 1);
  const onBackToLobby = vi.fn();
  const box = document.createElement("div");
  const root = createRoot(box);
  const show = (isHost: boolean) =>
    act(async () =>
      root.render(
        <GameTable view={viewGame("crazyeights", state, "a")} isHost={isHost} onAction={() => {}} onProposeRule={() => {}} onRematch={() => {}} onBackToLobby={onBackToLobby} />,
      ),
    );
  const button = (label: string) => [...box.querySelectorAll("button")].find((b) => b.textContent === label);
  const click = (label: string) => act(async () => button(label)!.click());

  await show(false);
  expect(button("End game")).toBeUndefined();

  await show(true);
  await click("End game");
  await click("Keep playing");
  expect(onBackToLobby).not.toHaveBeenCalled();
  await click("End game");
  await click("Yes, end it");
  expect(onBackToLobby).toHaveBeenCalledOnce();
  await act(async () => root.unmount());
});
