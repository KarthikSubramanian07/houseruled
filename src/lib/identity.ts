// Anonymous, account-free identity. A player is a random id + a display name kept
// in localStorage. This is the "no account required" backbone of Phase 0 - the
// same id is reused across rooms so presence/host checks are stable, and it's the
// value we'll optionally link to a real account in Phase 5.

import type { Player } from "./types";
import { randomPlayerName } from "./names";
import { readStored, writeStored } from "./storage";

const ID_KEY = "houseruled.player.id";
const NAME_KEY = "houseruled.player.name";
const SECRET_KEY = "houseruled.player.secret";

function makeId(): string {
  const cryptoObj = typeof globalThis !== "undefined" ? globalThis.crypto : undefined;
  if (cryptoObj?.randomUUID) return cryptoObj.randomUUID();
  if (cryptoObj?.getRandomValues) {
    const buf = new Uint8Array(16);
    cryptoObj.getRandomValues(buf);
    return "p_" + [...buf].map((b) => b.toString(16).padStart(2, "0")).join("");
  }
  // Last-resort fallback for ancient runtimes without Web Crypto.
  return "p_" + Math.random().toString(36).slice(2) + Date.now().toString(36);
}

/** An unguessable value this browser can later use to prove who it is. */
export function makeSecret(): string {
  return makeId() + makeId();
}

/** Read (or lazily create) this browser's player identity. Client-only. */
export function getPlayer(): Player {
  if (typeof window === "undefined") {
    // SSR guard - never persisted; real identity is resolved on the client.
    return { id: "ssr", name: "Player" };
  }

  let id = readStored(ID_KEY);
  if (!id) {
    id = makeId();
    writeStored(ID_KEY, id);
  }

  let name = readStored(NAME_KEY);
  if (!name) {
    name = randomPlayerName();
    writeStored(NAME_KEY, name);
  }

  return { id, name };
}

/**
 * A per-browser secret bound to this player's id, sent on write requests (profile
 * name, saving a game, favoriting) so the server can prove the caller owns the id
 * it's writing as. Kept OUT of the Player object so it never leaks into presence
 * or the game view. Client-only; returns "" on the server.
 */
export function getPlayerSecret(): string {
  if (typeof window === "undefined") return "";
  let secret = readStored(SECRET_KEY);
  if (!secret) {
    secret = makeSecret();
    writeStored(SECRET_KEY, secret);
  }
  return secret;
}

/** Rename the local player. Returns the trimmed name actually stored. */
export function setPlayerName(name: string): string {
  const trimmed = name.trim().slice(0, 24);
  const finalName = trimmed.length > 0 ? trimmed : randomPlayerName();
  if (typeof window !== "undefined") writeStored(NAME_KEY, finalName);
  return finalName;
}
