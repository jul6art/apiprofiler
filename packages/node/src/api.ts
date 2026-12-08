import { randomBytes } from 'node:crypto';
import type { CodeLocation } from '@apiprofiler/core';
import { parseStack } from '@apiprofiler/core';
import { trace } from '@opentelemetry/api';
import type { Runtime } from './runtime.ts';
import { getRuntime } from './runtime.ts';

/** Attribute that files a span of `measure()` under the `section` category. */
export const CATEGORY_ATTRIBUTE = 'apiprofiler.category';

/**
 * Records a value in the Debug panel of the current profile, with the file and line of the
 * call. Does nothing outside a profile or when the profiler is off.
 */
export function dump(value: unknown, label?: string): void {
  const runtime = getRuntime();
  const profile = runtime?.currentProfile();
  if (runtime === undefined || profile === undefined) return;
  profile.addDump(value, callSite(runtime, dump), label);
}

/**
 * Times a section of code and shows it in the timeline. Works with functions that return a
 * promise: the section ends when the promise settles.
 */
export function measure<T>(name: string, callback: () => T): T {
  const runtime = getRuntime();
  const profile = runtime?.currentProfile();
  if (runtime === undefined || profile === undefined) return callback();

  if (runtime.modes.has('opentelemetry')) {
    return trace
      .getTracer('apiprofiler')
      .startActiveSpan(name, { attributes: { [CATEGORY_ATTRIBUTE]: 'section' } }, (span) => {
        const end = (): void => span.end();
        try {
          const result = callback();
          if (isPromise(result)) {
            result.then(end, (error: unknown) => {
              span.recordException(error instanceof Error ? error : String(error));
              span.setStatus({ code: 2 });
              end();
            });
          } else {
            end();
          }
          return result;
        } catch (error) {
          span.setStatus({ code: 2 });
          end();
          throw error;
        }
      });
  }

  const recorder = runtime.recorder;
  const startTime = recorder.now();
  const id = randomBytes(8).toString('hex');
  const end = (failed: boolean): void => {
    profile.addSpan({
      id,
      parentId: `${profile.token}-request`,
      name,
      kind: 'internal',
      category: 'section',
      startTime,
      durationMs: recorder.now() - startTime,
      status: failed ? 'error' : 'unset',
    });
  };
  try {
    const result = callback();
    if (isPromise(result)) {
      result.then(
        () => end(false),
        () => end(true),
      );
    } else {
      end(false);
    }
    return result;
  } catch (error) {
    end(true);
    throw error;
  }
}

/** Adds an entry to a custom panel of the current profile. */
export function record(panel: string, entry: unknown): void {
  getRuntime()?.currentProfile()?.record(panel, entry);
}

/** The token of the current profile, if any. */
export function currentToken(): string | undefined {
  return getRuntime()?.currentProfile()?.token;
}

/** The first frame of the application's code above `below`. */
export function callSite(
  runtime: Runtime,
  below: (...args: never[]) => unknown,
): CodeLocation | undefined {
  const holder: { stack?: string } = {};
  const limit = Error.stackTraceLimit;
  Error.stackTraceLimit = 30;
  try {
    Error.captureStackTrace(holder, below);
  } finally {
    Error.stackTraceLimit = limit;
  }
  const frame = parseStack(holder.stack, (file) => runtime.isProfilerFile(file)).find(
    (candidate) => candidate.app,
  );
  if (frame === undefined) return undefined;
  return {
    file: frame.file,
    line: frame.line,
    ...(frame.column === undefined ? {} : { column: frame.column }),
    ...(frame.function === undefined ? {} : { function: frame.function }),
  };
}

function isPromise(value: unknown): value is Promise<unknown> {
  return typeof (value as { then?: unknown } | null)?.then === 'function';
}
