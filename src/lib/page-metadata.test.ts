import { expect, it } from "vitest";
import { ABOUT } from "@/agent/content";
import { metadata as games } from "@/app/games/layout";
import { proseMetadata } from "@/components/ProsePage";

it("keeps the preview picture on pages with their own title", () => {
  for (const page of [games, proseMetadata(ABOUT)]) {
    expect(page.openGraph?.images).toEqual([expect.objectContaining({ url: "/opengraph-image" })]);
    expect(page.twitter?.images).toEqual(page.openGraph?.images);
  }
});
