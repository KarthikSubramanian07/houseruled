import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseWithCache } from "./ai/groq";
import { LIMITS, RateCounter, takeCall } from "./ratelimit";

function memory() {
  const stored = new Map<string, unknown>();
  return {
    stored,
    get: async <T>(key: string) => stored.get(key) as T | undefined,
    put: async <T>(key: string, value: T) => void stored.set(key, value),
  };
}

beforeEach(() => void vi.useFakeTimers({ now: new Date("2027-01-02T12:00:00Z") }));
afterEach(() => void vi.useRealTimers());

describe("RateCounter", () => {
  it("limits each caller per minute, even for calls made at once", async () => {
    const counter = new RateCounter(memory());
    const results = await Promise.all(Array.from({ length: 50 }, () => counter.take("parse", "1.1.1.1")));
    expect(results.filter((r) => r.ok)).toHaveLength(LIMITS.parse.perMinute);
    expect((await counter.take("parse", "2.2.2.2")).ok).toBe(true);
    expect((await counter.take("gen", "1.1.1.1")).ok).toBe(true);
    vi.advanceTimersByTime(60_000);
    expect((await counter.take("parse", "1.1.1.1")).ok).toBe(true);
  });

  it("holds the daily ceiling across callers and restarts, and resets the next day", async () => {
    const storage = memory();
    let counter = new RateCounter(storage);
    for (let i = 0; i < LIMITS.parse.perDay; i++) {
      if (i === 1000) counter = new RateCounter(storage);
      expect((await counter.take("parse", `ip-${i}`)).ok).toBe(true);
    }
    expect((await new RateCounter(storage).take("parse", "someone-new")).ok).toBe(false);
    vi.advanceTimersByTime(86_400_000);
    expect((await counter.take("parse", "someone-new")).ok).toBe(true);
  });

  it("stores no IP address", async () => {
    const storage = memory();
    await new RateCounter(storage).take("parse", "203.0.113.9");
    expect(JSON.stringify([...storage.stored])).not.toContain("203.0.113.9");
  });
});

it("refuses a call it cannot count", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const LIMITER = { take: () => Promise.reject(new Error("down")) };
  expect((await takeCall({ LIMITER }, "parse", "1.1.1.1")).ok).toBe(false);
});

it("does not count rules that are already cached", async () => {
  const take = vi.fn(async () => ({ ok: false, retryAfter: 60 }));
  const rule = { id: "r1", raw: "twos are wild" };
  const env = { GROQ_API_KEY: "test", LIMITER: { take }, RULE_CACHE: { get: async () => JSON.stringify(rule), put: async () => {} } };
  await expect(parseWithCache("Twos are wild", "crazyeights", env, "1.1.1.1")).resolves.toEqual({ ok: true, rule });
  expect(take).not.toHaveBeenCalled();
});
