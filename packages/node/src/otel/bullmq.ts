import type {
  Attributes,
  AttributeValue,
  Context,
  Exception,
  Span,
  SpanOptions,
  TimeInput,
  Tracer,
} from '@opentelemetry/api';
import { context, propagation, SpanKind, trace } from '@opentelemetry/api';
import type {
  InstrumentationConfig,
  InstrumentationModuleDefinition,
} from '@opentelemetry/instrumentation';
import {
  InstrumentationBase,
  InstrumentationNodeModuleDefinition,
} from '@opentelemetry/instrumentation';

/** The scope of BullMQ's spans: the processor tells the broker's own Redis traffic by it. */
export const BULLMQ_SCOPE = 'bullmq';

const WATCHED = Symbol('apiprofiler.watched');

/** BullMQ's attributes, and their names in OpenTelemetry's messaging conventions. */
const MESSAGING: Readonly<Record<string, string>> = {
  'bullmq.queue.name': 'messaging.destination.name',
  'bullmq.job.id': 'messaging.message.id',
};

/** A span as BullMQ's telemetry interface expects it. */
class TelemetrySpan {
  readonly #span: Span;

  constructor(span: Span) {
    this.#span = span;
  }

  setSpanOnContext(parent: Context): Context {
    return trace.setSpan(parent, this.#span);
  }

  setAttribute(key: string, value: AttributeValue): void {
    this.#span.setAttribute(key, value);
    const name = MESSAGING[key];
    if (name !== undefined) this.#span.setAttribute(name, value);
  }

  setAttributes(attributes: Attributes): void {
    for (const [key, value] of Object.entries(attributes)) {
      if (value !== undefined) this.setAttribute(key, value);
    }
  }

  addEvent(name: string, attributes?: Attributes, time?: TimeInput): void {
    this.#span.addEvent(name, attributes, time);
  }

  recordException(exception: Exception, time?: TimeInput): void {
    this.#span.recordException(exception, time);
  }

  end(): void {
    this.#span.end();
  }
}

/** The telemetry BullMQ takes in its `telemetry` option. */
export interface BullmqTelemetry {
  readonly tracer: {
    startSpan(name: string, options?: SpanOptions, parent?: Context): TelemetrySpan;
  };
  readonly contextManager: {
    getMetadata(current: Context): string;
    fromMetadata(active: Context, metadata: string): Context;
    with<T>(current: Context, callback: () => T): T;
    active(): Context;
  };
}

/**
 * BullMQ's telemetry on OpenTelemetry's API, what the bullmq-otel package gives, so that an
 * application needs nothing more: the job carries the context of the request that queued it, in
 * the same W3C format. Jobs queued and processed are messages: the producer's span is a message
 * sent, the worker's opens a job profile.
 */
export function bullmqTelemetry(tracer: Tracer): BullmqTelemetry {
  return {
    tracer: {
      startSpan(name, options, parent) {
        const kind = options?.kind;
        const messaging = kind === SpanKind.PRODUCER || kind === SpanKind.CONSUMER;
        const span = tracer.startSpan(
          name,
          messaging
            ? {
                ...options,
                attributes: {
                  ...options?.attributes,
                  'messaging.system': 'bullmq',
                  'messaging.operation.name': name.split(' ')[0] ?? name,
                },
              }
            : options,
          parent,
        );
        return new TelemetrySpan(span);
      },
    },
    contextManager: {
      getMetadata(current) {
        const carrier: Record<string, string> = {};
        propagation.inject(current, carrier);
        return JSON.stringify(carrier);
      },
      fromMetadata(active, metadata) {
        try {
          return propagation.extract(active, JSON.parse(metadata) as Record<string, string>);
        } catch {
          return active;
        }
      },
      with(current, callback) {
        return context.with(current, callback);
      },
      active() {
        return context.active();
      },
    },
  };
}

/**
 * Gives BullMQ's queues, workers and flow producers this telemetry when the application gives
 * none: their constructor sets `opts` and then creates their backend, where it is added; a class
 * that creates its own (the worker) is wrapped too. A flow producer keeps its own `telemetry`: the
 * prototype answers for those that were given none.
 */
export class BullmqInstrumentation extends InstrumentationBase<InstrumentationConfig> {
  #telemetry: BullmqTelemetry | undefined;

  constructor() {
    super('@apiprofiler/instrumentation-bullmq', '0.0.0', {});
  }

  protected init(): InstrumentationModuleDefinition[] {
    const telemetry = (): BullmqTelemetry => {
      this.#telemetry ??= bullmqTelemetry(trace.getTracer(BULLMQ_SCOPE));
      return this.#telemetry;
    };
    return [
      new InstrumentationNodeModuleDefinition(
        'bullmq',
        ['>=6.0.0 <7'],
        (moduleExports: Record<string, unknown>) => {
          for (const target of [moduleExports, moduleExports['default']]) {
            const exports = target as Record<string, unknown> | undefined;
            const base = (exports?.['QueueBase'] as { prototype?: object } | undefined)?.prototype;
            if (base === undefined) continue;
            for (const value of Object.values(exports ?? {})) {
              const prototype = (value as { prototype?: Record<PropertyKey, unknown> } | null)
                ?.prototype;
              if (
                typeof value !== 'function' ||
                prototype === undefined ||
                (prototype !== base && !Object.prototype.isPrototypeOf.call(base, prototype)) ||
                !Object.hasOwn(prototype, 'createBackend') ||
                Object.hasOwn(prototype, WATCHED)
              )
                continue;
              const createBackend = prototype['createBackend'];
              if (typeof createBackend !== 'function') continue;
              Object.defineProperty(prototype, WATCHED, { value: true });
              prototype['createBackend'] = function createBackend$(
                this: { opts?: { telemetry?: unknown } },
                ...args: unknown[]
              ): unknown {
                if (this.opts !== undefined && this.opts.telemetry === undefined)
                  this.opts.telemetry = telemetry();
                return (createBackend as (...rest: unknown[]) => unknown).apply(this, args);
              };
            }
            const flows = (
              exports?.['FlowProducer'] as { prototype?: Record<PropertyKey, unknown> } | undefined
            )?.prototype;
            if (
              flows !== undefined &&
              !Object.hasOwn(flows, WATCHED) &&
              !Object.hasOwn(flows, 'telemetry')
            ) {
              Object.defineProperty(flows, WATCHED, { value: true });
              Object.defineProperty(flows, 'telemetry', {
                configurable: true,
                get: telemetry,
                set(this: object, value: unknown) {
                  Object.defineProperty(this, 'telemetry', {
                    value,
                    writable: true,
                    configurable: true,
                    enumerable: true,
                  });
                },
              });
            }
          }
          return moduleExports;
        },
      ),
    ];
  }
}
