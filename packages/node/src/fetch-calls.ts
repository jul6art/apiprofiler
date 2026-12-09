import { isProfileToken } from '@apiprofiler/core';
import type { Runtime } from './runtime.ts';

type Fetch = typeof globalThis.fetch;

const WATCHED = Symbol('apiprofiler.fetchCalls');

/**
 * Records the calls `fetch` sends during a profile, in the outgoing HTTP panel: Bun's and Deno's
 * fetch are their own, which OpenTelemetry's undici instrumentation does not see. The method,
 * the URL, the status, the time, and the profile of the called service when it is profiled.
 * Under Node, undici's instrumentation does it: this is not installed there.
 */
export function watchFetchCalls(runtime: Runtime): () => void {
  const original = globalThis.fetch;
  if (typeof original !== 'function' || WATCHED in original) return () => {};
  const watched = function fetch(
    this: unknown,
    input: Parameters<Fetch>[0],
    init?: Parameters<Fetch>[1],
  ): ReturnType<Fetch> {
    const profile = runtime.currentProfile();
    if (profile === undefined) return original.call(this, input, init);
    const request = input instanceof Request ? input : undefined;
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? request?.method ?? 'GET').toUpperCase();
    const startTime = runtime.recorder.now();
    profile.spanStarted();
    const record = (fields: { status?: number; error?: string; token?: string | null }) => {
      try {
        const durationMs = runtime.recorder.now() - startTime;
        profile.addHttpCall({
          method,
          url,
          startTime,
          durationMs,
          ...(fields.status === undefined ? {} : { status: fields.status }),
          ...(fields.error === undefined ? {} : { error: fields.error }),
          ...(fields.token !== undefined && fields.token !== null && isProfileToken(fields.token)
            ? { profileToken: fields.token }
            : {}),
        });
        profile.addSpan({
          id: `${profile.token}-fetch-${Math.round(startTime * 1000)}`,
          parentId: `${profile.token}-request`,
          name: `${method} ${hostAndPath(url)}`,
          kind: 'client',
          category: 'http-client',
          startTime,
          durationMs,
          status: fields.error !== undefined || (fields.status ?? 0) >= 500 ? 'error' : 'unset',
        });
      } catch (error) {
        runtime.reportError(error);
      } finally {
        profile.spanEnded();
      }
    };
    return original.call(this, input, init).then(
      (response) => {
        record({ status: response.status, token: response.headers.get('x-debug-token') });
        return response;
      },
      (error: unknown) => {
        record({ error: error instanceof Error ? error.message : String(error) });
        throw error;
      },
    );
  };
  Object.defineProperty(watched, WATCHED, { value: true });
  globalThis.fetch = watched as Fetch;
  return () => {
    if (globalThis.fetch === (watched as Fetch)) globalThis.fetch = original;
  };
}

function hostAndPath(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.host}${parsed.pathname}`;
  } catch {
    return url;
  }
}
