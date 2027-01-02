import { afterEach, describe, expect, it, vi } from "vitest";
import { LIMITS, RateCounter } from "../lib/ratelimit";
import { RoomDO } from "./room-do";

type Message = Record<string, unknown> & { t: string };
type View = { turn: string; hand: unknown[]; legal: { type: string; wild?: boolean }[]; aiRules: { raw: string }[] };

/** One connected browser: what it was sent, and a way to send. */
class Client {
  attachment: unknown = null;
  inbox: Message[] = [];
  constructor(private readonly table: Table) {}
  serializeAttachment(value: unknown) {
    this.attachment = structuredClone(value);
  }
  deserializeAttachment() {
    return this.attachment;
  }
  send(data: string) {
    this.inbox.push(JSON.parse(data));
  }
  close() {}
  say(message: Message) {
    return this.table.room.webSocketMessage(this as unknown as WebSocket, JSON.stringify(message));
  }
  last(t: string) {
    return this.inbox.filter((m) => m.t === t).at(-1);
  }
  get view() {
    return this.last("game")?.view as View;
  }
  get playerIds() {
    return (this.last("presence")?.players as { id: string }[]).map((p) => p.id);
  }
}

/** A room with host "ann", on an in-memory stand-in for Durable Object storage. */
class Table {
  sockets: Client[] = [];
  room: RoomDO;
  constructor(env = {}) {
    const stored = new Map<string, unknown>([["room", { code: "ABCDEF", hostId: "ann" }]]);
    const storage = {
      get: async (key: string) => stored.get(key),
      put: async (key: string, value: unknown) => void stored.set(key, structuredClone(value)),
      delete: async (key: string) => stored.delete(key),
    };
    this.room = new RoomDO({ storage, getWebSockets: () => this.sockets } as unknown as DurableObjectState, env);
  }
  async join(id: string, token?: string) {
    const client = new Client(this);
    this.sockets.push(client);
    await client.say({ t: "join", id, name: id, token });
    return client;
  }
  /** As on Cloudflare, the closing socket is still listed while the handler runs. */
  async leave(client: Client) {
    await this.room.webSocketClose(client as unknown as WebSocket, 1000);
    this.sockets = this.sockets.filter((s) => s !== client);
  }
}

/** Groq, answering every rule with "tens skip" once `release` is called. */
function slowGroq() {
  let release = () => {};
  const rule = { trigger: "card_played", match: { rank: 10 }, effects: [{ kind: "skip", n: 1 }] };
  const fetch = vi.fn(async () => {
    await new Promise<void>((resolve) => (release = resolve));
    return Response.json({ choices: [{ message: { content: JSON.stringify(rule) } }] });
  });
  vi.stubGlobal("fetch", fetch);
  const asked = () => vi.waitFor(() => expect(fetch).toHaveBeenCalled());
  return { asked, answer: () => asked().then(() => release()) };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("seats", () => {
  it("keeps a disconnected player's seat for the browser that first took it", async () => {
    const table = new Table();
    const ann = await table.join("ann", "ann-secret");
    await table.join("bob", "bob-secret");
    await ann.say({ t: "start", game: "crazyeights" });
    const hand = ann.view.hand;
    await table.leave(ann);

    for (const token of [undefined, "", "guess"]) {
      const thief = await table.join("ann", token);
      expect(thief.last("error")).toBeDefined();
      expect(thief.last("game")).toBeUndefined();
      expect(thief.last("welcome")).toBeUndefined();
    }

    const back = await table.join("ann", "ann-secret");
    expect(back.last("error")).toBeUndefined();
    expect(back.view.hand).toEqual(hand);
    expect(back.last("presence")?.players).toContainEqual(expect.objectContaining({ id: "ann", isHost: true }));
  });

  it("lets a player back in while their dropped connection still looks open", async () => {
    const table = new Table();
    await table.join("ann", "ann-secret");
    const again = await table.join("ann", "ann-secret");
    expect(again.last("error")).toBeUndefined();
    expect(again.playerIds).toEqual(["ann"]);
  });

  it("issues a secret to a page that did not bring one", async () => {
    const table = new Table();
    const ann = await table.join("ann");
    const token = ann.last("welcome")?.token as string;
    await table.leave(ann);
    expect((await table.join("ann", token)).last("error")).toBeUndefined();
  });

  it("drops a player from the list as soon as they leave", async () => {
    const table = new Table();
    const ann = await table.join("ann", "a");
    const bob = await table.join("bob", "b");
    await table.leave(bob);
    expect(ann.playerIds).toEqual(["ann"]);
  });
});

describe("free-text rules", () => {
  it("keeps moves made while a live rule is being parsed", async () => {
    const table = new Table({ GROQ_API_KEY: "test" });
    const groq = slowGroq();
    const ann = await table.join("ann", "a");
    await table.join("bob", "b");
    await ann.say({ t: "start", game: "crazyeights" });

    const adding = ann.say({ t: "proposeRule", text: "tens skip" });
    await groq.asked();
    const move = ann.view.legal[0];
    await ann.say({ t: "action", action: move.wild ? { ...move, suit: "S" } : move });
    const played = ann.view;
    await groq.answer();
    await adding;

    expect(ann.view.hand).toEqual(played.hand);
    expect(ann.view.turn).toBe(played.turn);
    expect(ann.view.aiRules.map((r) => r.raw)).toEqual(["tens skip"]);
  });

  it("limits how often a table can ask for new rules to be parsed", async () => {
    vi.useFakeTimers({ toFake: ["Date"] }); // stay inside one minute
    const counter = new RateCounter({ get: async () => undefined, put: async () => {} });
    const table = new Table({
      GROQ_API_KEY: "test",
      LIBRARY_DO: { idFromName: () => "library", get: () => ({ takeCall: counter.take.bind(counter) }) },
    });
    const ann = await table.join("ann", "a");
    await table.join("bob", "b");
    await ann.say({ t: "start", game: "crazyeights" });
    const fetch = vi.fn(async () => new Response("", { status: 500 }));
    vi.stubGlobal("fetch", fetch);

    for (let i = 0; i < 100; i++) await ann.say({ t: "proposeRule", text: `rule ${i}` });

    expect(fetch).toHaveBeenCalledTimes(LIMITS.parse.perMinute);
    expect(ann.last("error")?.message).toContain("a little fast");
  });

  it("carries the table's rules into a rematch", async () => {
    const table = new Table({ GROQ_API_KEY: "test" });
    const groq = slowGroq();
    const ann = await table.join("ann", "a");
    await table.join("bob", "b");
    const starting = ann.say({ t: "start", game: "crazyeights", ruleTexts: ["tens skip"] });
    await groq.answer();
    await starting;
    expect(ann.view.aiRules).toHaveLength(1);

    await ann.say({ t: "rematch" });
    expect(ann.view.hand).toHaveLength(7);
    expect(ann.view.aiRules.map((r) => r.raw)).toEqual(["tens skip"]);
  });
});
