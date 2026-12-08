import type { IncomingMessage } from 'node:http';
import fastifyOtel from '@fastify/otel';
import type { Span } from '@opentelemetry/api';
import { context, logs, propagation, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import type { Instrumentation } from '@opentelemetry/instrumentation';
import { registerInstrumentations } from '@opentelemetry/instrumentation';
import { AmqplibInstrumentation } from '@opentelemetry/instrumentation-amqplib';
import { BunyanInstrumentation } from '@opentelemetry/instrumentation-bunyan';
import { ExpressInstrumentation } from '@opentelemetry/instrumentation-express';
import { GraphQLInstrumentation } from '@opentelemetry/instrumentation-graphql';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { IORedisInstrumentation } from '@opentelemetry/instrumentation-ioredis';
import { KafkaJsInstrumentation } from '@opentelemetry/instrumentation-kafkajs';
import { MongoDBInstrumentation } from '@opentelemetry/instrumentation-mongodb';
import { MySQL2Instrumentation } from '@opentelemetry/instrumentation-mysql2';
import { NestInstrumentation } from '@opentelemetry/instrumentation-nestjs-core';
import { PgInstrumentation } from '@opentelemetry/instrumentation-pg';
import { PinoInstrumentation } from '@opentelemetry/instrumentation-pino';
import { RedisInstrumentation } from '@opentelemetry/instrumentation-redis';
import { UndiciInstrumentation } from '@opentelemetry/instrumentation-undici';
import { WinstonInstrumentation } from '@opentelemetry/instrumentation-winston';
import { LoggerProvider } from '@opentelemetry/sdk-logs';
import { TracerProvider } from '@opentelemetry/sdk-trace';
import { isIgnored } from '../options.ts';
import type { Runtime } from '../runtime.ts';
import { useProcessor, warnOnForeignProvider } from './attach.ts';
import { ProfileLogProcessor } from './logs.ts';
import { NodemailerInstrumentation } from './nodemailer.ts';
import { ProfileSpanProcessor } from './processor.ts';
import {
  LINKED_LINK_ATTRIBUTE,
  LINKED_TOKEN_ATTRIBUTE,
  RESENT_ATTRIBUTE,
  rawHeader,
} from './spans.ts';

/**
 * Registers the tracer provider, the context manager, the propagator and the instrumentations.
 * Returns `false`, and changes nothing, when the application already registered a provider.
 */
export function installBridge(runtime: Runtime): boolean {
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

  registerInstrumentations({
    tracerProvider: provider,
    instrumentations: instrumentations(runtime),
  });
  return true;
}

function instrumentations(runtime: Runtime): Instrumentation[] {
  return [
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
    new UndiciInstrumentation({
      responseHook: (span, { response }) => {
        linkProfile(
          span,
          rawHeader(response.headers, 'x-debug-token'),
          rawHeader(response.headers, 'x-debug-token-link'),
        );
      },
    }),
    new PgInstrumentation({ enhancedDatabaseReporting: true }),
    new MySQL2Instrumentation(),
    new MongoDBInstrumentation(),
    // Cache stores and message brokers: the cache and messages panels.
    // GraphQL.js 14 to 16; version 17 publishes on tracing channels, read without the preload.
    new GraphQLInstrumentation({ ignoreTrivialResolveSpans: true, mergeItems: false }),
    new IORedisInstrumentation({ requestHook: markResentCommand() }),
    new RedisInstrumentation(),
    new AmqplibInstrumentation(),
    new KafkaJsInstrumentation(),
    new NodemailerInstrumentation(runtime),
    // The lifecycle of a request, in the timeline: middlewares and handlers, hooks, guards.
    new ExpressInstrumentation(),
    new NestInstrumentation(),
    new fastifyOtel.FastifyOtelInstrumentation({
      registerOnInitialization: true,
      ignorePaths: (request: { url: string }) =>
        request.url === runtime.options.path || request.url.startsWith(`${runtime.options.path}/`),
    }) as unknown as Instrumentation,
    // Records go to the profile; correlation is off, so the application's own log output is
    // written exactly as before.
    new PinoInstrumentation({ disableLogCorrelation: true }),
    new WinstonInstrumentation({ disableLogCorrelation: true }),
    new BunyanInstrumentation({ disableLogCorrelation: true }),
  ];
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
