import { randomBytes } from 'node:crypto';
import type { SourceMap, SourceMapping } from 'node:module';
import { findSourceMap } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { CodeLocation } from '@apiprofiler/core';
import { isApplicationFile } from '@apiprofiler/core';
import { trace } from '@opentelemetry/api';
import type { Runtime } from './runtime.ts';
import { getRuntime } from './runtime.ts';

/** Attribute that files a span under a category: `section` for `measure()`, `middleware`. */
export const CATEGORY_ATTRIBUTE = 'apiprofiler.category';

/**
 * Records a value in the Debug panel of the current profile, with the file and line of the
 * call. Does nothing outside a profile or when the profiler is off.
 */
export function dump(value: unknown, label?: string): void {
  const runtime = getRuntime();
  const profile = runtime?.currentProfile();
  if (runtime === undefined || profile === undefined) return;
  profile.addDump(value, callSite(runtime, dump, true), label);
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

/**
 * Starts a step of the request's lifecycle that the framework's instrumentation does not show (a
 * NestJS guard or interceptor): a span of the timeline and of the events panel, in the current
 * profile. Returns the function that ends it. For adapters.
 */
export function lifecycleStep(name: string): (failed: boolean) => void {
  const runtime = getRuntime();
  const profile = runtime?.currentProfile();
  if (runtime === undefined || profile === undefined) return () => {};
  if (runtime.modes.has('opentelemetry')) {
    const span = trace
      .getTracer('apiprofiler')
      .startSpan(name, { attributes: { [CATEGORY_ATTRIBUTE]: 'middleware' } });
    return (failed) => {
      if (failed) span.setStatus({ code: 2 });
      span.end();
    };
  }
  const recorder = runtime.recorder;
  const startTime = recorder.now();
  const id = randomBytes(8).toString('hex');
  return (failed) => {
    profile.addSpan({
      id,
      parentId: `${profile.token}-request`,
      name,
      kind: 'internal',
      category: 'middleware',
      startTime,
      durationMs: recorder.now() - startTime,
      status: failed ? 'error' : 'unset',
    });
  };
}

/** Adds an entry to a custom panel of the current profile. */
export function record(panel: string, entry: unknown): void {
  getRuntime()?.currentProfile()?.record(panel, entry);
}

/** The token of the current profile, if any. */
export function currentToken(): string | undefined {
  return getRuntime()?.currentProfile()?.token;
}

/**
 * The first frame of the application's code above `below`. It runs for every query, so it
 * reads V8's structured call sites instead of formatting and parsing a stack trace, and keeps
 * what it learns about each file.
 */
export function callSite(
  runtime: Runtime,
  below: (...args: never[]) => unknown,
  near = false,
): CodeLocation | undefined {
  // The application is a few frames away in most cases; an ORM may hide it deeper. `near`: the
  // application called `below` itself, its frame is right there (each frame read costs).
  for (const depth of near ? NEAR_DEPTHS : FAR_DEPTHS) {
    const sites = callSites(depth, below);
    for (const site of sites) {
      const name = site.getFileName();
      if (name === undefined || name === null) continue;
      const file = applicationFile(runtime, name);
      if (file === undefined) continue;
      return mapped(
        file,
        site.getLineNumber() ?? 0,
        site.getColumnNumber() ?? 0,
        site.getFunctionName() ?? undefined,
      );
    }
    if (sites.length < depth) break;
  }
  return undefined;
}

const NEAR_DEPTHS: readonly number[] = [4, 16, 64];
const FAR_DEPTHS: readonly number[] = [12, 64];

function callSites(depth: number, below: (...args: never[]) => unknown): NodeJS.CallSite[] {
  const prepare = Error.prepareStackTrace;
  const limit = Error.stackTraceLimit;
  const holder: { stack?: unknown } = {};
  try {
    Error.stackTraceLimit = depth;
    Error.prepareStackTrace = (_error, sites) => sites;
    Error.captureStackTrace(holder, below);
    return Array.isArray(holder.stack) ? (holder.stack as NodeJS.CallSite[]) : [];
  } finally {
    Error.prepareStackTrace = prepare;
    Error.stackTraceLimit = limit;
  }
}

/** File names seen on stacks: the path of an application file, or null for any other. */
const files = new Map<string, string | null>();

function applicationFile(runtime: Runtime, name: string): string | undefined {
  let file = files.get(name);
  if (file === undefined) {
    const path = name.startsWith('file://') ? fileURLToPath(name) : name;
    file = isApplicationFile(path) && !runtime.isProfilerFile(path) ? path : null;
    if (files.size > 5000) files.clear();
    files.set(name, file);
  }
  return file ?? undefined;
}

const sourceMaps = new Map<string, SourceMap | null>();

/** The position in the original source when the file has a source map (TypeScript, bundles). */
function mapped(file: string, line: number, column: number, fn: string | undefined): CodeLocation {
  const plain: CodeLocation = { file, line, column, ...(fn === undefined ? {} : { function: fn }) };
  if (!process.sourceMapsEnabled) return plain;
  let map = sourceMaps.get(file);
  if (map === undefined) {
    try {
      map = findSourceMap(file) ?? findSourceMap(pathToFileURL(file).href) ?? null;
    } catch {
      map = null;
    }
    sourceMaps.set(file, map);
  }
  if (map === null) return plain;
  const entry = map.findEntry(line - 1, column - 1) as Partial<SourceMapping>;
  if (entry.originalSource === undefined || entry.originalLine === undefined) return plain;
  const source = entry.originalSource.startsWith('file://')
    ? fileURLToPath(entry.originalSource)
    : entry.originalSource;
  return {
    file: source,
    line: entry.originalLine + 1,
    column: (entry.originalColumn ?? 0) + 1,
    ...(fn === undefined ? {} : { function: fn }),
  };
}

function isPromise(value: unknown): value is Promise<unknown> {
  return typeof (value as { then?: unknown } | null)?.then === 'function';
}
