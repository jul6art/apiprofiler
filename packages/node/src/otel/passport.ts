import type { IncomingMessage } from 'node:http';
import type {
  InstrumentationConfig,
  InstrumentationModuleDefinition,
} from '@opentelemetry/instrumentation';
import {
  InstrumentationBase,
  InstrumentationNodeModuleDefinition,
} from '@opentelemetry/instrumentation';
import { profileOfRequest } from '../http-server.ts';
import { getRuntime } from '../runtime.ts';

type Middleware = (this: unknown, request: unknown, ...rest: unknown[]) => unknown;
type Authenticate = (this: unknown, strategy: unknown, ...rest: unknown[]) => unknown;

const WATCHED = Symbol('apiprofiler.watched');

/**
 * Records the authentication strategies a request is tried with: passport's `authenticate`, which
 * Express applications call and @nestjs/passport's `AuthGuard` too, gives a middleware per strategy
 * name (`jwt`, `local`), or for several. The wrapper reads the running profiler when the middleware
 * runs: it outlives a profiler that stops.
 */
export class PassportInstrumentation extends InstrumentationBase<InstrumentationConfig> {
  constructor() {
    super('@apiprofiler/instrumentation-passport', '0.0.0', {});
  }

  protected init(): InstrumentationModuleDefinition[] {
    return [
      new InstrumentationNodeModuleDefinition(
        'passport',
        ['>=0.4.0 <1'],
        (moduleExports: Record<string, unknown>) => {
          for (const target of [moduleExports, moduleExports['default']]) {
            const Authenticator = (
              target as { Authenticator?: { prototype?: Record<string, unknown> } } | undefined
            )?.Authenticator;
            const prototype = Authenticator?.prototype;
            const authenticate = prototype?.['authenticate'];
            if (
              prototype === undefined ||
              typeof authenticate !== 'function' ||
              WATCHED in authenticate
            )
              continue;
            const watched = function (this: unknown, strategy: unknown, ...rest: unknown[]) {
              const middleware = (authenticate as Authenticate).call(this, strategy, ...rest);
              if (typeof middleware !== 'function') return middleware;
              const names = strategyNames(strategy);
              return function authenticate$(this: unknown, request: unknown, ...more: unknown[]) {
                recordStrategies(request, names);
                return (middleware as Middleware).call(this, request, ...more);
              };
            };
            Object.defineProperty(watched, WATCHED, { value: true });
            prototype['authenticate'] = watched;
          }
          return moduleExports;
        },
      ),
    ];
  }
}

/** `'jwt'`, `['jwt', 'anonymous']`, or a strategy given as an instance, which has a name. */
function strategyNames(strategy: unknown): string[] {
  const list = Array.isArray(strategy) ? strategy : [strategy];
  return list
    .map((item: unknown) =>
      typeof item === 'string' ? item : (item as { name?: unknown } | null)?.name,
    )
    .filter((name): name is string => typeof name === 'string' && name !== '');
}

function recordStrategies(request: unknown, names: readonly string[]): void {
  const runtime = getRuntime();
  if (runtime === undefined || names.length === 0) return;
  try {
    const raw = (request as { raw?: unknown } | null)?.raw ?? request;
    const profile =
      (typeof raw === 'object' && raw !== null
        ? profileOfRequest(raw as IncomingMessage)
        : undefined) ?? runtime.currentProfile();
    for (const name of names) profile?.addAuthStrategy(name);
  } catch (error) {
    runtime.reportError(error);
  }
}
