import type { ActiveProfile, CodeLocation } from '@apiprofiler/core';
import { isProfileToken } from '@apiprofiler/core';
import type { Attributes, Context } from '@opentelemetry/api';
import { SpanKind, SpanStatusCode, trace } from '@opentelemetry/api';
import type { ReadableSpan, Span, SpanProcessor } from '@opentelemetry/sdk-trace';
import { callSite } from '../api.ts';
import { describeError } from '../exceptions.ts';
import type { Runtime } from '../runtime.ts';
import { BULLMQ_SCOPE } from './bullmq.ts';
import {
  CACHE_HIT_ATTRIBUTE,
  categoryOf,
  dbSystem,
  displayName,
  exceptionMessage,
  hrToMs,
  httpMethod,
  isConnection,
  kindOf,
  LINKED_LINK_ATTRIBUTE,
  LINKED_TOKEN_ATTRIBUTE,
  number,
  originOf,
  PARAMS_ATTRIBUTE,
  parentSpanId,
  RESENT_ATTRIBUTE,
  scopeName,
  takePendingQuery,
  text,
} from './spans.ts';

const HTTP_SCOPE = '@opentelemetry/instrumentation-http';
const GRAPHQL_SCOPE = '@opentelemetry/instrumentation-graphql';
const SWEEP_THRESHOLD = 10_000;
/** Messages sent whose profile a job may still link to. */
const MAX_PRODUCERS = 1000;

interface Entry {
  /** `null`: the span belongs to a request the profiler ignores. */
  readonly profile: ActiveProfile | null;
  readonly name: string;
  /** Start on the recorder's monotonic clock: OpenTelemetry's clocks drift from it. */
  readonly start: number;
  readonly origin?: CodeLocation;
  /** The span opened its profile and closes it when it ends. */
  readonly owns?: boolean;
  readonly parentId?: string;
  /** A query of the database panel. */
  readonly query?: boolean;
  /** The values of the query, from the call to its pool, when its span does not have them. */
  readonly params?: readonly unknown[];
  /**
   * A query span runs inside this one: an ORM's span over its driver's (Knex, Prisma on a driver
   * adapter). The same query is seen twice: the panel keeps the driver's, with its parameters.
   */
  wrapsQuery?: boolean;
  /** A span of a message broker's client: `consumer` processes a message, `internal` is its own work. */
  readonly broker?: 'consumer' | 'internal';
  /** A cache command the broker sends for itself (BullMQ's Redis scripts): not the application's. */
  readonly brokerTraffic?: true;
  open: boolean;
}

/**
 * Files every span in a profile: the http server span joins the request profile opened by the
 * diagnostics channel; consumer spans and spans with a remote parent open their own profile;
 * other spans join their parent's profile, or the current one.
 */
export class ProfileSpanProcessor implements SpanProcessor {
  readonly #runtime: Runtime;
  readonly #spans = new Map<string, Entry>();
  readonly #rooted = new WeakSet<ActiveProfile>();
  /** The profile of each message sent lately, by its span: the parent of a job's profile. */
  readonly #producers = new Map<string, string>();

  constructor(runtime: Runtime) {
    this.#runtime = runtime;
  }

  /** The profile of the active span, if any. */
  activeProfile(): ActiveProfile | undefined {
    const spanId = trace.getActiveSpan()?.spanContext().spanId;
    if (spanId === undefined) return undefined;
    return this.#spans.get(spanId)?.profile ?? undefined;
  }

  /** The profile a span of this process belongs to, if any. */
  profileOfSpan(spanId: string): ActiveProfile | undefined {
    return this.#spans.get(spanId)?.profile ?? undefined;
  }

  /** Names of the open spans of a profile. */
  openSpans(profile: ActiveProfile): string[] {
    const names: string[] = [];
    for (const entry of this.#spans.values()) {
      if (entry.open && entry.profile === profile) names.push(entry.name);
    }
    return names;
  }

