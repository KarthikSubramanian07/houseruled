/// <reference types="@cloudflare/workers-types" />

// RoomDO - one Durable Object instance per room code. It is the room AND the
// authoritative game server:
//   • room metadata (host, status) in DO storage
//   • live players are the connected WebSockets (presence)
//   • when a game is running, the DO owns its state, validates every action, and
//     sends each socket its OWN projected view - a player never receives another
//     player's hidden cards.
// WebSocket Hibernation keeps idle rooms free.

import type { PresenceState, RoomStatus } from "../lib/types";
import type { Action } from "../lib/engine/types";
import { GAMES, initGame, applyGame, viewGame, supportsAIRules, addAIRules, getAIRules } from "../lib/engine/registry";
import { sanitizeRules, detectConflicts } from "../lib/engine/houserules";
import type { AIRule } from "../lib/engine/airules";
import { randomSeed } from "../lib/engine/rng";
import { clientIp } from "../lib/ratelimit";
import { rateLimiter, type LibraryBindings } from "./library-binding";
import { parseWithCache, type AIEnv } from "../lib/ai/groq";

export interface RoomMeta {
  code: string;
  hostId: string;
  status: RoomStatus;
  gameType: string | null;
  settings: Record<string, unknown>;
  createdAt: string;
}

interface SocketAttachment {
  id: string;
  name: string;
  isHost: boolean;
  joinedAt: number;
  ip: string;
}

interface GameSlot {
  type: string;
  rules: string[];
  state: unknown;
}

const MAX_SOCKETS = 50; // generous ceiling per room (players + spectators) - DoS guard

type ClientMessage =
  | { t: "join"; id: string; name: string; token?: string }
  | { t: "start"; game: string; rules?: string[]; ruleTexts?: string[] }
  | { t: "action"; action: Action }
  | { t: "proposeRule"; text: string }
  | { t: "chat"; text: string }
  | { t: "rename"; name: string }
  | { t: "rematch" }
  | { t: "backToLobby" };

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

export class RoomDO implements DurableObject {
  private readonly state: DurableObjectState;
  private readonly env: AIEnv;
  private game: GameSlot | null | undefined = undefined; // undefined = not yet loaded
  private tokens: Record<string, string> | undefined; // playerId → that player's secret

  constructor(state: DurableObjectState, env: AIEnv & LibraryBindings) {
    this.state = state;
    this.env = { ...env, LIMITER: rateLimiter(env) };
  }

  /** Per-room identity: a secret token bound to each player id, so a client can't
   *  claim someone else's id (and thus read their hand or play their turn). */
  private async loadTokens(): Promise<Record<string, string>> {
    if (this.tokens === undefined) {
      this.tokens = (await this.state.storage.get<Record<string, string>>("tokens")) ?? {};
    }
    return this.tokens;
  }

  private async getMeta(): Promise<RoomMeta | null> {
    return (await this.state.storage.get<RoomMeta>("room")) ?? null;
  }

  private async loadGame(): Promise<GameSlot | null> {
    if (this.game === undefined) {
      this.game = (await this.state.storage.get<GameSlot>("game")) ?? null;
    }
    return this.game;
  }

  private async saveGame(slot: GameSlot | null): Promise<void> {
    this.game = slot;
    if (slot) await this.state.storage.put("game", slot);
    else await this.state.storage.delete("game");
  }

  // ── HTTP: create / info / websocket-upgrade ─────────────────────────────────
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const parts = url.pathname.split("/").filter(Boolean); // ["api","room",code, "ws"?]
    const code = decodeURIComponent(parts[2] ?? "");

    if (parts[3] === "ws") return this.handleWebSocketUpgrade(request);

