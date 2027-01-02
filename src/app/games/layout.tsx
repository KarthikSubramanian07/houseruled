import type { Metadata } from "next";
import { sharedPageMetadata } from "@/lib/page-metadata";

export const metadata: Metadata = sharedPageMetadata(
  "/games",
  "Games",
  "Browse classic card games and community house-rule variants. Pick one and open a table with friends.",
);

export default function GamesLayout({ children }: { children: React.ReactNode }) {
  return children;
}
