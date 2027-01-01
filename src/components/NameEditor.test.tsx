// @vitest-environment jsdom
import { act } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { getPlayer } from "@/lib/identity";
import { NameEditor } from "./NameEditor";

it("saves the profile once on a server-rendered page, after the player is known", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const fetch = vi.fn(async () => new Response("{}"));
  vi.stubGlobal("fetch", fetch);

  const root = document.createElement("div");
  root.innerHTML = renderToString(<NameEditor />);
  await act(async () => void hydrateRoot(root, <NameEditor />));

  const { id, name } = getPlayer();
  const sent = (fetch.mock.calls as unknown as [string, RequestInit][]).map(([, init]) => JSON.parse(init.body as string));
  expect(id).not.toBe("");
  expect(sent).toEqual([{ id, name, secret: expect.stringMatching(/./) }]);
});
