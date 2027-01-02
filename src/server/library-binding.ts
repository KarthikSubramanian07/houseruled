/// <reference types="@cloudflare/workers-types" />

// Gives the app its library database, `env.DB` (the handle src/lib/library.ts
// queries), and its rate limiter, `env.LIMITER`. The LibraryDO Durable Object is
// behind both.

import { durableDatabase, type SqlRpc } from "../lib/durable-db";
import type { RateLimiter } from "../lib/ratelimit";
import type { LibraryDO } from "./library-do";

export const LIBRARY_INSTANCE = "library";

export interface LibraryBindings {
  LIBRARY_DO?: DurableObjectNamespace<LibraryDO>;
  [key: string]: unknown;
}

export function libraryStub(env: LibraryBindings): DurableObjectStub<LibraryDO> | null {
  if (!env.LIBRARY_DO) return null;
  return env.LIBRARY_DO.get(env.LIBRARY_DO.idFromName(LIBRARY_INSTANCE));
}

/** The shared rate limiter, or undefined without a LIBRARY_DO binding. */
export function rateLimiter(env: LibraryBindings): RateLimiter | undefined {
  if (!env.LIBRARY_DO) return undefined;
  // A fresh stub per call: one that has thrown stays broken.
  return { take: async (bucket, ip) => libraryStub(env)!.takeCall(bucket, ip) };
}

/** The env the app sees: the same bindings plus DB and LIMITER. */
export function withLibrary<E extends LibraryBindings>(env: E): E {
  const stub = libraryStub(env);
  if (!stub) return env;
  return { ...env, DB: durableDatabase(stub as unknown as SqlRpc), LIMITER: rateLimiter(env) };
}
