// Limits on the calls that cost money or storage: parsing rules, inventing games
// and saving to the library. One RateCounter in the library's Durable Object
// counts for every route and room, so the daily ceilings hold across all of them.

export interface RateLimit {
  perMinute: number; // per caller
  perDay: number; // everyone together
}

export const LIMITS = {
  parse: { perMinute: 20, perDay: 2000 },
  gen: { perMinute: 8, perDay: 500 },
  save: { perMinute: 10, perDay: 500 },
} satisfies Record<string, RateLimit>;
export type Bucket = keyof typeof LIMITS;

export interface RateResult {
  ok: boolean;
  retryAfter: number; // seconds
}

/** The handle the app and the rooms call, as `env.LIMITER`. */
export interface RateLimiter {
  take(bucket: Bucket, ip: string): Promise<RateResult>;
}

/** The slice of Durable Object storage the counter needs. */
export interface CounterStorage {
  get<T>(key: string): Promise<T | undefined>;
  put<T>(key: string, value: T): Promise<void>;
}

const MINUTE = 60_000;
const DAY = 86_400_000;

/**
 * Counts per caller per minute and for everyone per day. Only the daily total is
 * stored; IP addresses are counted in memory and never written down.
 */
export class RateCounter {
  private minute = -1;
  private hits = new Map<string, number>();
  private days = new Map<Bucket, { day: number; used: number }>();

  constructor(private readonly storage: CounterStorage) {}

  async take(bucket: Bucket, ip: string): Promise<RateResult> {
    const limit = LIMITS[bucket];
    const now = Date.now();
    const day = Math.floor(now / DAY);
    if (!this.days.has(bucket)) {
      const saved = await this.storage.get<{ day: number; used: number }>(`rate:${bucket}`);
      if (!this.days.has(bucket)) this.days.set(bucket, saved ?? { day, used: 0 });
    }

    // No awaits from here to the increments, so calls can't slip past each other.
    const minute = Math.floor(now / MINUTE);
    if (minute !== this.minute) {
      this.minute = minute;
      this.hits.clear();
    }
    const caller = `${bucket}:${ip}`;
    const hits = this.hits.get(caller) ?? 0;
    if (hits >= limit.perMinute) return { ok: false, retryAfter: 60 };
    const saved = this.days.get(bucket)!;
    const used = saved.day === day ? saved.used : 0;
    if (used >= limit.perDay) return { ok: false, retryAfter: 3600 };

    this.hits.set(caller, hits + 1);
    const total = { day, used: used + 1 };
    this.days.set(bucket, total);
    await this.storage.put(`rate:${bucket}`, total);
    return { ok: true, retryAfter: 0 };
  }
}

/**
 * Take one call from `bucket`. Without a limiter (plain `next dev`) everything is
 * allowed; if the limiter can't answer, the call is refused rather than uncounted.
 */
export async function takeCall(env: { LIMITER?: RateLimiter }, bucket: Bucket, ip: string): Promise<RateResult> {
  if (!env.LIMITER) return { ok: true, retryAfter: 0 };
  try {
    return await env.LIMITER.take(bucket, ip || "unknown");
  } catch (err) {
    console.error(err);
    return { ok: false, retryAfter: 60 };
  }
}

/** The client's IP, as Cloudflare sees it. */
export function clientIp(request: Request): string {
  const cf = request.headers.get("CF-Connecting-IP")?.trim();
  if (cf) return cf;
  const xff = request.headers.get("X-Forwarded-For");
  if (!xff) return "";
  return xff.split(",")[0]?.trim() ?? "";
}

export const TOO_FAST = "You're going a little fast - give it a moment.";

/** A 429 response with a Retry-After header. */
export function tooMany(retryAfter: number): Response {
  return Response.json(
    { ok: false, error: TOO_FAST },
    { status: 429, headers: { "Retry-After": String(retryAfter) } },
  );
}
