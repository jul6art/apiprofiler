import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Context, Span, Tracer, TracerProvider } from '@opentelemetry/api';
import { context, DiagLogLevel, diag, trace } from '@opentelemetry/api';
import type { Runtime } from '../runtime.ts';
import { ProfileSpanProcessor } from './processor.ts';

/** How the profiler gets its spans. */
export type OtelMode = 'own' | 'attach' | 'off';

/** Packages whose presence says the application registers its own OpenTelemetry SDK. */
const FOREIGN_SDKS = [
  '@opentelemetry/sdk-node',
  '@opentelemetry/sdk-trace-node',
  '@opentelemetry/sdk-trace-base',
  '@opentelemetry/sdk-trace',
  '@sentry/node',
  '@vercel/otel',
];

/**
 * `APIPROFILER_OTEL` when set; otherwise `attach` when the project depends on an OpenTelemetry
 * SDK (or a tool built on one, such as Sentry), `own` when it does not.
 */
export function otelMode(
  runtime: Runtime,
  env: Readonly<Record<string, string | undefined>> = process.env,
): OtelMode {
  const chosen = env['APIPROFILER_OTEL'];
  if (chosen === 'own' || chosen === 'attach' || chosen === 'off') return chosen;
  try {
    const manifest = JSON.parse(
      readFileSync(join(runtime.projectRoot, 'package.json'), 'utf8'),
    ) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const names = new Set([
      ...Object.keys(manifest.dependencies ?? {}),
      ...Object.keys(manifest.devDependencies ?? {}),
    ]);
    return FOREIGN_SDKS.some((name) => names.has(name)) ? 'attach' : 'own';
  } catch {
    return 'own';
  }
}

/** Gives the runtime the hooks it reads the active span and the open spans through. */
export function useProcessor(
  runtime: Runtime,
  processor: ProfileSpanProcessor,
  mode: string,
): void {
  runtime.spans = {
    activeProfile: () => processor.activeProfile(),
    activeSpanId: () => trace.getActiveSpan()?.spanContext().spanId,
    openSpans: (profile) => processor.openSpans(profile),
  };
  runtime.modes.add(mode as 'opentelemetry');
}

const REGISTRY = Symbol.for('opentelemetry.js.api.1');
type Registry = Record<string, unknown>;

/**
 * Joins the tracer provider the application registers, instead of registering one: every span
 * of the application also goes through the profiler's span processor, and the application's
 * own processors and exporters see exactly what they saw before. The registration is caught
 * where the OpenTelemetry API keeps it, on `globalThis`, whatever copy of the API makes it.
 */
export function attachBridge(runtime: Runtime): void {
  const processor = new ProfileSpanProcessor(runtime);
  useProcessor(runtime, processor, 'opentelemetry (attached)');
  const watch = (registry: Registry | undefined): void => {
    if (registry === undefined || registry === null) return;
    const existing = registry['trace'];
    let current = existing;
    Object.defineProperty(registry, 'trace', {
      configurable: true,
      enumerable: true,
      get: () => current,
      set: (value: unknown) => {
        current = value;
        joinProxy(value, processor, runtime);
      },
    });
    if (existing !== undefined) joinProxy(existing, processor, runtime);
  };

  const holder = globalThis as unknown as Record<symbol, Registry | undefined>;
  if (holder[REGISTRY] !== undefined) {
    watch(holder[REGISTRY]);
    return;
  }
  let registry: Registry | undefined;
  Object.defineProperty(globalThis, REGISTRY, {
    configurable: true,
    enumerable: false,
    get: () => registry,
    set: (value: Registry) => {
      if (value === registry) return;
      registry = value;
      watch(value);
    },
  });
}

interface ProxyProvider {
  setDelegate(delegate: TracerProvider): void;
  getDelegate(): TracerProvider;
}

const joined = new WeakSet<object>();

