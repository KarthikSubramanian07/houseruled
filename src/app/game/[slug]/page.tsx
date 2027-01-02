import type { Metadata } from "next";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { GameDetails } from "@/components/GameDetails";
import { getCustomGame, type LibraryEnv } from "@/lib/library";
import { sharedPageMetadata } from "@/lib/page-metadata";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ slug: string }> };

async function findGame(slug: string) {
  try {
    return await getCustomGame(getCloudflareContext().env as unknown as LibraryEnv, slug);
  } catch {
    return null; // no library under `next dev`
  }
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const slug = decodeURIComponent((await params).slug);
  const game = await findGame(slug);
  const shared = sharedPageMetadata(
    `/game/${encodeURIComponent(slug)}`,
    game?.title ?? "Community game",
    game?.explanation || "A card game invented by a player on Houseruled. Open a table and play it with friends.",
  );
  return game ? shared : { ...shared, robots: { index: false } };
}

export default async function GamePage({ params }: Props) {
  const { slug } = await params;
  return <GameDetails slug={slug} />;
}
