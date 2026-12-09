import type { Profile, ProfileStorage } from '@apiprofiler/core';
import { isProfileToken, openProfileStorage } from '@apiprofiler/core';
import { getRuntime } from './runtime.ts';

/**
 * A response whose profile is wanted: from fetch (Hono's `app.request()` included), supertest,
 * Fastify's `inject()` or `node:http`, all of which carry the headers; or the token itself.
 */
export type ResponseLike =
  | string
  | { readonly headers: Headers | Readonly<Record<string, unknown>> };

export interface ProfileOfOptions {
  /** Where to read the profile: the running profiler's storage, else `.apiprofiler/`. */
  readonly storage?: ProfileStorage;
  /** How long to wait for the profile to be written. Defaults to 5 seconds. */
  readonly timeoutMs?: number;
}

/**
 * The profile of a response, for assertions in tests:
 *
 * ```ts
 * const response = await request(app).get('/orders');
 * const profile = await profileOf(response);
 * expect(profile.summary.counts.queries).toBeLessThanOrEqual(2);
 * expect(profile.alerts).toEqual([]);
 * ```
 *
 * The profile is written just after the response is sent: this waits for it.
 */
export async function profileOf(
  response: ResponseLike,
  options: ProfileOfOptions = {},
): Promise<Profile> {
  const token = tokenOf(response);
  if (token === undefined) {
    throw new Error(
      'The response has no X-Debug-Token header: the profiler is off (NODE_ENV=production), the request is ignored, or it did not go through a profiled application.',
    );
  }
  if (!isProfileToken(token)) throw new Error(`Not a profile token: ${token}`);
  const storage = options.storage ?? getRuntime()?.storage ?? openProfileStorage();
  const timeoutMs = options.timeoutMs ?? 5000;
  const deadline = Date.now() + timeoutMs;
  let delay = 5;
  for (;;) {
    const profile = await storage.read(token);
    if (profile !== undefined) return profile;
    if (Date.now() >= deadline) {
      throw new Error(`The profile ${token} was not written within ${timeoutMs} ms.`);
    }
    await new Promise((resolve) => setTimeout(resolve, delay));
    delay = Math.min(delay * 2, 100);
  }
}

function tokenOf(response: ResponseLike): string | undefined {
  if (typeof response === 'string') return response;
  const headers = response.headers;
  if (typeof (headers as Headers).get === 'function') {
    return (headers as Headers).get('x-debug-token') ?? undefined;
  }
  const record = headers as Readonly<Record<string, unknown>>;
  const value = record['x-debug-token'] ?? record['X-Debug-Token'];
  const first = Array.isArray(value) ? (value[0] as unknown) : value;
  return typeof first === 'string' ? first : undefined;
}
