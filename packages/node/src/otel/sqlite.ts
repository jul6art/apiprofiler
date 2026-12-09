import type { Attributes, Span } from '@opentelemetry/api';
import { context, SpanKind, SpanStatusCode, trace } from '@opentelemetry/api';
import { suppressTracing } from '@opentelemetry/core';
import type {
  InstrumentationConfig,
  InstrumentationModuleDefinition,
} from '@opentelemetry/instrumentation';
import {
  InstrumentationBase,
  InstrumentationNodeModuleDefinition,
} from '@opentelemetry/instrumentation';
import { PARAMS_ATTRIBUTE } from './spans.ts';

/** A SQLite database: better-sqlite3's `Database`, node:sqlite's `DatabaseSync`. */
interface SqliteDatabase {
  prepare(source: string): SqliteStatement;
}
/** A prepared statement: better-sqlite3's `Statement`, node:sqlite's `StatementSync`. */
interface SqliteStatement {
  all(...params: unknown[]): unknown[];
}

type Method = (this: unknown, ...args: unknown[]) => unknown;
/** A wrapper, whatever `this` it expects. */
type Wrapper = (this: never, ...args: unknown[]) => unknown;
type Prototype = Record<string, unknown>;

const WATCHED = Symbol('apiprofiler.watched');
/** The methods of a statement that run it. */
const RUNS = ['run', 'get', 'all', 'iterate'] as const;
const TRACER = '@apiprofiler/instrumentation-sqlite';

/** The database of each node:sqlite statement, which does not know it. */
const databases = new WeakMap<object, object>();
/** The SQL and the database of each libsql statement, which keeps neither. */
const prepared = new WeakMap<object, { readonly source: string; readonly db: object }>();
/** The databases the application used, by name, for EXPLAIN QUERY PLAN; the last one first. */
const opened = new Map<string, WeakRef<SqliteDatabase>>();
let latest: WeakRef<SqliteDatabase> | undefined;

/**
 * Records the statements run on SQLite, with better-sqlite3 (Drizzle, Knex and Prisma's adapter
 * use it), libsql (@libsql/client's local databases) and Node's own `node:sqlite`, in the
 * database panel: one span per statement run, with its parameters, the rows it returned and where
 * the application ran it. None publishes anything to read: their statements are wrapped. All are
 * synchronous, so the span covers the work; an iteration is timed until the iterator is done.
 */
export class SqliteInstrumentation extends InstrumentationBase<InstrumentationConfig> {
  constructor() {
    super(TRACER, '0.0.0', {});
  }

  protected init(): InstrumentationModuleDefinition[] {
    return [
      new InstrumentationNodeModuleDefinition('node:sqlite', ['*'], (moduleExports: unknown) => {
        watchNodeSqlite(moduleExports);
        return moduleExports;
      }),
      new InstrumentationNodeModuleDefinition(
        'better-sqlite3',
        ['>=9.0.0 <14'],
        (moduleExports: unknown) => {
          for (const Database of exported(moduleExports)) watchBetterSqlite(Database.prototype);
          return moduleExports;
        },
      ),
      // libsql, which @libsql/client uses for a local database, has better-sqlite3's API.
      new InstrumentationNodeModuleDefinition(
        'libsql',
        ['>=0.3.0 <1'],
        (moduleExports: unknown) => {
          for (const Database of exported(moduleExports)) watchBetterSqlite(Database.prototype);
          return moduleExports;
        },
      ),
    ];
  }
}

/**
 * node:sqlite is part of Node: its classes are the same for every import, so they are wrapped
 * where the application first loads them, without loading them first (Node 22 warns that the
 * module is experimental when it is loaded).
 */
export function watchNodeSqlite(moduleExports: unknown): void {
  const exports = moduleExports as {
    DatabaseSync?: { prototype: Prototype };
    StatementSync?: { prototype: Prototype };
  };
  const database = exports.DatabaseSync?.prototype;
  const statement = exports.StatementSync?.prototype;
  if (database === undefined || statement === undefined || Object.hasOwn(database, WATCHED)) return;
  Object.defineProperty(database, WATCHED, { value: true });
  wrap(
    database,
    'prepare',
    (prepare) =>
      function (this: object, ...args: unknown[]): unknown {
        const prepared = prepare.apply(this, args);
        if (typeof prepared === 'object' && prepared !== null) databases.set(prepared, this);
        remember(this as SqliteDatabase, nodeSqliteName(this));
        return prepared;
      },
  );
  wrap(
    database,
    'exec',
    (exec) =>
      function (this: object, ...args: unknown[]): unknown {
        remember(this as SqliteDatabase, nodeSqliteName(this));
        return traced(String(args[0]), [], nodeSqliteName(this), () => exec.apply(this, args));
      },
  );
  // Node 24's tagged templates: `db.createTagStore().all\`SELECT … ${id}\``.
  wrap(
    database,
    'createTagStore',
    (create) =>
      function (this: object, ...args: unknown[]): unknown {
        const store = create.apply(this, args);
        if (typeof store === 'object' && store !== null) {
          databases.set(store, this);
          watchTagStore(Object.getPrototypeOf(store) as Prototype | null);
        }
        return store;
      },
  );
  watchStatements(
    statement,
    (prepared) => String((prepared as { sourceSQL?: unknown }).sourceSQL ?? ''),
    (prepared) => {
      const owner = databases.get(prepared);
      return owner === undefined ? undefined : nodeSqliteName(owner);
    },
  );
}

