// Realtime client. Connects a WebSocket to the room's Durable Object for live
// presence AND authoritative gameplay: it sends host/action messages and receives
// this player's own game view. Under `next dev` (no Worker) it degrades to a local
// single-seat demo so the lobby still renders.

import { HAS_REMOTE_BACKEND } from "./env";
import { makeSecret } from "./identity";
import { readStored, writeStored } from "./storage";
import type { Player, PresenceState, SeatedPlayer } from "./types";
import type { Action, GameView } from "./engine/types";

export type ChannelStatus = "connecting" | "connected" | "demo" | "error";

export interface ChatMessage {
  from: string;
  id: string;
  text: string;
  at: number;
}

export interface JoinOptions {
  code: string;
  player: Player;
  onPlayers: (players: SeatedPlayer[]) => void;
  onGame: (view: GameView | null) => void;
  onStatus?: (status: ChannelStatus) => void;
  onError?: (message: string) => void;
  onNotice?: (message: string) => void;
  onChat?: (message: ChatMessage) => void;
}

export interface RoomChannel {
  startGame(game: string, rules: string[], ruleTexts?: string[]): void;
  sendAction(action: Action): void;
  proposeRule(text: string): void;
  sendChat(text: string): void;
  setName(name: string): void;
  rematch(): void;
  backToLobby(): void;
  destroy(): Promise<void>;
}

const RETRY_MS = [1000, 2000, 4000, 8000, 15000];

const tokenKey = (code: string) => `ht:tok:${code}`;

/**
 * This browser's secret for its seat in one room. The server binds it to the
 * player id on the first join and asks for it every time after, so nobody else
 * can claim the seat (and read this hand). Saved before it is sent, so a
 * connection that drops mid-join can still come back.
 */
function seatToken(code: string): string {
  const key = tokenKey(code);
  let token = readStored(key);
  if (!token) {
    token = makeSecret();
    writeStored(key, token);
  }
  return token;
}

/**
 * Collapse a flat presence list into a stable, sorted seat list: dedupe by id
 * (earliest join wins), mark the viewer's own seat, host first then join order.
 */
export function toSeats(players: PresenceState[], selfId: string): SeatedPlayer[] {
  const byId = new Map<string, SeatedPlayer>();
  for (const p of players) {
    if (!p?.id) continue;
    const existing = byId.get(p.id);
    if (existing && existing.joinedAt <= p.joinedAt) continue;
    byId.set(p.id, {
      id: p.id,
      name: p.name,
      isHost: p.isHost,
      isSelf: p.id === selfId,
      joinedAt: p.joinedAt,
    });
  }
  return [...byId.values()].sort((a, b) => {
    if (a.isHost !== b.isHost) return a.isHost ? -1 : 1;
    return a.joinedAt - b.joinedAt;
  });
}

export function joinRoomChannel(opts: JoinOptions): RoomChannel {
  const { code, player, onPlayers, onGame, onStatus, onError, onNotice, onChat } = opts;

  // ── Demo mode: no Worker, so seat the local player; games need the backend. ──
  if (!HAS_REMOTE_BACKEND) {
    onStatus?.("demo");
    onPlayers([{ ...player, isHost: true, isSelf: true, joinedAt: Date.now() }]);
    onGame(null);
    return {
      startGame: () => onError?.("Games run on the live backend - deploy or run `wrangler dev`."),
      sendAction: () => {},
      proposeRule: () => onError?.("Custom rules need the live backend."),
      sendChat: () => {},
      setName: () => {},
      rematch: () => {},
      backToLobby: () => {},
      destroy: async () => {},
    };
  }

  onStatus?.("connecting");
  let destroyed = false;
  let name = player.name;
  let attempt = 0;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let token = seatToken(code);
  const proto = window.location.protocol === "https:" ? "wss" : "ws";
  const url = `${proto}://${window.location.host}/api/room/${code}/ws`;
  let ws: WebSocket;

  function connect() {
    clearTimeout(retryTimer);
    const socket = new WebSocket(url);
    ws = socket;
    socket.onopen = () => {
      if (destroyed || socket !== ws) return socket.close();
      socket.send(JSON.stringify({ t: "join", id: player.id, name, token }));
      onStatus?.("connected");
    };
    socket.onmessage = (ev) => {
      if (destroyed || socket !== ws) return;
      attempt = 0;
      receive(ev.data);
    };
    // A failed connection fires `close` too, so this is the only place to retry.
    socket.onclose = () => {
      if (destroyed || socket !== ws) return;
      onStatus?.("error");
      retryTimer = setTimeout(connect, RETRY_MS[Math.min(attempt++, RETRY_MS.length - 1)]);
    };
  }

  // Back on a network: the old socket may look open but lead nowhere.
  const onOnline = () => {
    const old = ws;
    onStatus?.("error");
    connect();
    old.close();
  };
  const onVisible = () => {
    if (document.visibilityState === "visible" && ws.readyState === WebSocket.CLOSED) connect();
  };

  const send = (obj: unknown) => {
    if (ws.readyState !== WebSocket.OPEN) {
      onError?.("You're not connected right now. Try that again in a moment.");
      return;
    }
    ws.send(JSON.stringify(obj));
  };

  function receive(data: unknown) {
    if (typeof data !== "string") return;
    let msg: {
      t?: string;
      players?: PresenceState[];
      view?: GameView | null;
      message?: string;
      from?: string;
      id?: string;
      text?: string;
      at?: number;
      token?: string;
    };
    try {
      msg = JSON.parse(data);
    } catch {
      return;
    }
    if (msg.t === "welcome" && typeof msg.token === "string") {
      // The server issued its own secret for this seat; it will ask for that one.
      token = msg.token;
      writeStored(tokenKey(code), token);
    } else if (msg.t === "presence" && Array.isArray(msg.players)) onPlayers(toSeats(msg.players, player.id));
    else if (msg.t === "game") onGame(msg.view ?? null);
    else if (msg.t === "error" && msg.message) onError?.(msg.message);
    else if (msg.t === "notice" && msg.message) onNotice?.(msg.message);
    else if (msg.t === "chat" && msg.text)
      onChat?.({ from: msg.from ?? "?", id: msg.id ?? "", text: msg.text, at: msg.at ?? Date.now() });
  }

  connect();
  window.addEventListener("online", onOnline);
  document.addEventListener("visibilitychange", onVisible);

  return {
    startGame: (game, rules, ruleTexts) => send({ t: "start", game, rules, ruleTexts }),
    sendAction: (action) => send({ t: "action", action }),
    proposeRule: (text) => send({ t: "proposeRule", text }),
    sendChat: (text) => send({ t: "chat", text }),
    setName(next) {
      if (next === name) return;
      name = next; // also what the next reconnect joins with
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: "rename", name }));
    },
    rematch: () => send({ t: "rematch" }),
    backToLobby: () => send({ t: "backToLobby" }),
    async destroy() {
      destroyed = true;
      clearTimeout(retryTimer);
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onVisible);
      ws.close();
    },
  };
}
