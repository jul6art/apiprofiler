import { tracingChannel } from 'node:diagnostics_channel';
import type { ActiveProfile } from '@apiprofiler/core';
import type { Runtime } from './runtime.ts';

/** What `graphql:execute` publishes (GraphQL.js 17), the parts read here. */
interface ExecuteMessage {
  readonly operationName?: string | undefined;
  readonly operationType?: string | undefined;
  readonly document?: { readonly loc?: { readonly source?: { readonly body?: string } } };
  readonly result?: unknown;
  readonly error?: unknown;
}

/** What `graphql:resolve` publishes. */
interface ResolveMessage {
  readonly fieldName: string;
  readonly parentType: string;
  readonly fieldType: string;
  readonly fieldPath: string;
  readonly isDefaultResolver: boolean;
  readonly result?: unknown;
  readonly error?: unknown;
}

interface Started {
  readonly profile: ActiveProfile;
  readonly start: number;
}

/**
 * Records the operations and resolvers of GraphQL.js 17, which publishes them on tracing channels
 * of its own: no instrumentation and no preload needed. Earlier versions are seen through the
 * OpenTelemetry instrumentation of the preload. Default resolvers, which read a property, are left
 * out. Returns the function that stops it.
 */
export function watchGraphql(runtime: Runtime): () => void {
  const started = new WeakMap<object, Started>();
  const begin = (message: object): void => {
    const profile = runtime.currentProfile();
    if (profile !== undefined) started.set(message, { profile, start: runtime.recorder.now() });
  };
  // A synchronous call ends with its result set, even to undefined; an asynchronous one ends
  // without it, then again once settled.
  const settled = (message: object): boolean => 'result' in message || 'error' in message;
  const take = (message: object): Started | undefined => {
    const entry = started.get(message);
    if (entry !== undefined) started.delete(message);
    return entry;
  };

  const recordExecute = (message: ExecuteMessage): void => {
    const entry = take(message);
    if (entry === undefined) return;
    try {
      const body = message.document?.loc?.source?.body;
      entry.profile.addGraphqlOperation({
        type: message.operationType ?? 'query',
        ...(message.operationName === undefined ? {} : { name: message.operationName }),
        ...(body === undefined ? {} : { document: maskValues(body) }),
        startTime: entry.start,
        durationMs: runtime.recorder.now() - entry.start,
        errors: [
          ...(message.error === undefined ? [] : [messageOf(message.error)]),
          ...resultErrors(message.result),
        ],
      });
    } catch (error) {
      runtime.reportError(error);
    }
  };
  const recordResolve = (message: ResolveMessage): void => {
    const entry = take(message);
    if (entry === undefined) return;
    try {
      entry.profile.addGraphqlResolver({
        field: `${message.parentType}.${message.fieldName}`,
        path: message.fieldPath,
        returnType: message.fieldType,
        startTime: entry.start,
        durationMs: runtime.recorder.now() - entry.start,
        ...(message.error === undefined ? {} : { error: messageOf(message.error) }),
      });
    } catch (error) {
      runtime.reportError(error);
    }
  };

  const execute = tracingChannel<unknown, ExecuteMessage>('graphql:execute');
  const resolve = tracingChannel<unknown, ResolveMessage>('graphql:resolve');
  const executeHandlers = {
    start: (message: ExecuteMessage) => begin(message),
    end: (message: ExecuteMessage) => {
      if (settled(message)) recordExecute(message);
    },
    asyncStart: () => {},
    asyncEnd: (message: ExecuteMessage) => recordExecute(message),
    error: () => {},
  };
  const resolveHandlers = {
    start: (message: ResolveMessage) => {
      if (!message.isDefaultResolver) begin(message);
    },
    end: (message: ResolveMessage) => {
      if (settled(message)) recordResolve(message);
    },
    asyncStart: () => {},
    asyncEnd: (message: ResolveMessage) => recordResolve(message),
    error: () => {},
  };
  execute.subscribe(executeHandlers);
  resolve.subscribe(resolveHandlers);
  return () => {
    execute.unsubscribe(executeHandlers);
    resolve.unsubscribe(resolveHandlers);
  };
}

/** A GraphQL document with its string values masked, as OpenTelemetry's instrumentation does. */
export function maskValues(document: string): string {
  return document.replace(/"""[\s\S]*?"""|"(?:[^"\\\n]|\\.)*"/g, '"*"');
}

function resultErrors(result: unknown): string[] {
  const errors = (result as { errors?: unknown } | null | undefined)?.errors;
  return Array.isArray(errors) ? errors.map(messageOf) : [];
}

function messageOf(error: unknown): string {
  return error instanceof Error
    ? error.message
    : String((error as { message?: unknown })?.message ?? error);
}