/** The application used a SQLite database: the profiler can read it. */
export function hasSqliteDatabase(): boolean {
  return latest?.deref() !== undefined;
}

/** A statement run on the SQLite database the application used last, outside the recording. */
export async function querySqlite(statement: string): Promise<readonly Record<string, unknown>[]> {
  const db = latest?.deref();
  if (db === undefined) throw new Error('No SQLite database was used yet.');
  return context.with(suppressTracing(context.active()), () =>
    db.prepare(statement).all(),
  ) as Record<string, unknown>[];
}

/** The plan of a SQLite query, from EXPLAIN QUERY PLAN, on the database that ran it. */
export function explainSqlite(
  statement: string,
  params: readonly unknown[],
  database: string | undefined,
): string {
  const db =
    (database === undefined ? undefined : opened.get(database)?.deref()) ?? latest?.deref();
  if (db === undefined)
    throw new Error(
      'No SQLite database was used yet: EXPLAIN needs the application to query it through better-sqlite3 or node:sqlite, under the preload.',
    );
  const single = statement.trim().replace(/;\s*$/, '');
  if (single.includes(';')) throw new Error('The statement holds more than one statement.');
  // EXPLAIN QUERY PLAN describes the plan and runs nothing; it is not recorded either.
  const rows = context.with(suppressTracing(context.active()), () =>
    db.prepare(`EXPLAIN QUERY PLAN ${single}`).all(...params),
  ) as { id?: unknown; parent?: unknown; detail?: unknown }[];
  return planTree(rows);
}

/** The rows of EXPLAIN QUERY PLAN as the tree the sqlite3 shell prints. */
function planTree(rows: readonly { id?: unknown; parent?: unknown; detail?: unknown }[]): string {
  const depth = new Map<unknown, number>([[0, -1]]);
  const lines: string[] = [];
  for (const row of rows) {
    const level = (depth.get(row.parent) ?? -1) + 1;
    depth.set(row.id, level);
    lines.push(`${'  '.repeat(level)}${String(row.detail)}`);
  }
  return lines.length === 0 ? '(no plan)' : lines.join('\n');
}

/** The class of node:sqlite's tag stores is not exported: it is wrapped with the first store. */
function watchTagStore(prototype: Prototype | null): void {
  if (prototype === null || Object.hasOwn(prototype, WATCHED)) return;
  Object.defineProperty(prototype, WATCHED, { value: true });
  for (const name of RUNS) {
    wrap(
      prototype,
      name,
      (run) =>
        function (this: object, ...args: unknown[]): unknown {
          const [strings, ...values] = args as [readonly string[], ...unknown[]];
          const owner = databases.get(this);
          return traced(
            Array.isArray(strings) ? strings.join('?') : String(strings),
            values,
            owner === undefined ? undefined : nodeSqliteName(owner),
            () => run.apply(this, args),
            name,
          );
        },
    );
  }
}

function watchBetterSqlite(prototype: Prototype): void {
  if (Object.hasOwn(prototype, WATCHED)) return;
  Object.defineProperty(prototype, WATCHED, { value: true });
  wrap(
    prototype,
    'prepare',
    (prepare) =>
      function (this: SqliteDatabase & { name?: unknown }, ...args: unknown[]): unknown {
        const made = prepare.apply(this, args);
        remember(this, betterSqliteName(this));
        if (typeof made !== 'object' || made === null) return made;
        prepared.set(made, { source: String(args[0]), db: this });
        // The class of the statements is not exported: it is wrapped with the first one.
        const statement = Object.getPrototypeOf(made) as Prototype | null;
        if (statement !== null && !Object.hasOwn(statement, WATCHED)) {
          Object.defineProperty(statement, WATCHED, { value: true });
          watchStatements(
            statement,
            (run) =>
              prepared.get(run)?.source ?? String((run as { source?: unknown }).source ?? ''),
            (run) =>
              betterSqliteName(prepared.get(run)?.db ?? (run as { database?: unknown }).database),
          );
        }
        return made;
      },
  );
  wrap(
    prototype,
    'exec',
    (exec) =>
      function (this: SqliteDatabase, ...args: unknown[]): unknown {
        remember(this, betterSqliteName(this));
        return traced(String(args[0]), [], betterSqliteName(this), () => exec.apply(this, args));
      },
  );
}

function watchStatements(
  prototype: Prototype,
  sourceOf: (statement: object) => string,
  databaseOf: (statement: object) => string | undefined,
): void {
  for (const name of RUNS) {
    wrap(
      prototype,
      name,
      (run) =>
        function (this: object, ...args: unknown[]): unknown {
          return traced(sourceOf(this), args, databaseOf(this), () => run.apply(this, args), name);
        },
    );
  }
}

