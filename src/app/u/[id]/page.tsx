import type { Metadata } from "next";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { ProfileView } from "@/components/ProfileView";
import { getProfile, type LibraryEnv } from "@/lib/library";
import { sharedPageMetadata } from "@/lib/page-metadata";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ id: string }> };

async function findProfile(id: string) {
  try {
    return await getProfile(getCloudflareContext().env as unknown as LibraryEnv, id);
  } catch {
    return null; // no library under `next dev`
  }
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const id = decodeURIComponent((await params).id);
  const name = (await findProfile(id))?.name;
  const shared = sharedPageMetadata(
    `/u/${encodeURIComponent(id)}`,
    name ? `${name}'s card games` : "Player profile",
    name ? `Card games ${name} has invented and saved on Houseruled.` : "A player on Houseruled, the free online card table.",
  );
  return { ...shared, robots: { index: false } }; // people's pages stay out of search results
}

export default async function ProfilePage({ params }: Props) {
  const { id } = await params;
  return <ProfileView id={id} />;
}
