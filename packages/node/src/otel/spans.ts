import type { CodeLocation, SpanCategory, SpanKind } from '@apiprofiler/core';
import type { Attributes, Context, HrTime } from '@opentelemetry/api';
import { createContextKey } from '@opentelemetry/api';
import type { ReadableSpan } from '@opentelemetry/sdk-trace';
import { CATEGORY_ATTRIBUTE } from '../api.ts';

/** Attribute holding the token of the profile of a called service. */
export const LINKED_TOKEN_ATTRIBUTE = 'apiprofiler.linked_token';
export const LINKED_LINK_ATTRIBUTE = 'apiprofiler.linked_link';
/** On a command a client sends again (ioredis' offline queue, a retry): the first span is the call. */
export const RESENT_ATTRIBUTE = 'apiprofiler.resent';
/** The parameters of a query, as a JSON array, from a driver that names none (SQLite). */
export const PARAMS_ATTRIBUTE = 'apiprofiler.db.params';
/**
 * Where the application ran a query, from an instrumentation that knows it better than the stack
 * of the span's start: postgres.js builds a query in the application's code and runs it later.
 */
const ORIGIN_FILE = 'apiprofiler.origin.file';
const ORIGIN_LINE = 'apiprofiler.origin.line';
const ORIGIN_COLUMN = 'apiprofiler.origin.column';
const ORIGIN_FUNCTION = 'apiprofiler.origin.function';

export function originAttributes(origin: CodeLocation): Attributes {
  return {
    [ORIGIN_FILE]: origin.file,
    [ORIGIN_LINE]: origin.line,
    ...(origin.column === undefined ? {} : { [ORIGIN_COLUMN]: origin.column }),
    ...(origin.function === undefined ? {} : { [ORIGIN_FUNCTION]: origin.function }),
  };
}

/** The origin an instrumentation put on a span, if any. */
export function originOf(attributes: Attributes): CodeLocation | undefined {
  const file = text(attributes, ORIGIN_FILE);
  const line = number(attributes, ORIGIN_LINE);
  if (file === undefined || line === undefined) return undefined;
  const column = number(attributes, ORIGIN_COLUMN);
  const name = text(attributes, ORIGIN_FUNCTION);
  return {
    file,
    line,
    ...(column === undefined ? {} : { column }),
    ...(name === undefined ? {} : { function: name }),
  };
}

/**
 * Where the application called a pool, and with which values, for the query the pool runs later
 * on a connection it waits for: the span of that query starts outside the application's stack.
 * Taken by the first query span started under it.
 */
export interface PendingQuery {
  readonly origin?: CodeLocation;
  readonly params?: readonly unknown[];
  taken?: boolean;
}

const PENDING_QUERY = createContextKey('apiprofiler.pending-query');

export function withPendingQuery(parent: Context, pending: PendingQuery): Context {
  return parent.setValue(PENDING_QUERY, pending);
}

/** The pending query of a context, once: the next query span of the context does not take it. */
export function takePendingQuery(parent: Context): PendingQuery | undefined {
  const pending = parent.getValue(PENDING_QUERY) as PendingQuery | undefined;
  if (pending === undefined || pending.taken === true) return undefined;
  pending.taken = true;
  return pending;
}

/** On the read of a cache key: whether it was found. */
export const CACHE_HIT_ATTRIBUTE = 'apiprofiler.cache.hit';

const KINDS: readonly SpanKind[] = ['internal', 'server', 'client', 'producer', 'consumer'];
const CACHE_SYSTEMS = new Set(['redis', 'memcached', 'valkey']);
const MIDDLEWARE_SCOPES = /express|fastify|nestjs|koa|hono|connect|restify|router/i;

export function hrToMs(time: HrTime): number {
  return time[0] * 1000 + time[1] / 1e6;
}

export function kindOf(span: Pick<ReadableSpan, 'kind'>): SpanKind {
  return KINDS[span.kind] ?? 'internal';
}

export function text(attributes: Attributes, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const value = attributes[key];
    if (typeof value === 'string' && value !== '') return value;
  }
  return undefined;
}

export function number(attributes: Attributes, ...keys: string[]): number | undefined {
  for (const key of keys) {
    const value = attributes[key];
    if (typeof value === 'number') return value;
    if (typeof value === 'string' && value !== '' && !Number.isNaN(Number(value)))
      return Number(value);
  }
  return undefined;
}