/** Runs a statement in a span; an iterator's span ends when the iteration does. */
function traced(
  source: string,
  params: readonly unknown[],
  database: string | undefined,
  run: () => unknown,
  method?: (typeof RUNS)[number],
): unknown {
  const tracer = trace.getTracer(TRACER);
  const attributes: Attributes = {
    'db.system.name': 'sqlite',
    'db.query.text': source,
    ...(database === undefined ? {} : { 'db.namespace': database }),
  };
  const operation = /^\s*(\w+)/.exec(source)?.[1];
  if (operation !== undefined) attributes['db.operation.name'] = operation.toUpperCase();
  const values = paramsAttribute(params);
  if (values !== undefined) attributes[PARAMS_ATTRIBUTE] = values;
  const span = tracer.startSpan(`sqlite ${operation?.toUpperCase() ?? 'query'}`, {
    kind: SpanKind.CLIENT,
    attributes,
  });
  let result: unknown;
  try {
    result = context.with(trace.setSpan(context.active(), span), run);
  } catch (error) {
    failed(span, error);
    span.end();
    throw error;
  }
  if (method === 'iterate' && isIterator(result)) return timedIterator(span, result);
  if (method === 'all' && Array.isArray(result))
    span.setAttribute('db.response.returned_rows', result.length);
  else if (method === 'get')
    span.setAttribute('db.response.returned_rows', result === undefined ? 0 : 1);
  span.end();
  return result;
}

function timedIterator(span: Span, iterator: Iterator<unknown>): Iterator<unknown> {
  let rows = 0;
  let open = true;
  const finish = (): void => {
    if (!open) return;
    open = false;
    span.setAttribute('db.response.returned_rows', rows);
    span.end();
  };
  const IteratorClass = (globalThis as { Iterator?: { prototype: object } }).Iterator;
  const wrapped = Object.create(IteratorClass?.prototype ?? Object.prototype) as Iterator<unknown> &
    Iterable<unknown>;
  wrapped.next = (...args: [] | [unknown]) => {
    try {
      const step = iterator.next(...args);
      if (step.done === true) finish();
      else rows += 1;
      return step;
    } catch (error) {
      failed(span, error);
      finish();
      throw error;
    }
  };
  wrapped.return = (value?: unknown) => {
    finish();
    return iterator.return?.(value) ?? { done: true, value };
  };
  wrapped[Symbol.iterator] = function () {
    return this;
  };
  return wrapped;
}

function failed(span: Span, error: unknown): void {
  span.recordException(error instanceof Error ? error : String(error));
  span.setStatus({
    code: SpanStatusCode.ERROR,
    message: error instanceof Error ? error.message : String(error),
  });
}

/** The parameters of a statement, as JSON: positional values, then an object of named ones. */
function paramsAttribute(params: readonly unknown[]): string | undefined {
  if (params.length === 0) return undefined;
  try {
    return JSON.stringify(params.flat(), (_key, value: unknown) => {
      if (typeof value === 'bigint') return value.toString();
      if (value instanceof Uint8Array) return `<${value.byteLength} bytes>`;
      return value;
    });
  } catch {
    return undefined;
  }
}

function isIterator(value: unknown): value is Iterator<unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { next?: unknown }).next === 'function'
  );
}

function remember(db: SqliteDatabase, name: string | undefined): void {
  if (latest?.deref() === db) return;
  latest = new WeakRef(db);
  if (name === undefined) return;
  opened.delete(name);
  opened.set(name, latest);
  if (opened.size > 16) {
    const [oldest] = opened.keys();
    if (oldest !== undefined) opened.delete(oldest);
  }
}

function betterSqliteName(db: unknown): string | undefined {
  const name = (db as { name?: unknown } | undefined)?.name;
  return typeof name === 'string' && name !== '' ? name : undefined;
}

function nodeSqliteName(db: object): string | undefined {
  const location = (db as { location?: () => unknown }).location;
  // Node 22 does not say.
  if (typeof location !== 'function') return undefined;
  try {
    // The file of the database; null in memory.
    const file = location.call(db);
    return typeof file === 'string' && file !== '' ? file : ':memory:';
  } catch {
    return undefined;
  }
}

function exported(moduleExports: unknown): { prototype: Prototype }[] {
  const found: { prototype: Prototype }[] = [];
  for (const candidate of [moduleExports, (moduleExports as { default?: unknown })?.default]) {
    if (typeof candidate !== 'function') continue;
    const prototype = (candidate as { prototype?: Prototype }).prototype;
    if (prototype !== undefined && typeof prototype['prepare'] === 'function')
      found.push(candidate as { prototype: Prototype });
  }
  return found;
}

function wrap(target: Prototype, name: string, wrapper: (original: Method) => Wrapper): void {
  const original = target[name];
  if (typeof original !== 'function') return;
  target[name] = wrapper(original as Method);
}
