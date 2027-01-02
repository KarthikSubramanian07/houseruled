// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { getPlayerSecret } from "./identity";
import { renamePlayer, usePlayer } from "./use-player";

it("keeps one identity for the visit when the browser blocks storage", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
    throw new DOMException("blocked", "SecurityError");
  });
  const seen = new Set<string>();
  function Show() {
    const { id, name } = usePlayer();
    seen.add(id);
    return <p>{name}</p>;
  }
  const box = document.createElement("div");
  const root = createRoot(box);

  await act(async () => root.render(<Show />));
  await act(async () => void renamePlayer("Ann"));

  expect(box.textContent).toBe("Ann");
  expect(seen.size).toBe(1);
  expect(getPlayerSecret()).not.toBe("");
  expect(getPlayerSecret()).toBe(getPlayerSecret());
  await act(async () => root.unmount());
});