    if (request.method === "POST") {
      const existing = await this.getMeta();
      if (existing) return json({ error: "code_taken" }, 409);
      const body = (await request.json().catch(() => ({}))) as { hostId?: string };
      if (!body.hostId) return json({ error: "missing_host" }, 400);
      const meta: RoomMeta = {
        code,
        hostId: body.hostId,
        status: "lobby",
        gameType: null,
        settings: {},
        createdAt: new Date().toISOString(),
      };
      await this.state.storage.put("room", meta);
      return json(meta, 201);
    }

    const meta = await this.getMeta();
    if (!meta) return json({ error: "not_found" }, 404);
    return json(meta, 200);
  }

  private handleWebSocketUpgrade(request: Request): Response {
    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response("expected websocket", { status: 426 });
    }
    const { 0: client, 1: server } = new WebSocketPair();
    this.state.acceptWebSocket(server);
    server.serializeAttachment({ ip: clientIp(request) });
    return new Response(null, { status: 101, webSocket: client });
  }

  // ── WebSocket lifecycle ─────────────────────────────────────────────────────
  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== "string") return;
    let msg: ClientMessage;
    try {
      msg = JSON.parse(message) as ClientMessage;
    } catch {
      return;
    }

    switch (msg.t) {
      case "join":
        return this.onJoin(ws, msg);
      case "start":
        return this.onStart(ws, msg);
      case "action":
        return this.onAction(ws, msg);
      case "proposeRule":
        return this.onProposeRule(ws, msg);
      case "chat":
        return this.onChat(ws, msg);
      case "rename":
        return this.onRename(ws, msg);
      case "rematch":
        return this.onRematch(ws);
      case "backToLobby":
        return this.onBackToLobby(ws);
    }
  }

  private async onJoin(ws: WebSocket, msg: { id: string; name: string; token?: string }): Promise<void> {
    const meta = await this.getMeta();
    const id = String(msg.id ?? "");
    if (!id) return;
    if (this.state.getWebSockets().length > MAX_SOCKETS) return this.sendError(ws, "This table is full.");

    // Identity check. The first join binds a player id to the secret its browser
    // sent; every later join must send the same one, even while that player is
    // disconnected. Ids are public (presence, views, the room lookup), so an id
    // alone proves nothing: whoever holds the seat reads its hand and plays its turn.
    const tokens = await this.loadTokens();
    const known = Object.hasOwn(tokens, id) ? tokens[id] : undefined;
    const provided = typeof msg.token === "string" ? msg.token.slice(0, 200) : "";
    if (known === undefined) {
      const token = provided || crypto.randomUUID();
      tokens[id] = token;
      await this.state.storage.put("tokens", tokens);
      // A page loaded before browsers made their own secret needs to be given one.
      if (!provided) this.sendJson(ws, { t: "welcome", token });
    } else if (provided !== known) {
      return this.sendError(ws, "That seat belongs to another player.");
    }

    const attachment: SocketAttachment = {
      id,
      name: String(msg.name ?? "Player").slice(0, 24),
      isHost: !!meta && id === meta.hostId,
      joinedAt: Date.now(),
      ip: (ws.deserializeAttachment() as { ip?: string } | null)?.ip ?? "",
    };
    ws.serializeAttachment(attachment);
    this.broadcastPresence();
    // Catch a (re)joining player up on any game in progress.
    const game = await this.loadGame();
    if (game) this.sendGameTo(ws, id, game);
    else this.sendJson(ws, { t: "game", view: null });
  }

  private async onStart(ws: WebSocket, msg: { game: string; rules?: string[]; ruleTexts?: string[] }): Promise<void> {
    const actor = this.attachmentOf(ws);
    const meta = await this.getMeta();
    if (!actor || !meta) return;
    if (actor.id !== meta.hostId) return this.sendError(ws, "Only the host can start a game.");

    const def = GAMES[msg.game];
    if (!def) return this.sendError(ws, "Unknown game.");

    const rules = sanitizeRules(msg.game, msg.rules ?? []);
    if (detectConflicts(msg.game, rules).length > 0)
      return this.sendError(ws, "Those house rules conflict - resolve them first.");

    // Parse any free-text rules server-side (never trust client-parsed objects).
    // This can take a while, so it comes before anyone is seated.
    const parsed: AIRule[] = [];
    if (supportsAIRules(msg.game)) {
      for (const text of (msg.ruleTexts ?? []).slice(0, 6)) {
        const r = await parseWithCache(String(text), msg.game, this.env, actor.ip);
        if (r.ok) parsed.push(r.rule);
        else this.sendError(ws, `Dealt without “${String(text).slice(0, 60)}”: ${r.error}`);
      }
    }

    const seats = this.seatedPlayers();
    if (seats.length < def.minPlayers)
      return this.sendError(ws, `${def.name} needs at least ${def.minPlayers} players.`);
    if (seats.length > def.maxPlayers)
      return this.sendError(ws, `${def.name} allows at most ${def.maxPlayers} players.`);

    try {
      const state = addAIRules(msg.game, initGame(msg.game, seats, rules, randomSeed()), parsed);
      await this.saveGame({ type: msg.game, rules, state });
      this.broadcastGame();
    } catch (err) {
      this.sendError(ws, "Couldn't start that game.");
      console.error(err);
    }
  }

  private async onAction(ws: WebSocket, msg: { action: Action }): Promise<void> {
    const actor = this.attachmentOf(ws);
    const game = await this.loadGame();
    if (!actor || !game) return;
    let res;
    try {
      res = applyGame(game.type, game.state, actor.id, msg.action);
    } catch (err) {
      console.error(err);
      return this.sendError(ws, "That move didn't work.");
    }
    if (!res.ok) return this.sendError(ws, res.error ?? "Illegal move.");
    await this.saveGame({ ...game, state: res.state });
    this.broadcastGame();
  }

  // Phase 3d - live free-text rule. Host-only; parsed + validated server-side,
  // then applied to the running game and broadcast (it appears on the table).
  private async onProposeRule(ws: WebSocket, msg: { text: string }): Promise<void> {
    const actor = this.attachmentOf(ws);
    const meta = await this.getMeta();
    const game = await this.loadGame();
    if (!actor || !meta || !game) return;
    if (actor.id !== meta.hostId) return this.sendError(ws, "Only the host can add a rule mid-game.");
    if (!supportsAIRules(game.type)) return this.sendError(ws, "This game doesn't take custom rules.");

    const parsed = await parseWithCache(String(msg.text ?? ""), game.type, this.env, actor.ip);
    if (!parsed.ok) return this.sendError(ws, parsed.error);

    // The table kept playing while the rule was parsed: add it to the game as it is now.
    const current = await this.loadGame();
    if (!current || current.type !== game.type) return;
    const state = addAIRules(current.type, current.state, [parsed.rule]);
    await this.saveGame({ ...current, state });
    // Announce it so the table sees the change (not just silently applied).
    this.broadcastJson({ t: "notice", message: `New house rule: “${parsed.rule.raw}”` });
    this.broadcastGame();
  }

  private onRename(ws: WebSocket, msg: { name: string }): void {
    const att = this.attachmentOf(ws);
    if (!att) return;
    const name = String(msg.name ?? "").trim().slice(0, 24);
    if (!name) return;
    ws.serializeAttachment({ ...att, name });
    this.broadcastPresence(); // in-game seat labels are fixed at deal time
  }

  private onChat(ws: WebSocket, msg: { text: string }): void {
    const actor = this.attachmentOf(ws);
    if (!actor) return;
    const text = String(msg.text ?? "").trim().slice(0, 300);
    if (!text) return;
    this.broadcastJson({ t: "chat", from: actor.name, id: actor.id, text, at: Date.now() });
  }

  private async onRematch(ws: WebSocket): Promise<void> {
    const actor = this.attachmentOf(ws);
    const meta = await this.getMeta();
    const game = await this.loadGame();
    if (!actor || !meta || !game) return;
    if (actor.id !== meta.hostId) return this.sendError(ws, "Only the host can rematch.");
    const def = GAMES[game.type];
    const seats = this.seatedPlayers();
    if (!def || seats.length < def.minPlayers) return this.sendError(ws, "Not enough players to rematch.");
    const dealt = initGame(game.type, seats.slice(0, def.maxPlayers), game.rules, randomSeed());
    const state = addAIRules(game.type, dealt, getAIRules(game.type, game.state));
    await this.saveGame({ ...game, state });
    this.broadcastGame();
  }

  private async onBackToLobby(ws: WebSocket): Promise<void> {
    const actor = this.attachmentOf(ws);
    const meta = await this.getMeta();
    if (!actor || !meta) return;
    if (actor.id !== meta.hostId) return this.sendError(ws, "Only the host can do that.");
    await this.saveGame(null);
    this.broadcastGame();
  }

  async webSocketClose(ws: WebSocket, code: number): Promise<void> {
    try {
      ws.close(code >= 1000 && code < 5000 ? code : 1000);
    } catch {
      /* already closing */
    }
    this.broadcastPresence(ws);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    this.broadcastPresence(ws);
  }

  // ── Presence ────────────────────────────────────────────────────────────────
  private attachmentOf(ws: WebSocket): SocketAttachment | null {
    const att = ws.deserializeAttachment() as SocketAttachment | null;
    return att && att.id ? att : null;
  }

  /** Unique joined players, in join order - the seats a game starts with. */
  private seatedPlayers(): { id: string; name: string }[] {
    const byId = new Map<string, SocketAttachment>();
    for (const ws of this.state.getWebSockets()) {
      const att = this.attachmentOf(ws);
      if (!att) continue;
      const prev = byId.get(att.id);
      if (!prev || att.joinedAt < prev.joinedAt) byId.set(att.id, att);
    }
    return [...byId.values()]
      .sort((a, b) => a.joinedAt - b.joinedAt)
      .map((a) => ({ id: a.id, name: a.name }));
  }

  private collectPlayers(leaving?: WebSocket): PresenceState[] {
    const players: PresenceState[] = [];
    const seen = new Set<string>();
    for (const ws of this.state.getWebSockets()) {
      if (ws === leaving) continue;
      const att = this.attachmentOf(ws);
      if (!att || seen.has(att.id)) continue;
      seen.add(att.id);
      players.push({ id: att.id, name: att.name, isHost: att.isHost, joinedAt: att.joinedAt });
    }
    return players;
  }

  /** `leaving` is a closing socket, which getWebSockets() still includes. */
  private broadcastPresence(leaving?: WebSocket): void {
    this.broadcastJson({ t: "presence", players: this.collectPlayers(leaving) });
  }

  private broadcastJson(obj: unknown): void {
    const data = JSON.stringify(obj);
    for (const ws of this.state.getWebSockets()) this.trySend(ws, data);
  }

  private async broadcastGame(): Promise<void> {
    const game = await this.loadGame();
    for (const ws of this.state.getWebSockets()) {
      const att = this.attachmentOf(ws);
      if (!att) continue;
      if (game) this.sendGameTo(ws, att.id, game);
      else this.sendJson(ws, { t: "game", view: null });
    }
  }

  private sendGameTo(ws: WebSocket, viewerId: string, game: GameSlot): void {
    try {
      const view = viewGame(game.type, game.state, viewerId);
      this.sendJson(ws, { t: "game", view });
    } catch (err) {
      console.error(err);
    }
  }

  private sendError(ws: WebSocket, message: string): void {
    this.sendJson(ws, { t: "error", message });
  }

  private sendJson(ws: WebSocket, obj: unknown): void {
    this.trySend(ws, JSON.stringify(obj));
  }

  private trySend(ws: WebSocket, data: string): void {
    try {
      ws.send(data);
    } catch {
      /* socket gone */
    }
  }
}
