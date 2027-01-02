// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { GameDetails } from "./GameDetails";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {} }) }));

it("shows a favorited game as favorited, and one click removes it", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const sent: unknown[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith("/favorite")) {
      sent.push(JSON.parse(init!.body as string));
      return Response.json({ ok: true, favorited: false });
    }
    if (url.startsWith("/api/games?")) return Response.json({ games: [], favorites: ["chaos"] });
    return Response.json({ ok: true, game: { slug: "chaos", title: "Chaos", baseGame: "crazyeights", ruleTexts: [], explanation: "", plays: 0 } });
  }));
  const box = document.createElement("div");
  const root = createRoot(box);
  await act(async () => root.render(<GameDetails slug="chaos" />));

  const heart = () => box.querySelector("button[aria-pressed]")!;
  expect(heart().getAttribute("aria-pressed")).toBe("true");
  await act(async () => heart().dispatchEvent(new MouseEvent("click", { bubbles: true })));

  expect(sent).toEqual([expect.objectContaining({ favorited: false })]);
  expect(heart().getAttribute("aria-pressed")).toBe("false");
  await act(async () => root.unmount());
});
