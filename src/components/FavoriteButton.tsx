"use client";

import { useEffect, useState } from "react";
import { getPlayer, getPlayerSecret } from "@/lib/identity";

/** The viewer's favorited slugs, or null until they are known. */
export function useFavorites(): Set<string> | null {
  const [favorites, setFavorites] = useState<Set<string> | null>(null);
  useEffect(() => {
    let cancelled = false;
    const show = (slugs: string[]) => {
      if (!cancelled) setFavorites(new Set(slugs));
    };
    fetch(`/api/games?${new URLSearchParams({ user: getPlayer().id })}`)
      .then((r) => r.json())
      .then((d: { favorites?: string[] }) => show(d.favorites ?? []))
      .catch(() => show([]));
    return () => {
      cancelled = true;
    };
  }, []);
  return favorites;
}

/** Heart toggle for a custom game. Optimistic; persists to the player's favorites. */
export function FavoriteButton({ slug, initial = false, size = "md" }: { slug: string; initial?: boolean; size?: "sm" | "md" }) {
  const [fav, setFav] = useState(initial);
  const [busy, setBusy] = useState(false);

  async function toggle(e: React.MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    if (busy) return;
    setBusy(true);
    const next = !fav;
    setFav(next); // optimistic
    try {
      const res = await fetch(`/api/games/${slug}/favorite`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ userId: getPlayer().id, secret: getPlayerSecret(), favorited: next }),
      });
      const data = (await res.json()) as { ok: boolean; favorited?: boolean };
      if (!res.ok || !data.ok) {
        setFav(!next);
        return;
      }
      if (typeof data.favorited === "boolean") setFav(data.favorited);
    } catch {
      setFav(!next); // revert
    } finally {
      setBusy(false);
    }
  }

  return (
    <button
      onClick={toggle}
      aria-pressed={fav}
      aria-label={fav ? "Remove from favorites" : "Add to favorites"}
      title={fav ? "Favorited" : "Add to favorites"}
      className={`grid min-h-6 min-w-6 place-items-center transition-transform hover:scale-110 ${size === "sm" ? "text-base" : "text-xl"} ${fav ? "text-ember" : "text-cream/70 hover:text-cream"}`}
    >
      <span aria-hidden>{fav ? "♥" : "♡"}</span>
    </button>
  );
}