function joinProxy(value: unknown, processor: ProfileSpanProcessor, runtime: Runtime): void {
  const proxy = value as Partial<ProxyProvider> | null;
  if (
    proxy === null ||
    typeof proxy !== 'object' ||
    typeof proxy.setDelegate !== 'function' ||
    joined.has(proxy)
  )
    return;
  joined.add(proxy);
  const setDelegate = proxy.setDelegate.bind(proxy);
  proxy.setDelegate = (delegate: TracerProvider) => {
    setDelegate(teeProvider(delegate, processor));
    runtime.log(
      "joined the application's OpenTelemetry tracer provider: its spans are profiled too.",
    );
  };
  const current = (proxy as { _delegate?: TracerProvider })._delegate;
  if (current !== undefined) proxy.setDelegate(current);
}

/** The application's provider, whose tracers also report their spans to the profiler. */
function teeProvider(provider: TracerProvider, processor: ProfileSpanProcessor): TracerProvider {
  const tracers = new Map<string, Tracer>();
  return new Proxy(provider, {
    get(target, property) {
      if (property === 'getTracer') {
        return (name: string, version?: string, options?: { schemaUrl?: string }) => {
          const key = `${name}@${version ?? ''}@${options?.schemaUrl ?? ''}`;
          let tracer = tracers.get(key);
          if (tracer === undefined) {
            tracer = teeTracer(target.getTracer(name, version, options), processor);
            tracers.set(key, tracer);
          }
          return tracer;
        };
      }
      const value = Reflect.get(target, property, target) as unknown;
      return typeof value === 'function'
        ? (value as (...args: unknown[]) => unknown).bind(target)
        : value;
    },
  });
}

function teeTracer(tracer: Tracer, processor: ProfileSpanProcessor): Tracer {
  const startSpan = (
    name: string,
    options?: Parameters<Tracer['startSpan']>[1],
    parent?: Context,
  ): Span => {
    const span = tracer.startSpan(name, options, parent);
    observe(span, parent ?? context.active(), processor);
    return span;
  };
  return {
    startSpan,
    startActiveSpan: ((name: string, ...args: unknown[]) => {
      const fn = args[args.length - 1] as (span: Span) => unknown;
      const options =
        args.length >= 2 ? (args[0] as Parameters<Tracer['startSpan']>[1]) : undefined;
      const parent = args.length >= 3 ? (args[1] as Context) : context.active();
      const span = startSpan(name, options, parent);
      return context.with(trace.setSpan(parent, span), fn, undefined, span);
    }) as Tracer['startActiveSpan'],
  };
}

/** Reports a span of the SDK to the profiler when it starts and when it ends. */
function observe(span: Span, parent: Context, processor: ProfileSpanProcessor): void {
  const readable = span as Span & { kind?: unknown; attributes?: unknown };
  if (!span.isRecording() || readable.kind === undefined || readable.attributes === undefined)
    return;
  processor.onStart(span as never, parent);
  const end = span.end.bind(span);
  span.end = (endTime) => {
    end(endTime);
    processor.onEnd(span as never);
  };
}

/**
 * In own mode: when the application tries to register its own provider after the preload, the
 * API refuses it and says so through its diagnostics. The profiler hears it and says what to do.
 */
export function warnOnForeignProvider(runtime: Runtime): void {
  let warned = false;
  const hint = (message: unknown): void => {
    if (warned || !String(message).includes('duplicate registration of API: trace')) return;
    warned = true;
    runtime.log(
      'the application registers its own OpenTelemetry SDK after the profiler did, and the API refused it: its telemetry is off. Start it with APIPROFILER_OTEL=attach so that the profiler joins it instead.',
    );
  };
  diag.setLogger(
    { error: hint, warn: () => {}, info: () => {}, debug: () => {}, verbose: () => {} },
    { logLevel: DiagLogLevel.ERROR, suppressOverrideMessage: true },
  );
}
