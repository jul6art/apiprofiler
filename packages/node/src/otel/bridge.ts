import type { IncomingMessage } from 'node:http';
import { context, propagation, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import type { Instrumentation } from '@opentelemetry/instrumentation';
import { registerInstrumentations } from '@opentelemetry/instrumentation';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { MongoDBInstrumentation } from '@opentelemetry/instrumentation-mongodb';
import { MySQL2Instrumentation } from '@opentelemetry/instrumentation-mysql2';
import { PgInstrumentation } from '@opentelemetry/instrumentation-pg';
import { UndiciInstrumentation } from '@opentelemetry/instrumentation-undici';
import { TracerProvider } from '@opentelemetry/sdk-trace';
import { isIgnored } from '../options.ts';
import type { Runtime } from '../runtime.ts';
import { ProfileSpanProcessor } from './processor.ts';
import { LINKED_LINK_ATTRIBUTE, LINKED_TOKEN_ATTRIBUTE, rawHeader } from './spans.ts';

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

  runtime.spans = {
    activeProfile: () => processor.activeProfile(),
    activeSpanId: () => trace.getActiveSpan()?.spanContext().spanId,
    openSpans: (profile) => processor.openSpans(profile),
  };
  runtime.modes.add('opentelemetry');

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
