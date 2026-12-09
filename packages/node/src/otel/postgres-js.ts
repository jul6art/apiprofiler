import type { CodeLocation } from '@apiprofiler/core';
import type { Attributes, Span } from '@opentelemetry/api';
import { SpanKind, SpanStatusCode, trace } from '@opentelemetry/api';
import type {
  InstrumentationConfig,
  InstrumentationModuleDefinition,
} from '@opentelemetry/instrumentation';
import {
  InstrumentationBase,
  InstrumentationNodeModuleDefinition,
  InstrumentationNodeModuleFile,
} from '@opentelemetry/instrumentation';
import { callSite } from '../api.ts';
import { getRuntime } from '../runtime.ts';
import { originAttributes, PARAMS_ATTRIBUTE } from './spans.ts';

/** The parts of a postgres.js query this instrumentation reads, in versions 3 and 4. */
interface Query {
  executed?: boolean;
  resolve(result: unknown): unknown;
  reject(error: unknown): unknown;
  /** Version 3, once built. */
  readonly string?: unknown;
  /** Version 4: builds the query. */
  readonly text?: unknown;
  readonly parameters?: unknown;
  readonly handler?: { readonly options?: { readonly database?: unknown } };
}
type Prototype = Record<string, unknown>;

const TRACER = '@apiprofiler/instrumentation-postgres-js';
const WATCHED = Symbol('apiprofiler.watched');
const VERSIONS = ['>=3.0.0 <5'];
/** Where the application built each query: it runs later, after an await, out of its stack. */
const origins = new WeakMap<object, CodeLocation>();

/** The parts of postgres.js' `sql` that the profiler uses, in versions 3 and 4. */
interface Sql {
  begin(mode: string, scope: (transaction: Sql) => Promise<unknown>): Promise<unknown>;
  unsafe(statement: string, params?: readonly unknown[]): Promise<Record<string, unknown>[]>;
}
/** The `sql` the application made last, for EXPLAIN and the migrations panel. */
let latestSql: WeakRef<Sql> | undefined;

/** Thrown to leave a transaction rolled back, with what it read. */
class RolledBack {
  readonly rows: readonly Record<string, unknown>[];
  constructor(rows: readonly Record<string, unknown>[]) {
    this.rows = rows;
  }
}

/** The application made a postgres.js `sql`: the profiler can read its database. */
export function hasPostgresJs(): boolean {
  return latestSql?.deref() !== undefined;
}

/**
 * A statement run with its values in a read-only transaction of the application's `sql`, on one
 * of its connections, and rolled back.
 */
export async function queryPostgresJs(
  statement: string,
  params: readonly unknown[] = [],
): Promise<readonly Record<string, unknown>[]> {
  const sql = latestSql?.deref();
  if (sql === undefined) throw new Error('No postgres.js connection was used yet.');
  try {
    await sql.begin('read only', async (transaction) => {
      throw new RolledBack([...(await transaction.unsafe(statement, params))]);
    });
  } catch (outcome) {
    if (outcome instanceof RolledBack) return outcome.rows;
    throw outcome;
  }
  return [];
}

/**
 * Records the queries of postgres.js (`sql\`…\``, which Drizzle uses) in the database panel.
 * Version 3 publishes nothing, version 4 only on channels that do not know where the application
 * asked: the class of its queries is wrapped. A query is built where the application calls `sql`
 * and runs when it is awaited, in a later microtask: the line is taken when it is built, the
 * span opens when it runs and closes when it settles.
 */
export class PostgresJsInstrumentation extends InstrumentationBase<InstrumentationConfig> {
  constructor() {
    super(TRACER, '0.0.0', {});
  }

  protected init(): InstrumentationModuleDefinition[] {
    const patch = (moduleExports: unknown): unknown => {
      for (const target of [moduleExports, (moduleExports as { default?: unknown })?.default]) {
        const Query = (target as { Query?: { prototype?: Prototype } } | undefined)?.Query;
        if (Query?.prototype !== undefined) watchQueries(Query.prototype);
      }
      return moduleExports;
    };
    return [
      new InstrumentationNodeModuleDefinition('postgres', VERSIONS, watchFactory, undefined, [
        new InstrumentationNodeModuleFile('postgres/src/query.js', VERSIONS, patch, () => {}),
        new InstrumentationNodeModuleFile('postgres/cjs/src/query.js', VERSIONS, patch, () => {}),
      ]),
    ];
  }
}

/**
 * The file of the class is not always reached: Node 22's asynchronous loader hooks give only the
 * package's entry point. The factory is wrapped too: the first `sql` it makes gives the class,
 * through a query that is built and never run.
 */
