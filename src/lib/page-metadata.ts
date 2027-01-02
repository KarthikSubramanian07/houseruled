import type { Metadata } from "next";

// A page's own openGraph replaces the site's, picture included, so name it again.
const IMAGES = [{ url: "/opengraph-image", width: 1200, height: 630, alt: "Houseruled - your rules, your game, any deck" }];

/** Title, description and canonical address for a page people share by link. */
export function sharedPageMetadata(path: string, title: string, description: string): Metadata {
  return {
    title,
    description,
    alternates: { canonical: path },
    openGraph: { title: `${title} · Houseruled`, description, url: path, siteName: "Houseruled", type: "website", locale: "en_US", images: IMAGES },
    twitter: { card: "summary_large_image", title: `${title} · Houseruled`, description, images: IMAGES },
  };
}
