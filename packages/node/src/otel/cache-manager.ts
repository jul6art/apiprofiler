import type {
  InstrumentationConfig,
  InstrumentationModuleDefinition,
} from '@opentelemetry/instrumentation';
import {
  InstrumentationBase,
  InstrumentationNodeModuleDefinition,
} from '@opentelemetry/instrumentation';
import { callSite } from '../api.ts';
import type { Runtime } from '../runtime.ts';

type Method = (...args: unknown[]) => unknown;

/** The methods of a cache-manager cache, and how each names its keys. */
const METHODS: Readonly<Record<string, (args: readonly unknown[]) => string>> = {
  get: (args) => keyOf(args[0]),
  set: (args) => keyOf(args[0]),
  del: (args) => keyOf(args[0]),
  ttl: (args) => keyOf(args[0]),
  wrap: (args) => keyOf(args[0]),
  mget: (args) => keysOf(args[0]),
  mdel: (args) => keysOf(args[0]),
  mset: (args) =>
    keysOf(Array.isArray(args[0]) ? args[0].map((entry) => (entry as { key?: unknown }).key) : []),
  clear: () => '',
};

const wrapped = new WeakSet<object>();

/**
 * Records the calls to a cache-manager cache (NestJS's cache module uses it) in the cache panel:
 * the method, the keys, the time, and whether a read found its key. `wrap` is a hit when it did not
 * call the function that computes the value. Creates no span.
 */
export class CacheManagerInstrumentation extends InstrumentationBase<InstrumentationConfig> {
  readonly #runtime: Runtime;

  constructor(runtime: Runtime) {
    super('@apiprofiler/instrumentation-cache-manager', '0.0.0', {});
    this.#runtime = runtime;
  }

  protected init(): InstrumentationModuleDefinition[] {
    return [
      new InstrumentationNodeModuleDefinition(
        'cache-manager',
        ['>=6.0.0 <8'],
        (moduleExports: Record<string, unknown>) => {
          const runtime = this.#runtime;
          for (const target of [moduleExports, moduleExports['default']]) {
            if (typeof target !== 'object' || target === null) continue;
            const exports = target as Record<string, unknown>;
            const original = exports['createCache'];
            if (typeof original !== 'function' || wrapped.has(original)) continue;
            const createCache = function (this: unknown, ...args: unknown[]): unknown {
              const cache = (original as Method).apply(this, args);
              watchCache(runtime, cache);
              return cache;
            };
            wrapped.add(createCache);
            try {
              exports['createCache'] = createCache;
            } catch {
              // A frozen namespace: the default export, wrapped too, covers most imports.
            }
          }
          return moduleExports;
        },
      ),
    ];
  }
}

function watchCache(runtime: Runtime, cache: unknown): void {
  if (typeof cache !== 'object' || cache === null) return;
  const methods = cache as Record<string, unknown>;
  for (const [name, keys] of Object.entries(METHODS)) {
    const original = methods[name];
    if (typeof original !== 'function') continue;
    const method = function (this: unknown, ...args: unknown[]): unknown {
      const profile = runtime.currentProfile();
      if (profile === undefined) return (original as Method).apply(this, args);
      const origin = callSite(runtime, method, true);
      const startTime = runtime.recorder.now();
      // wrap(key, compute): the value was not in the cache if compute ran.
      let computed = false;
      if (name === 'wrap' && typeof args[1] === 'function') {
        const compute = args[1] as Method;
        args[1] = function (this: unknown, ...rest: unknown[]) {
          computed = true;
          return compute.apply(this, rest);
        };
      }
      const done = (value: unknown, error: unknown): void => {
        try {
          const key = keys(args);
          const hit =
            error !== undefined
              ? undefined
              : name === 'get'
                ? value !== undefined && value !== null
                : name === 'wrap'
                  ? !computed
                  : undefined;
          profile.addCacheCall({
            system: 'cache-manager',
            operation: name,
            statement: key === '' ? name : `${name} ${key}`,
            startTime,
            durationMs: runtime.recorder.now() - startTime,
            ...(error === undefined ? {} : { error: messageOf(error) }),
            ...(hit === undefined ? {} : { hit }),
            ...(origin === undefined ? {} : { origin }),
          });
        } catch (failure) {
          runtime.reportError(failure);
        }
      };
      let result: unknown;
      try {
        result = (original as Method).apply(this, args);
      } catch (error) {
        done(undefined, error);
        throw error;
      }
      if (!(result instanceof Promise)) {
        done(result, undefined);
        return result;
      }
      return result.then(
        (value: unknown) => {
          done(value, undefined);
          return value;
        },
        (error: unknown) => {
          done(undefined, error);
          throw error;
        },
      );
    };
    methods[name] = method;
  }
}

function keyOf(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
}

function keysOf(value: unknown): string {
  return Array.isArray(value) ? value.map(keyOf).join(' ') : '';
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