function watchFactory(moduleExports: unknown): unknown {
  const wrap = (factory: unknown): unknown => {
    if (typeof factory !== 'function') return factory;
    return new Proxy(factory, {
      apply(target, self, args): unknown {
        const sql: unknown = Reflect.apply(target, self, args);
        try {
          if (typeof (sql as Partial<Sql> | undefined)?.begin === 'function')
            latestSql = new WeakRef(sql as Sql);
          const unsafe = (sql as { unsafe?: unknown } | undefined)?.unsafe;
          if (typeof unsafe === 'function') {
            const probe: unknown = unsafe('');
            const prototype =
              typeof probe === 'object' && probe !== null
                ? (Object.getPrototypeOf(probe) as Prototype | null)
                : null;
            if (prototype !== null) watchQueries(prototype);
          }
        } catch (error) {
          getRuntime()?.reportError(error);
        }
        return sql;
      },
    });
  };
  // CommonJS exports the factory; an ES module, its default export.
  if (typeof moduleExports === 'function') return wrap(moduleExports);
  const namespace = moduleExports as { default?: unknown };
  if (typeof namespace?.default === 'function') namespace.default = wrap(namespace.default);
  return moduleExports;
}

/** Wraps the class of postgres.js' queries, once. */
export function watchQueries(prototype: Prototype): void {
  const handle = prototype['handle'];
  if (Object.hasOwn(prototype, WATCHED) || typeof handle !== 'function') return;
  Object.defineProperty(prototype, WATCHED, { value: true });

  // The constructor sets `this.strings` first: a setter here sees the application's stack.
  const remember = function (this: object, value: unknown): void {
    Object.defineProperty(this, 'strings', {
      value,
      writable: true,
      enumerable: true,
      configurable: true,
    });
    const runtime = getRuntime();
    if (runtime?.currentProfile() === undefined) return;
    const origin = callSite(runtime, remember, true);
    if (origin !== undefined) origins.set(this, origin);
  };
  Object.defineProperty(prototype, 'strings', { set: remember, configurable: true });

  prototype['handle'] = function (this: Query, ...args: unknown[]): unknown {
    if (this.executed !== true && getRuntime()?.currentProfile() !== undefined) {
      try {
        openSpan(this);
      } catch (error) {
        getRuntime()?.reportError(error);
      }
    }
    return (handle as (...rest: unknown[]) => unknown).apply(this, args);
  };
}

function openSpan(query: Query): void {
  const database = query.handler?.options?.database;
  const origin = origins.get(query);
  const attributes: Attributes = {
    'db.system.name': 'postgresql',
    ...(typeof database === 'string' ? { 'db.namespace': database } : {}),
    ...(origin === undefined ? {} : originAttributes(origin)),
  };
  const span = trace
    .getTracer(TRACER)
    .startSpan('postgres query', { kind: SpanKind.CLIENT, attributes });
  // Version 3 sets its own resolve and reject on the query, version 4 has them on its class.
  const resolve = query.resolve;
  const reject = query.reject;
  query.resolve = (result: unknown): unknown => {
    settled(span, query, result);
    return resolve.call(query, result);
  };
  query.reject = (error: unknown): unknown => {
    settled(span, query, undefined, error);
    return reject.call(query, error);
  };
}

function settled(span: Span, query: Query, result: unknown, error?: unknown): void {
  try {
    if (!span.isRecording()) return;
    const statement = statementOf(query);
    if (statement !== undefined) {
      span.setAttribute('db.query.text', statement);
      const operation = /^\s*(\w+)/.exec(statement)?.[1];
      if (operation !== undefined) span.setAttribute('db.operation.name', operation.toUpperCase());
    }
    const params = parametersOf(query);
    if (params !== undefined) span.setAttribute(PARAMS_ATTRIBUTE, params);
    if (Array.isArray(result)) span.setAttribute('db.response.returned_rows', result.length);
    if (error !== undefined) {
      span.recordException(error instanceof Error ? error : String(error));
      span.setStatus({
        code: SpanStatusCode.ERROR,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  } catch (failure) {
    getRuntime()?.reportError(failure);
  } finally {
    span.end();
  }
}

function statementOf(query: Query): string | undefined {
  if (typeof query.string === 'string') return query.string;
  try {
    return typeof query.text === 'string' ? query.text : undefined;
  } catch {
    return undefined;
  }
}

function parametersOf(query: Query): string | undefined {
  try {
    const values = query.parameters;
    if (!Array.isArray(values) || values.length === 0) return undefined;
    return JSON.stringify(values, (_key, value: unknown) => {
      if (typeof value === 'bigint') return value.toString();
      if (value instanceof Uint8Array) return `<${value.byteLength} bytes>`;
      return value;
    });
  } catch {
    return undefined;
  }
}