  onStart(span: Span, parentContext: Context): void {
    const started = performance.now();
    try {
      const spanId = span.spanContext().spanId;
      const profile = this.#profileFor(span);
      if (profile === undefined) return;
      const parentId = parentSpanId(span);
      const query = profile.profile !== null && categoryOf(span) === 'db' && !isConnection(span);
      const pending = query ? takePendingQuery(parentContext) : undefined;
      // A connection's span has no line to give: walking the stack for it is time lost.
      let origin =
        profile.profile !== null && dbSystem(span.attributes) !== undefined && !isConnection(span)
          ? (originOf(span.attributes) ?? pending?.origin ?? callSite(this.#runtime, this.onStart))
          : undefined;
      if (query) {
        const outer = this.#outerQuery(parentId);
        if (outer !== undefined) {
          outer.wrapsQuery = true;
          // The driver runs after an await: the ORM's span knows where the application called.
          origin ??= outer.origin;
        }
      }
      const broker = brokerOf(span);
      const brokerTraffic =
        profile.profile !== null && categoryOf(span) === 'cache' && this.#withinBroker(parentId);
      if (span.kind === SpanKind.PRODUCER && profile.profile !== null) {
        // The profile of a job links to the request that queued it, closed by then.
        this.#producers.set(spanId, profile.profile.token);
        if (this.#producers.size > MAX_PRODUCERS) {
          const [oldest] = this.#producers.keys();
          if (oldest !== undefined) this.#producers.delete(oldest);
        }
      }
      const entry: Entry = {
        profile: profile.profile,
        name: span.name,
        start: this.#runtime.recorder.now(),
        open: true,
        ...(profile.owns ? { owns: true } : {}),
        ...(parentId === undefined ? {} : { parentId }),
        ...(query ? { query: true } : {}),
        ...(pending?.params === undefined ? {} : { params: pending.params }),
        ...(broker === undefined ? {} : { broker }),
        ...(brokerTraffic ? { brokerTraffic: true } : {}),
        ...originEntry(origin),
      };
      this.#spans.set(spanId, entry);
      entry.profile?.spanStarted();
      entry.profile?.addProfilerTime(performance.now() - started);
      if (this.#spans.size > SWEEP_THRESHOLD) this.#sweep();
    } catch (error) {
      this.#runtime.reportError(error);
    }
  }

  onEnd(span: ReadableSpan): void {
    const started = performance.now();
    const spanId = span.spanContext().spanId;
    const entry = this.#spans.get(spanId);
    if (entry === undefined) return;
    entry.open = false;
    const profile = entry.profile;
    if (profile === null) {
      this.#spans.delete(spanId);
      return;
    }
    try {
      this.#record(profile, span, entry);
      const custom = this.#runtime.custom;
      if (custom.listensToSpans) {
        custom.spanEnded(
          profile,
          {
            name: span.name,
            kind: kindOf(span),
            scope: scopeName(span),
            attributes: span.attributes,
            durationMs: hrToMs(span.duration),
            failed: span.status.code === SpanStatusCode.ERROR,
          },
          (error) => this.#runtime.reportError(error),
        );
      }
    } catch (error) {
      this.#runtime.reportError(error);
    } finally {
      profile.addProfilerTime(performance.now() - started);
      if (entry.owns === true) profile.end(entry.start + hrToMs(span.duration));
      profile.spanEnded();
      if (profile.state === 'closed') this.#forget(profile);
    }
  }

  async forceFlush(): Promise<void> {}

  async shutdown(): Promise<void> {
    this.#spans.clear();
  }

  #profileFor(span: Span): { profile: ActiveProfile | null; owns: boolean } | undefined {
    const runtime = this.#runtime;
    const parent = span.parentSpanContext;
    const parentId = parentSpanId(span);
    const parentEntry = parentId === undefined ? undefined : this.#spans.get(parentId);
    const traceId = span.spanContext().traceId;

    if (span.kind === SpanKind.SERVER && scopeName(span) === HTTP_SCOPE) {
      // The diagnostics channel opened the request profile and made it current.
      const candidate = runtime.context.getStore();
      if (candidate === undefined || !candidate.isOpen || this.#rooted.has(candidate)) {
        return { profile: null, owns: false };
      }
      this.#rooted.add(candidate);
      candidate.traceId = traceId;
      // A request of this same process (a sub-request) has a parent span we know.
      if (parentEntry?.profile != null) candidate.parentToken = parentEntry.profile.token;
      return { profile: candidate, owns: false };
    }

    if (
      span.kind === SpanKind.SERVER ||
      span.kind === SpanKind.CONSUMER ||
      parent?.isRemote === true
    ) {
      const profile = runtime.recorder.open({
        type: span.kind === SpanKind.CONSUMER ? 'job' : 'request',
        name: profileName(span),
        traceId,
        parentToken:
          parentEntry?.profile?.token ??
          (parentId === undefined ? undefined : this.#producers.get(parentId)) ??
          null,
      });
      this.#rooted.add(profile);
      return { profile, owns: true };
    }

    if (parentEntry !== undefined) {
      if (parentEntry.profile === null) return { profile: null, owns: false };
      if (parentEntry.profile.state !== 'closed')
        return { profile: parentEntry.profile, owns: false };
    }
    const current = runtime.context.getStore() ?? runtime.commandProfile;
    if (current !== undefined && current.state !== 'closed')
      return { profile: current, owns: false };
    return undefined;
  }

  #record(profile: ActiveProfile, span: ReadableSpan, entry: Entry): void {
    const startTime = entry.start;
    const durationMs = hrToMs(span.duration);
    const attributes = span.attributes;
    const parentId = parentSpanId(span) ?? null;
    const failed = span.status.code === SpanStatusCode.ERROR;
    const error = failed ? (span.status.message ?? exceptionMessage(span)) : exceptionMessage(span);
    const category = categoryOf(span);

    profile.addSpan({
      id: span.spanContext().spanId,
      parentId:
        parentId !== null && this.#spans.get(parentId)?.profile === profile ? parentId : null,
      name: displayName(span, profile.route),
      kind: kindOf(span),
      category,
      startTime,
      durationMs,
      status: failed ? 'error' : span.status.code === SpanStatusCode.OK ? 'ok' : 'unset',
      attributes,
    });

    if (scopeName(span) === GRAPHQL_SCOPE) this.#recordGraphql(profile, span, entry, error);

    if (category === 'db' && entry.query === true && entry.wrapsQuery !== true) {
      const statement = text(attributes, 'db.query.text', 'db.statement') ?? span.name;
      const values =
        attributes['db.postgresql.values'] ??
        jsonArray(attributes[PARAMS_ATTRIBUTE]) ??
        queryParameters(attributes) ??
        entry.params;
      const operation = text(attributes, 'db.operation.name', 'db.operation');
      const database = text(attributes, 'db.namespace', 'db.name');
      const rows = number(attributes, 'db.response.returned_rows');
      profile.addQuery({
        system: dbSystem(attributes) ?? 'unknown',
        statement,
        ...(Array.isArray(values) ? { params: values } : {}),
        ...(operation === undefined ? {} : { operation }),
        ...(database === undefined ? {} : { database }),
        startTime,
        durationMs,
        spanId: span.spanContext().spanId,
        ...(failed && error !== undefined ? { error } : {}),
        ...(rows === undefined ? {} : { rows }),
        ...(entry.origin === undefined ? {} : { origin: entry.origin }),
      });
    } else if (category === 'http-client') {
      const status = number(attributes, 'http.response.status_code', 'http.status_code');
      const linkedToken = text(attributes, LINKED_TOKEN_ATTRIBUTE);
      const linkedLink = text(attributes, LINKED_LINK_ATTRIBUTE);
      profile.addHttpCall({
        method: httpMethod(attributes) ?? 'GET',
        url: text(attributes, 'url.full', 'http.url') ?? span.name,
        ...(status === undefined ? {} : { status }),
        startTime,
        durationMs,
        spanId: span.spanContext().spanId,
        ...(failed && error !== undefined ? { error } : {}),
        ...(linkedToken !== undefined && isProfileToken(linkedToken)
          ? { profileToken: linkedToken }
          : {}),
        ...(linkedLink === undefined ? {} : { profileLink: linkedLink }),
      });
    } else if (
      category === 'cache' &&
      attributes[RESENT_ATTRIBUTE] !== true &&
      entry.brokerTraffic !== true
    ) {
      const hit = attributes[CACHE_HIT_ATTRIBUTE];
      const statement = text(attributes, 'db.query.text', 'db.statement');
      profile.addCacheCall({
        system: dbSystem(attributes) ?? 'cache',
        operation:
          text(attributes, 'db.operation.name', 'db.operation') ??
          statement?.split(' ')[0] ??
          span.name,
        ...(statement === undefined ? {} : { statement }),
        startTime,
        durationMs,
        spanId: span.spanContext().spanId,
        ...(failed && error !== undefined ? { error } : {}),
        ...(typeof hit === 'boolean' ? { hit } : {}),
        ...(entry.origin === undefined ? {} : { origin: entry.origin }),
      });
    } else if (text(attributes, SOCKET_IO_EVENT) !== undefined) {
      const rooms = attributes['messaging.socket.io.rooms'];
      const namespace = text(attributes, 'messaging.socket.io.namespace', 'messaging.destination');
      profile.addRealtimeEvent({
        direction: span.kind === SpanKind.CONSUMER ? 'in' : 'out',
        system: text(attributes, 'messaging.system') ?? 'socket.io',
        event: text(attributes, SOCKET_IO_EVENT) ?? span.name,
        ...(namespace === undefined ? {} : { namespace }),
        ...(Array.isArray(rooms) && rooms.length > 0 ? { rooms: rooms.map(String) } : {}),
        startTime,
        durationMs,
        ...(failed && error !== undefined ? { error } : {}),
      });
    } else if (category === 'queue' && span.kind !== SpanKind.CONSUMER) {
      // amqplib publishes to an exchange; the default one is empty, and the routing key names the queue.
      const destination =
        text(attributes, 'messaging.destination.name', 'messaging.destination') ??
        text(
          attributes,
          'messaging.rabbitmq.destination.routing_key',
          'messaging.rabbitmq.routing_key',
        );
      profile.addMessage({
        system: text(attributes, 'messaging.system') ?? 'queue',
        operation:
          text(
            attributes,
            'messaging.operation.type',
            'messaging.operation.name',
            'messaging.operation',
          ) ?? 'send',
        ...(destination === undefined ? {} : { destination }),
        startTime,
        durationMs,
        spanId: span.spanContext().spanId,
        ...(failed && error !== undefined ? { error } : {}),
      });
    } else if (category === 'request') {
      const route = text(attributes, 'http.route');
      if (route !== undefined && profile.route === undefined) profile.setRoute(route);
    }

    for (const event of span.events) {
      if (event.name !== 'exception' || event.attributes === undefined) continue;
      const error = new Error(text(event.attributes, 'exception.message') ?? 'Exception');
      error.name = text(event.attributes, 'exception.type') ?? 'Error';
      error.stack = text(event.attributes, 'exception.stacktrace') ?? '';
      profile.addException({
        ...describeError(error, (file) => this.#runtime.isProfilerFile(file)),
        source: 'span',
        time: entry.start + hrToMs(event.time) - hrToMs(span.startTime),
      });
    }
  }

  /** Operations and resolvers of GraphQL.js 14 to 16, from OpenTelemetry's instrumentation. */
  #recordGraphql(
    profile: ActiveProfile,
    span: ReadableSpan,
    entry: Entry,
    error: string | undefined,
  ): void {
    const attributes = span.attributes;
    const durationMs = hrToMs(span.duration);
    const failed = span.status.code === SpanStatusCode.ERROR;
    const type = text(attributes, 'graphql.operation.type');
    const path = text(attributes, 'graphql.field.path');
    if (type !== undefined) {
      const name = text(attributes, 'graphql.operation.name');
      const document = text(attributes, 'graphql.source');
      profile.addGraphqlOperation({
        type,
        ...(name === undefined ? {} : { name }),
        ...(document === undefined ? {} : { document }),
        startTime: entry.start,
        durationMs,
        errors: failed && error !== undefined ? [error] : [],
      });
    } else if (path !== undefined) {
      const returnType = text(attributes, 'graphql.field.type');
      profile.addGraphqlResolver({
        field: `${text(attributes, 'graphql.parent.name') ?? '?'}.${text(attributes, 'graphql.field.name') ?? path.split('.').at(-1)}`,
        path,
        ...(returnType === undefined ? {} : { returnType }),
        startTime: entry.start,
        durationMs,
        ...(failed && error !== undefined ? { error } : {}),
      });
    }
  }

  /** The nearest query span above a span of this process, if any. */
  /**
   * The span runs inside a broker's own work (BullMQ adding a job, completing one), not inside
   * the code that processes a message: the nearest broker span above it is not a consumer's.
   */
  #withinBroker(parentId: string | undefined): boolean {
    let id = parentId;
    for (let depth = 0; id !== undefined && depth < 32; depth++) {
      const entry = this.#spans.get(id);
      if (entry === undefined) return false;
      if (entry.broker !== undefined) return entry.broker === 'internal';
      id = entry.parentId;
    }
    return false;
  }

  #outerQuery(parentId: string | undefined): Entry | undefined {
    let id = parentId;
    for (let depth = 0; id !== undefined && depth < 32; depth++) {
      const entry = this.#spans.get(id);
      if (entry === undefined) return undefined;
      if (entry.query === true) return entry;
      id = entry.parentId;
    }
    return undefined;
  }

