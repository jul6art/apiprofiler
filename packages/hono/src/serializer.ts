import { Buffer } from 'node:buffer';
import type { ActiveProfile } from '@apiprofiler/core';
import type { Runtime } from '@apiprofiler/node';
import { shapeOf } from '@apiprofiler/node';
import type { Context } from 'hono';

/** A `c.json` call of a request: when it ran, how long it took, what it serialized. */
export interface JsonCall {
  readonly start: number;
  readonly durationMs: number;
  readonly shape: string | undefined;
  readonly bytes: number | undefined;
}

/**
 * Times `c.json`, which serializes the handler's value with JSON.stringify, and reads the size of
 * the text it made: JSON.stringify is watched while `c.json` runs, which is synchronous, so the
 * response is not copied to be measured. `json` is a getter of Hono's context: the context gets
 * its own.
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
        const stringify = JSON.stringify;
        let depth = 0;
        let text: string | undefined;
        // The outermost call is the body; a toJSON method may stringify inside it.
        JSON.stringify = function (this: unknown, ...rest: Parameters<typeof JSON.stringify>) {
          depth += 1;
          try {
            const out = stringify.apply(JSON, rest);
            if (depth === 1 && typeof out === 'string') text = out;
            return out;
          } finally {
            depth -= 1;
          }
        } as typeof JSON.stringify;
        let result: unknown;
        try {
          result = json(...args);
        } finally {
          JSON.stringify = stringify;
        }
        call ??= {
          start,
          durationMs: runtime.recorder.now() - start,
          shape: shapeOf(args[0]),
          bytes: text === undefined ? undefined : Buffer.byteLength(text),
        };
        return result;
      },
    });
  } catch (error) {
    runtime.reportError(error);
  }
  return () => call;
}

/** Records the serialization of the response. */
export function recordJson(runtime: Runtime, profile: ActiveProfile, call: JsonCall): void {
  try {
    profile.addSerialization({
      serializer: 'JSON.stringify',
      ...(call.shape === undefined ? {} : { shape: call.shape }),
      ...(call.bytes === undefined ? {} : { bytes: call.bytes }),
      startTime: call.start,
      durationMs: call.durationMs,
    });
  } catch (error) {
    runtime.reportError(error);
  }
}
