import { describe, expect, it } from "vitest";
import { RoomDO } from "./room-do";

type Message = Record<string, unknown> & { t: string };
type View = { hand: unknown[] };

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
  constructor() {
    const stored = new Map<string, unknown>([["room", { code: "ABCDEF", hostId: "ann" }]]);
    const storage = {
      get: async (key: string) => stored.get(key),
      put: async (key: string, value: unknown) => void stored.set(key, structuredClone(value)),
      delete: async (key: string) => stored.delete(key),
    };
    this.room = new RoomDO({ storage, getWebSockets: () => this.sockets } as unknown as DurableObjectState, {});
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