  #forget(profile: ActiveProfile): void {
    for (const [spanId, entry] of this.#spans) {
      if (entry.profile === profile && !entry.open) this.#spans.delete(spanId);
    }
  }

  #sweep(): void {
    for (const [spanId, entry] of this.#spans) {
      if (entry.profile === null ? !entry.open : entry.profile.state === 'closed')
        this.#spans.delete(spanId);
    }
  }
}

const SOCKET_IO_EVENT = 'messaging.socket.io.event_name';

/** The name of a profile a span opens: a Socket.IO event is named after it. */
function profileName(span: Span): string {
  const event = text(span.attributes, SOCKET_IO_EVENT);
  if (event === undefined) return span.name;
  const namespace = text(span.attributes, 'messaging.destination');
  return `socket.io ${event}${namespace === undefined || namespace === '/' ? '' : ` ${namespace}`}`;
}

/** A span of a message broker's client: a consumer's, or the broker's own work (BullMQ's). */
function brokerOf(span: Span): Entry['broker'] {
  if (span.kind === SpanKind.CONSUMER && text(span.attributes, 'messaging.system') !== undefined)
    return 'consumer';
  if (scopeName(span) === BULLMQ_SCOPE)
    return span.kind === SpanKind.CONSUMER ? 'consumer' : 'internal';
  return undefined;
}

/**
 * The values of a query as OpenTelemetry's conventions name them, one attribute each:
 * `db.query.parameter.<key>` (`db.operation.parameter.<key>` before, as oracledb's instrumentation
 * writes them). Keys 0, 1… make a list; names, one object, as the driver took them.
 */
function queryParameters(attributes: Attributes): unknown[] | undefined {
  const named: Record<string, unknown> = {};
  const positional: unknown[] = [];
  let found = false;
  for (const [key, value] of Object.entries(attributes)) {
    const match = /^db\.(?:query|operation)\.parameter\.(.+)$/.exec(key);
    if (match === null || match[1] === 'max_rows') continue;
    found = true;
    const name = match[1] as string;
    if (/^\d+$/.test(name)) positional[Number(name)] = value;
    else named[name] = value;
  }
  if (!found) return undefined;
  return Object.keys(named).length > 0 ? [...positional.filter(() => true), named] : positional;
}

/** An array written as JSON in an attribute, or undefined. */
function jsonArray(value: unknown): unknown[] | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function originEntry(origin: CodeLocation | undefined): { origin?: CodeLocation } {
  return origin === undefined ? {} : { origin };
}
