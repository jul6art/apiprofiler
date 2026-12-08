import type { ActiveProfile } from '@apiprofiler/core';
import type { Runtime } from '@apiprofiler/node';
import { shapeOf } from '@apiprofiler/node';
import type { Context } from 'hono';

/** A `c.json` call of a request: when it ran, how long it took, what it serialized. */
export interface JsonCall {
  readonly start: number;
  readonly durationMs: number;
  readonly shape: string | undefined;
}

/**
 * Times `c.json`, which serializes the handler's value with JSON.stringify. Its size is read once
 * the request is done, from a copy of the response (`recordJson`). `json` is a getter of Hono's
 * context: the context gets its own.
 */
export function watchJson(runtime: Runtime, context: Context): () => JsonCall | undefined {
  let call: JsonCall | undefined;
  try {
    const json = context.json as (...args: unknown[]) => unknown;
    Object.defineProperty(context, 'json', {
      configurable: true,
      writable: true,
      value: (...args: unknown[]): unknown => {
        const start = runtime.recorder.now();
        const result = json(...args);
        call ??= { start, durationMs: runtime.recorder.now() - start, shape: shapeOf(args[0]) };
        return result;
      },
    });
  } catch (error) {
    runtime.reportError(error);
  }
  return () => call;
}

/** Records the serialization of the response, its size read from a copy. */
export async function recordJson(
  runtime: Runtime,
  context: Context,
  profile: ActiveProfile,
  call: JsonCall,
): Promise<void> {
  try {
    const response = context.res;
    const bytes = response.bodyUsed ? undefined : (await response.clone().arrayBuffer()).byteLength;
    profile.addSerialization({
      serializer: 'JSON.stringify',
      ...(call.shape === undefined ? {} : { shape: call.shape }),
      ...(bytes === undefined ? {} : { bytes }),
      startTime: call.start,
      durationMs: call.durationMs,
    });
  } catch (error) {
    runtime.reportError(error);
  }
}
