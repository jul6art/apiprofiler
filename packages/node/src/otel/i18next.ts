import type {
  InstrumentationConfig,
  InstrumentationModuleDefinition,
} from '@opentelemetry/instrumentation';
import {
  InstrumentationBase,
  InstrumentationNodeModuleDefinition,
} from '@opentelemetry/instrumentation';
import { watchI18next } from '../i18next.ts';

/**
 * Watches i18next's default instance when the application loads it, and the instances it
 * creates. Its ES module also exports `t` and `createInstance` alone, taken from the instance
 * before the wrapping: they are given the wrapped ones.
 */
export class I18nextInstrumentation extends InstrumentationBase<InstrumentationConfig> {
  constructor() {
    super('@apiprofiler/instrumentation-i18next', '0.0.0', {});
  }

  protected init(): InstrumentationModuleDefinition[] {
    return [
      new InstrumentationNodeModuleDefinition(
        'i18next',
        ['>=21.0.0 <30'],
        (moduleExports: Record<string, unknown>) => {
          const instance = (moduleExports['default'] ?? moduleExports) as Record<string, unknown>;
          watchI18next(instance);
          if (instance !== moduleExports) {
            for (const name of ['t', 'createInstance', 'cloneInstance']) {
              if (typeof moduleExports[name] !== 'function') continue;
              try {
                moduleExports[name] = instance[name];
              } catch {
                // A binding that cannot be replaced keeps the original.
              }
            }
          }
          return moduleExports;
        },
      ),
    ];
  }
}
