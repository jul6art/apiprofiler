import type { IncomingMessage } from 'node:http';
import { createRequire, isBuiltin } from 'node:module';
import { sep } from 'node:path';
import fastifyOtel from '@fastify/otel';
import type { Span } from '@opentelemetry/api';
import { context, logs, propagation, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import type {
  Instrumentation,
  InstrumentationModuleDefinition,
} from '@opentelemetry/instrumentation';
import { registerInstrumentations } from '@opentelemetry/instrumentation';
import { AmqplibInstrumentation } from '@opentelemetry/instrumentation-amqplib';
import { BunyanInstrumentation } from '@opentelemetry/instrumentation-bunyan';
import { ExpressInstrumentation } from '@opentelemetry/instrumentation-express';
import { GraphQLInstrumentation } from '@opentelemetry/instrumentation-graphql';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { IORedisInstrumentation } from '@opentelemetry/instrumentation-ioredis';
import { KafkaJsInstrumentation } from '@opentelemetry/instrumentation-kafkajs';
import { KnexInstrumentation } from '@opentelemetry/instrumentation-knex';
import { KoaInstrumentation } from '@opentelemetry/instrumentation-koa';
import { MemcachedInstrumentation } from '@opentelemetry/instrumentation-memcached';
import { MongoDBInstrumentation } from '@opentelemetry/instrumentation-mongodb';
import { MongooseInstrumentation } from '@opentelemetry/instrumentation-mongoose';
import { MySQL2Instrumentation } from '@opentelemetry/instrumentation-mysql2';
import { NestInstrumentation } from '@opentelemetry/instrumentation-nestjs-core';
import { OracleInstrumentation } from '@opentelemetry/instrumentation-oracledb';
import { PgInstrumentation } from '@opentelemetry/instrumentation-pg';
import { PinoInstrumentation } from '@opentelemetry/instrumentation-pino';
import { RedisInstrumentation } from '@opentelemetry/instrumentation-redis';
import { SocketIoInstrumentation } from '@opentelemetry/instrumentation-socket.io';
import { UndiciInstrumentation } from '@opentelemetry/instrumentation-undici';
import { WinstonInstrumentation } from '@opentelemetry/instrumentation-winston';
import { LoggerProvider } from '@opentelemetry/sdk-logs';
import { TracerProvider } from '@opentelemetry/sdk-trace';
import { PrismaInstrumentation } from '@prisma/instrumentation';
import type { CollectorName } from '../options.ts';
import { isIgnored } from '../options.ts';
import type { Runtime } from '../runtime.ts';
import { useProcessor, warnOnForeignProvider } from './attach.ts';
import { BullmqInstrumentation } from './bullmq.ts';
import { CacheManagerInstrumentation } from './cache-manager.ts';
import { patchEagerly } from './eager.ts';
import { I18nextInstrumentation } from './i18next.ts';
import { ProfileLogProcessor } from './logs.ts';
import { MysqlPoolInstrumentation } from './mysql-pool.ts';
import { NodemailerInstrumentation } from './nodemailer.ts';
import { PassportInstrumentation } from './passport.ts';
import { PgPoolInstrumentation } from './pg-explain.ts';
import { PostgresJsInstrumentation } from './postgres-js.ts';
import { ProfileSpanProcessor } from './processor.ts';
import { SchedulerInstrumentation } from './schedulers.ts';
import {
  CACHE_HIT_ATTRIBUTE,
  LINKED_LINK_ATTRIBUTE,
  LINKED_TOKEN_ATTRIBUTE,
  RESENT_ATTRIBUTE,
  rawHeader,
} from './spans.ts';
import { SqliteInstrumentation } from './sqlite.ts';
import { XStateInstrumentation } from './xstate.ts';

/**
 * Registers the tracer provider, the context manager, the propagator and the instrumentations.
 * Returns `false`, and changes nothing, when the application already registered a provider.
 * `eager`: the runtime has no module hooks (Bun, Deno), the libraries are patched now.
 */
export function installBridge(runtime: Runtime, eager = false): boolean {
  const processor = new ProfileSpanProcessor(runtime);
  const provider = new TracerProvider({ spanProcessors: [processor] });

  if (!trace.setGlobalTracerProvider(provider)) {
    runtime.log(
      'another OpenTelemetry tracer provider is already registered: SQL and outgoing HTTP calls are not profiled (reduced mode).',
    );
    return false;
  }
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  propagation.setGlobalPropagator(new W3CTraceContextPropagator());

  // The logging libraries' records reach the profile through a logger provider; when the
  // application has its own, its logs stay where they were.
  logs.setGlobalLoggerProvider(
    new LoggerProvider({ processors: [new ProfileLogProcessor(runtime, processor)] }),
  );
  useProcessor(runtime, processor, 'opentelemetry');
  warnOnForeignProvider(runtime);

  const installed = instrumentations(runtime, eager);
  registerInstrumentations({ tracerProvider: provider, instrumentations: installed });
  warnOnEarlyLoads(runtime, installed);
  // Bun and Deno: no module hooks; the observed libraries are loaded and patched now.
  if (eager) patchEagerly(runtime, installed, definitionsOf);
  return true;
}

/**
 * Says which observed libraries were loaded before the preload, from the modules already in
 * CommonJS's cache (an ES module that imports a CommonJS package puts it there too): their
 * instrumentations patch nothing, and what they do is missing from the profiles. A `--require`
 * runs before `--import`, and an import above the preload's line runs before it.
 */
export function warnOnEarlyLoads(runtime: Runtime, installed: readonly Instrumentation[]): void {
  try {
    const names = new Set<string>();
    for (const instrumentation of installed) {
      for (const definition of definitionsOf(instrumentation)) {
        if (!isBuiltin(definition.name)) names.add(definition.name);
      }
    }
    const loaded = Object.keys(createRequire(import.meta.url).cache);
    const early = [...names].filter((name) =>
      loaded.some((file) =>
        file.includes(`${sep}node_modules${sep}${name.replaceAll('/', sep)}${sep}`),
      ),
    );
    if (early.length === 0) return;
    runtime.log(
      `${early.join(', ')} ${early.length === 1 ? 'was' : 'were'} loaded before the preload: what ${early.length === 1 ? 'it does' : 'they do'} is not profiled. Start the application with apiprofiler dev, or give --import @apiprofiler/node/register before any --require.`,
    );
  } catch (error) {
    runtime.reportError(error);
  }
}

function instrumentations(runtime: Runtime, eager: boolean): Instrumentation[] {
  // A panel turned off gets no instrumentation: built, an instrumentation patches its library.
  const off = new Set(runtime.options.disabledCollectors);
  const unless = (
    collector: CollectorName | undefined,
    make: () => Instrumentation[],
  ): Instrumentation[] => (collector === undefined || off.has(collector) ? [] : make());
  return guarded(runtime, [
    new HttpInstrumentation({
      ignoreIncomingRequestHook: (request: IncomingMessage) => {
        try {
          return isIgnored(request, runtime.options.ignore);
        } catch {
          return false;
        }
      },
      responseHook: (span, response) => {
        // An outgoing call to a profiled service: link its profile.
        if (!('req' in response) || !('headers' in response)) return;
        const headers = (response as unknown as IncomingMessage).headers;
        linkProfile(span, headers['x-debug-token'], headers['x-debug-token-link']);
      },
    }),
    // Bun and Deno have a fetch of their own, which fetch-calls.ts records. Bun publishes undici's
    // channels too, since 1.5: with both, each call would count twice.
    ...unless(eager ? undefined : 'httpClient', () => [
      new UndiciInstrumentation({
        responseHook: (span, { response }) => {
          linkProfile(
            span,
            rawHeader(response.headers, 'x-debug-token'),
            rawHeader(response.headers, 'x-debug-token-link'),
          );
        },
      }),
    ]),
    ...unless('db', () => [
      new PgInstrumentation({
        enhancedDatabaseReporting: true,
        // The rows a statement returned, as for mysql2: the N+1 detection compares a repeated
        // query's count with them. A statement without a result set (an UPDATE) has no fields.
        responseHook: (span, { data }) => {
          if (Array.isArray(data.rows) && data.fields?.length > 0)
            span.setAttribute('db.response.returned_rows', data.rows.length);
        },
      }),
      new PgPoolInstrumentation(),
      new MySQL2Instrumentation({
        responseHook: (span, { queryResults }) => {
          if (Array.isArray(queryResults))
            span.setAttribute('db.response.returned_rows', queryResults.length);
        },
      }),
      new MysqlPoolInstrumentation(),
      new MongoDBInstrumentation(),
      oracleInstrumentation(),
      new SqliteInstrumentation(),
      new PostgresJsInstrumentation(),
      // ORMs over a driver: their spans wrap the driver's, which the database panel keeps.
      new KnexInstrumentation(),
      mongooseInstrumentation(),
      // Prisma 6 runs its queries in its engine, seen only here; Prisma 7 goes through a driver.
      new PrismaInstrumentation() as unknown as Instrumentation,
    ]),
    // GraphQL.js 14 to 16; version 17 publishes on tracing channels, read without the preload.
    ...unless('graphql', () => [
      new GraphQLInstrumentation({ ignoreTrivialResolveSpans: true, mergeItems: false }),
    ]),
    // Cache stores and message brokers: the cache and messages panels. The brokers' spans also
    // open the profiles of the jobs that consume their messages: they stay.
    ...unless('cache', () => [
      new IORedisInstrumentation({ requestHook: markResentCommand(), responseHook: markCacheHit }),
      new RedisInstrumentation({ responseHook: markCacheHit }),
      new MemcachedInstrumentation(),
      new CacheManagerInstrumentation(runtime),
    ]),
    new AmqplibInstrumentation(),
    new KafkaJsInstrumentation(),
    new BullmqInstrumentation(),
    // Socket.IO: each event received opens a profile; the realtime panel lists them, and the sent ones.
    ...unless('realtime', () => [new SocketIoInstrumentation()]),
    ...unless('mails', () => [new NodemailerInstrumentation(runtime)]),
    // Each run of a cron job, a profile of type schedule.
    new SchedulerInstrumentation(),
    // The transitions of the workflow panel.
    ...unless('workflow', () => [new XStateInstrumentation()]),
    // The keys of the translation panel.
    ...unless('translation', () => [new I18nextInstrumentation()]),
    // The authentication strategies of the security panel.
    ...unless('security', () => [new PassportInstrumentation()]),
    // The lifecycle of a request, in the timeline: middlewares and handlers, hooks, guards.
    new ExpressInstrumentation(),
    // Koa has no adapter: its route and middlewares come from here.
    new KoaInstrumentation(),
    new NestInstrumentation(),
    new fastifyOtel.FastifyOtelInstrumentation({
      registerOnInitialization: true,
      ignorePaths: (request: { url: string }) =>
        request.url === runtime.options.path || request.url.startsWith(`${runtime.options.path}/`),
    }) as unknown as Instrumentation,
    // Records go to the profile; correlation is off, so the application's own log output is
    // written exactly as before.
    ...unless('logs', () => [
      new PinoInstrumentation({ disableLogCorrelation: true }),
      new WinstonInstrumentation({ disableLogCorrelation: true }),
      new BunyanInstrumentation({ disableLogCorrelation: true }),
    ]),
  ]);
}

interface Patchable {
  readonly name?: string;
  patch?: (exports: unknown, version?: string) => unknown;
  unpatch?: (exports?: unknown, version?: string) => void;
  readonly files?: readonly Patchable[];
}

/**
 * An instrumentation that fails while patching a module (memcached's under ES modules, which
 * expects CommonJS) would throw into the application's import. Each patch is guarded instead:
 * on failure the module is left as it is, and the profiler says so once.
 */
function guarded(runtime: Runtime, list: Instrumentation[]): Instrumentation[] {
  for (const instrumentation of list) {
    for (const definition of definitionsOf(instrumentation) as Patchable[]) {
      for (const target of [definition, ...(definition.files ?? [])]) {
        const patch = target.patch;
        if (typeof patch !== 'function') continue;
        target.patch = (exports, version) => {
          try {
            return patch.call(target, exports, version);
          } catch (error) {
            runtime.reportError(
              new Error(
                `${instrumentation.instrumentationName} could not instrument ${target.name ?? definition.name ?? 'a module'}: it is left as it is.`,
                { cause: error },
              ),
            );
            return exports;
          }
        };
      }
    }
  }
  return list;
}

function linkProfile(
  span: { setAttribute(key: string, value: string): unknown },
  token: string | string[] | undefined,
  link: string | string[] | undefined,
): void {
  if (typeof token === 'string') span.setAttribute(LINKED_TOKEN_ATTRIBUTE, token);
  if (typeof link === 'string') span.setAttribute(LINKED_LINK_ATTRIBUTE, link);
}

/**
 * ioredis sends a command again when it flushes its offline queue (a command issued before the
 * connection is ready) or retries it: the same command, with the same arguments array, gets a
 * second span. The cache panel keeps the first, the call the application made.
 */
function markResentCommand(): (span: Span, info: { cmdArgs: unknown }) => void {
  const sent = new WeakSet<object>();
  return (span, { cmdArgs }) => {
    if (typeof cmdArgs !== 'object' || cmdArgs === null) return;
    if (sent.has(cmdArgs)) span.setAttribute(RESENT_ATTRIBUTE, true);
    else sent.add(cmdArgs);
  };
}

/** Redis reads of one key: a null or empty answer is a miss. */
const CACHE_READS = new Set(['get', 'getex', 'getdel', 'hget', 'hgetall', 'json.get']);

function markCacheHit(span: Span, command: string, _args: unknown, response: unknown): void {
  if (!CACHE_READS.has(command.toLowerCase())) return;
  const empty =
    response === null ||
    response === undefined ||
    (typeof response === 'object' && Object.keys(response).length === 0);
  span.setAttribute(CACHE_HIT_ATTRIBUTE, !empty);
}

/**
 * Mongoose's instrumentation calls the driver outside the span it opens, which leaves the driver's
 * span beside it rather than inside: the same query would be listed twice. Its response handler,
 * through which every operation goes, runs here inside that span. Without the handler (another
 * version), the spans stay as they are.
 */
function mongooseInstrumentation(): Instrumentation {
  const instrumentation = new MongooseInstrumentation();
  const internals = instrumentation as unknown as Record<string, unknown>;
  const handle = internals['_handleResponse'];
  if (typeof handle === 'function') {
    internals['_handleResponse'] = function handleResponse(
      this: unknown,
      span: Span,
      ...rest: unknown[]
    ): unknown {
      return context.with(trace.setSpan(context.active(), span), () =>
        (handle as (...args: unknown[]) => unknown).call(this, span, ...rest),
      );
    };
  }
  return instrumentation;
}

/**
 * oracledb's instrumentation, with the values of each query as attributes (the database panel
 * shows them). It reads `traceHandler` on the module it is given: an ES module that imports
 * oracledb, a CommonJS package, gives it the namespace, which has it on `default` only.
 */
function oracleInstrumentation(): Instrumentation {
  const instrumentation = new OracleInstrumentation({ enhancedDatabaseReporting: true });
  for (const definition of definitionsOf(instrumentation)) {
    const patch = definition.patch;
    if (patch === undefined) continue;
    definition.patch = (moduleExports: unknown, version?: string) => {
      const namespace = moduleExports as {
        traceHandler?: unknown;
        default?: { traceHandler?: unknown };
      };
      const target =
        namespace?.traceHandler === undefined && namespace?.default?.traceHandler !== undefined
          ? namespace.default
          : moduleExports;
      patch(target, version);
      return moduleExports;
    };
  }
  return instrumentation;
}

/**
 * The module definitions an instrumentation hooks: its own, kept since it was built.
 * `getModuleDefinitions()` builds new ones each time, which changing would not reach.
 */
function definitionsOf(instrumentation: Instrumentation): InstrumentationModuleDefinition[] {
  const kept = (instrumentation as unknown as { _modules?: unknown })._modules;
  if (Array.isArray(kept)) return kept as InstrumentationModuleDefinition[];
  const built = (
    instrumentation as { getModuleDefinitions?: () => InstrumentationModuleDefinition[] }
  ).getModuleDefinitions?.();
  return built ?? [];
}
