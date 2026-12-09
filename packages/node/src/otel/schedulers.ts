import type {
  InstrumentationConfig,
  InstrumentationModuleDefinition,
} from '@opentelemetry/instrumentation';
import {
  InstrumentationBase,
  InstrumentationNodeModuleDefinition,
} from '@opentelemetry/instrumentation';
import { getRuntime } from '../runtime.ts';

type Task = (this: unknown, ...args: unknown[]) => unknown;
type Prototype = Record<string, unknown>;

const WATCHED = Symbol('apiprofiler.watched');

/**
 * Gives each run of a scheduled task its own profile, of type `schedule`: cron's CronJob (which
 * NestJS's schedule module uses), croner, node-cron and node-schedule. What the task does (its
 * queries, calls, logs, errors) goes in that profile, named after the job or its pattern.
 */
export class SchedulerInstrumentation extends InstrumentationBase<InstrumentationConfig> {
  constructor() {
    super('@apiprofiler/instrumentation-schedulers', '0.0.0', {});
  }

  protected init(): InstrumentationModuleDefinition[] {
    const each = (moduleExports: unknown, watch: (target: Record<string, unknown>) => void) => {
      for (const target of [moduleExports, (moduleExports as { default?: unknown })?.default]) {
        if (typeof target === 'object' && target !== null) watch(target as Record<string, unknown>);
      }
      return moduleExports;
    };
    return [
      new InstrumentationNodeModuleDefinition('cron', ['>=2.0.0 <5'], (exports: unknown) =>
        each(exports, (target) => watchCron(target['CronJob'])),
      ),
      new InstrumentationNodeModuleDefinition('croner', ['>=6.0.0 <12'], (exports: unknown) =>
        each(exports, (target) => watchCroner(target['Cron'])),
      ),
      new InstrumentationNodeModuleDefinition('node-cron', ['>=3.0.0 <5'], (exports: unknown) =>
        each(exports, watchNodeCron),
      ),
      new InstrumentationNodeModuleDefinition('node-schedule', ['>=2.0.0 <3'], (exports: unknown) =>
        each(exports, (target) => watchNodeSchedule(target['Job'])),
      ),
    ];
  }
}

/** Runs a task in a schedule profile, when the profiler runs. */
function scheduled(name: string, run: () => unknown): unknown {
  const runtime = getRuntime();
  return runtime === undefined ? run() : runtime.runScheduled(name, run);
}

function prototypeOf(target: unknown): Prototype | undefined {
  const prototype = (target as { prototype?: Prototype } | undefined)?.prototype;
  if (prototype === undefined || Object.hasOwn(prototype, WATCHED)) return undefined;
  Object.defineProperty(prototype, WATCHED, { value: true });
  return prototype;
}

/** cron: each callback a job adds, its onTick included, runs in a profile. */
function watchCron(CronJob: unknown): void {
  const prototype = prototypeOf(CronJob);
  const addCallback = prototype?.['addCallback'];
  if (prototype === undefined || typeof addCallback !== 'function') return;
  prototype['addCallback'] = function (this: object, callback: unknown, ...rest: unknown[]) {
    if (typeof callback !== 'function') return addCallback.call(this, callback, ...rest);
    const job = this as { name?: unknown; cronTime?: { source?: unknown } };
    const wrapped = function (this: unknown, ...args: unknown[]): unknown {
      const name = typeof job.name === 'string' ? job.name : String(job.cronTime?.source ?? '');
      return scheduled(`cron ${name}`, () => (callback as Task).apply(this, args));
    };
    return addCallback.call(this, wrapped, ...rest);
  };
}

/** croner: a run is `_trigger`, which waits for the task. */
function watchCroner(Cron: unknown): void {
  const prototype = prototypeOf(Cron);
  const trigger = prototype?.['_trigger'];
  if (prototype === undefined || typeof trigger !== 'function') return;
  prototype['_trigger'] = function (this: object, ...args: unknown[]): unknown {
    const job = this as { name?: unknown; getPattern?: () => unknown };
    const name = typeof job.name === 'string' ? job.name : String(job.getPattern?.() ?? '');
    return scheduled(`cron ${name}`, () => (trigger as Task).apply(this, args));
  };
}

/** node-cron: the function given to `schedule` or `createTask` runs in a profile. */
function watchNodeCron(target: Record<string, unknown>): void {
  if (Object.hasOwn(target, WATCHED)) return;
  try {
    Object.defineProperty(target, WATCHED, { value: true });
  } catch {
    // A namespace object: its exports are reassigned below all the same.
  }
  for (const name of ['schedule', 'createTask']) {
    const create = target[name];
    if (typeof create !== 'function') continue;
    target[name] = function (
      this: unknown,
      expression: unknown,
      task: unknown,
      ...rest: unknown[]
    ) {
      if (typeof task !== 'function') return (create as Task).call(this, expression, task, ...rest);
      const options = rest[0] as { name?: unknown } | undefined;
      const label = typeof options?.name === 'string' ? options.name : String(expression);
      const wrapped = function (this: unknown, ...args: unknown[]): unknown {
        return scheduled(`cron ${label}`, () => (task as Task).apply(this, args));
      };
      return (create as Task).call(this, expression, wrapped, ...rest);
    };
  }
}

/** node-schedule: a run is `Job.prototype.invoke`. */
function watchNodeSchedule(Job: unknown): void {
  const prototype = prototypeOf(Job);
  const invoke = prototype?.['invoke'];
  if (prototype === undefined || typeof invoke !== 'function') return;
  prototype['invoke'] = function (this: object, ...args: unknown[]): unknown {
    const name = (this as { name?: unknown }).name;
    return scheduled(`schedule ${String(name ?? '')}`, () => (invoke as Task).apply(this, args));
  };
}