export function dbSystem(attributes: Attributes): string | undefined {
  return text(attributes, 'db.system.name', 'db.system');
}

export function httpMethod(attributes: Attributes): string | undefined {
  return text(attributes, 'http.request.method', 'http.method');
}

export function categoryOf(
  span: Pick<ReadableSpan, 'kind' | 'attributes' | 'instrumentationScope'>,
): SpanCategory {
  const attributes = span.attributes;
  const explicit = text(attributes, CATEGORY_ATTRIBUTE);
  if (explicit === 'section' || explicit === 'middleware') return explicit;
  const kind = kindOf(span);
  if (kind === 'server') return 'request';
  const system = dbSystem(attributes);
  if (system !== undefined) return CACHE_SYSTEMS.has(system.toLowerCase()) ? 'cache' : 'db';
  if (kind === 'client' && httpMethod(attributes) !== undefined) return 'http-client';
  if (text(attributes, 'messaging.system') !== undefined) return 'queue';
  if (MIDDLEWARE_SCOPES.test(scopeName(span))) return 'middleware';
  return 'other';
}

/**
 * A database span that takes, opens or gives back a connection rather than runs a query
 * (`pg-pool.connect`, `pg.connect`, oracledb's `Pool.getConnection` and `Connection.close`): no
 * statement, and a name that says so. It is database time in the timeline, not a query of the
 * database panel.
 */
export function isConnection(span: Pick<ReadableSpan, 'name' | 'attributes'>): boolean {
  return (
    text(span.attributes, 'db.query.text', 'db.statement') === undefined &&
    /(?:^|[.\s])(?:connect|getConnection|createPool|close|release)$/i.test(span.name)
  );
}

/** The message of the first exception event of a span. */
export function exceptionMessage(span: Pick<ReadableSpan, 'events'>): string | undefined {
  const event = span.events.find((candidate) => candidate.name === 'exception');
  if (event?.attributes === undefined) return undefined;
  const type = text(event.attributes, 'exception.type');
  const message = text(event.attributes, 'exception.message');
  if (message === undefined) return type;
  return type === undefined ? message : `${type}: ${message}`;
}

/** Reads one header of a list of raw header lines (undici's `Buffer[]`, name then value). */
export function rawHeader(headers: readonly (Buffer | string)[], name: string): string | undefined {
  for (let index = 0; index + 1 < headers.length; index += 2) {
    if (String(headers[index]).toLowerCase() === name) return String(headers[index + 1]);
  }
  return undefined;
}

/**
 * A readable name for the timeline: HTTP spans are named after their method only, so the
 * route or the called host is added.
 */
export function displayName(
  span: Pick<ReadableSpan, 'kind' | 'attributes' | 'name'>,
  route: string | undefined,
): string {
  const statement =
    dbSystem(span.attributes) === undefined
      ? undefined
      : text(span.attributes, 'db.query.text', 'db.statement');
  if (statement !== undefined) {
    // Most statements are one line already: the replacement runs only for the others.
    const line = /\s\s|[\t\n\r]/.test(statement)
      ? statement.replace(/\s+/g, ' ').trim()
      : statement.trim();
    return line.length > 120 ? `${line.slice(0, 119)}…` : line;
  }
  const method = httpMethod(span.attributes);
  if (method === undefined) return span.name;
  const kind = kindOf(span);
  if (kind === 'server') {
    const target =
      text(span.attributes, 'http.route') ?? route ?? text(span.attributes, 'url.path');
    return target === undefined ? span.name : `${method} ${target}`;
  }
  if (kind === 'client') {
    const url = text(span.attributes, 'url.full', 'http.url');
    if (url === undefined) return span.name;
    try {
      const parsed = new URL(url);
      return `${method} ${parsed.host}${parsed.pathname}`;
    } catch {
      return span.name;
    }
  }
  return span.name;
}

/** The instrumentation scope of a span; SDK 1.x called it the instrumentation library. */
export function scopeName(span: Pick<ReadableSpan, 'instrumentationScope'>): string {
  const legacy = span as { instrumentationLibrary?: { name?: string } };
  return span.instrumentationScope?.name ?? legacy.instrumentationLibrary?.name ?? '';
}

/** The parent span id; SDK 1.x kept it in parentSpanId. */
export function parentSpanId(span: Pick<ReadableSpan, 'parentSpanContext'>): string | undefined {
  return span.parentSpanContext?.spanId ?? (span as { parentSpanId?: string }).parentSpanId;
}
