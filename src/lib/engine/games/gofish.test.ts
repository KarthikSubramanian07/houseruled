import { describe, it, expect } from "vitest";
import { gofish } from "./gofish";
import { makeRng } from "../rng";
import type { Card, Rank, Suit } from "../cards";
import type { SeatInfo } from "../types";

const seats2: SeatInfo[] = [
  { id: "a", name: "Alice" },
  { id: "b", name: "Bob" },
];
const seats4: SeatInfo[] = [
  { id: "a", name: "Alice" },
  { id: "b", name: "Bob" },
  { id: "c", name: "Cara" },
  { id: "d", name: "Dan" },
];

const c = (r: Rank, s: Suit): Card => ({ r, s });

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function total(s: any): number {
  const h = s.hands.reduce((n: number, x: unknown[]) => n + x.length, 0);
  const b = s.books.reduce((n: number, x: unknown[]) => n + x.length * 4, 0);
  return h + s.pool.length + b;
}

describe("gofish", () => {
  it("deals 7 each heads-up, rest to the pool, and books total is conserved", () => {
    const s = gofish.init(seats2, [], 111);
    expect(total(s)).toBe(52);
    expect(s.pool.length).toBe(52 - 14);
  });

  it("deals 5 each with 4 players", () => {
    const s = gofish.init(seats4, [], 222);
    expect(total(s)).toBe(52);
    expect(s.pool.length).toBe(52 - 20);
  });

  it("rejects asking for a rank you don't hold (default rules)", () => {
    const s = gofish.init(seats2, [], 5);
    const held = new Set(s.hands[0].map((c) => c.r));
    const notHeld = ([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13] as const).find((r) => !held.has(r));
    const r = gofish.apply(s, "a", { type: "ask", target: "b", rank: notHeld });
    expect(r.ok).toBe(false);
    expect(r.error).toBe("You must hold the rank you ask for.");
  });

  it("draws for a player with nobody to ask, then passes the turn", () => {
    const s = {
      ...gofish.init(seats2, [], 1),
      hands: [[c(5, "S"), c(9, "S")], [c(5, "H")]],
      pool: [c(3, "S"), c(7, "S"), c(7, "H")],
      books: [[], []],
    };
    const r = gofish.apply(s, "a", { type: "ask", target: "b", rank: 5 });
    expect(r.ok).toBe(true);
    // Alice takes the 5, has nobody left to ask and draws; Bob draws to stay in.
    expect(r.state.hands[0]).toEqual([c(5, "S"), c(9, "S"), c(5, "H"), c(3, "S")]);
    expect(r.state.hands[1]).toEqual([c(7, "S")]);
    expect(r.state.turn).toBe(1);
    expect(gofish.legalActions(r.state, "b")).toEqual([{ type: "ask", target: "a", rank: 7 }]);
  });

  it.each([[], ["gofish-ask-anything"], ["gofish-give-one"]])("plays random legal games to completion, conserving 52 cards throughout (%s)", (...rules) => {
    for (let seed = 1; seed <= 400; seed++) {
      const players = seats4.slice(0, 2 + (seed % 3));
      let s = gofish.init(players, rules, seed);
      const pick = makeRng(seed + 1000);
      let guard = 0;
      while (!s.over && guard++ < 5000) {
        const actor = s.players[s.turn].id;
        const legal = gofish.legalActions(s, actor);
        if (legal.length === 0) throw new Error(`stuck: seed ${seed}, ${players.length} players`);
        const a = legal[Math.floor(pick() * legal.length)];
        const r = gofish.apply(s, actor, a);
        expect(r.ok).toBe(true);
        s = r.state;
        expect(total(s)).toBe(52);
      }
      expect(s.over).toBe(true);
      expect(gofish.status(s).winners.length).toBeGreaterThan(0);
    }
  });

  it("only reveals the viewer's own hand", () => {
    const s = gofish.init(seats2, [], 8);
    const va = gofish.view(s, "a");
    expect(va.hand).toEqual(expect.arrayContaining(s.hands[0]));
    expect(va.players[1]).not.toHaveProperty("hand");
    expect(va.players[1].handCount).toBe(s.hands[1].length);
  });
});
