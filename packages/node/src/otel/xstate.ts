import type {
  InstrumentationConfig,
  InstrumentationModuleDefinition,
} from '@opentelemetry/instrumentation';
import {
  InstrumentationBase,
  InstrumentationNodeModuleDefinition,
} from '@opentelemetry/instrumentation';
import { xstateInspector } from '../xstate.ts';

const WATCHED = Symbol.for('apiprofiler.xstate');

/**
 * Gives every XState actor the profiler's inspector, besides the application's own: its children
 * share it, through their system.
 */
export class XStateInstrumentation extends InstrumentationBase<InstrumentationConfig> {
  constructor() {
    super('@apiprofiler/instrumentation-xstate', '0.0.0', {});
  }

  protected init(): InstrumentationModuleDefinition[] {
    return [
      new InstrumentationNodeModuleDefinition(
        'xstate',
        ['>=5.0.0 <6'],
        (moduleExports: Record<string, unknown>) => {
          const inspect = xstateInspector();
          for (const name of ['createActor', 'interpret']) {
            const create = moduleExports[name];
            if (typeof create !== 'function' || WATCHED in create) continue;
            const watched = function (this: unknown, logic: unknown, options?: unknown): unknown {
              const given = (options ?? {}) as { inspect?: unknown };
              const own = given.inspect;
              const both =
                typeof own === 'function'
                  ? (event: never) => {
                      inspect(event);
                      (own as (event: unknown) => void)(event);
                    }
                  : inspect;
              return (create as (...args: unknown[]) => unknown).call(this, logic, {
                ...given,
                inspect: both,
              });
            };
            Object.defineProperty(watched, WATCHED, { value: true });
            try {
              moduleExports[name] = watched;
            } catch {
              // A binding that cannot be replaced keeps the original.
            }
          }
          return moduleExports;
        },
      ),
    ];
  }
}
