import { context } from '@opentelemetry/api';
import { suppressTracing } from '@opentelemetry/core';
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
import { withPendingQuery } from './spans.ts';

/** The parts of a mysql2 pool and of its connections that the profiler uses. */
interface MysqlConnection {
  query(
    statement: string,
    values: readonly unknown[],
    callback: (error: Error | null, rows: unknown) => void,
  ): void;
  release(): void;
  destroy(): void;
}
interface MysqlPool {
  getConnection(callback: (error: Error | null, connection: MysqlConnection) => void): void;
}
type Prototype = Record<string, unknown>;

const WATCHED = Symbol('apiprofiler.watched');
const VERSIONS = ['>=2.0.0 <4'];
let latestPool: WeakRef<MysqlPool> | undefined;

/**
 * Keeps a reference to the mysql2 pool the application uses last, for EXPLAIN and the
 * migrations panel: a pool gives a connection of its own, outside the application's
 * transactions. Its class is in a file of its own, which both `mysql2` and `mysql2/promise` load.
 *
 * A pool runs a query on a connection it waits for: the query's span starts outside the
 * application's stack, without the values `mysql2/promise` leaves out of the statement. The call
 * to the pool gives them both to that span.
 */
export class MysqlPoolInstrumentation extends InstrumentationBase<InstrumentationConfig> {
  constructor() {
    super('@apiprofiler/instrumentation-mysql2-pool', '0.0.0', {});
  }

  protected init(): InstrumentationModuleDefinition[] {
    const patch = (moduleExports: unknown): unknown => {
      watchPool(moduleExports);
      return moduleExports;
    };
    return [
      new InstrumentationNodeModuleDefinition('mysql2', VERSIONS, undefined, undefined, [
        new InstrumentationNodeModuleFile('mysql2/lib/pool.js', VERSIONS, patch, () => {}),
      ]),
    ];
  }
}

/** Wraps the class of mysql2's pools, once. */
export function watchPool(Pool: unknown): void {
  const prototype = (Pool as { prototype?: Prototype } | undefined)?.prototype;
  const getConnection = prototype?.['getConnection'];
  if (
    prototype === undefined ||
    typeof getConnection !== 'function' ||
    Object.hasOwn(prototype, WATCHED)
  )
    return;
  Object.defineProperty(prototype, WATCHED, { value: true });
  prototype['getConnection'] = function (this: MysqlPool, ...args: unknown[]): unknown {
    if (latestPool?.deref() !== this) latestPool = new WeakRef(this);
    return (getConnection as (...rest: unknown[]) => unknown).apply(this, args);
  };
  for (const name of ['query', 'execute']) {
    const run = prototype[name];
    if (typeof run !== 'function') continue;
    const watched = function (this: unknown, ...args: unknown[]): unknown {
      const runtime = getRuntime();
      if (runtime?.currentProfile() === undefined)
        return (run as (...rest: unknown[]) => unknown).apply(this, args);
      const origin = callSite(runtime, watched);
      const params = valuesOf(args);
      const pending = withPendingQuery(context.active(), {
        ...(origin === undefined ? {} : { origin }),
        ...(params === undefined ? {} : { params }),
      });
      return context.with(pending, () =>
        (run as (...rest: unknown[]) => unknown).apply(this, args),
      );
    };
    prototype[name] = watched;
  }
}

/** The values of a call to `query` or `execute`: `(sql, values, callback)` or `({ sql, values })`. */
function valuesOf(args: readonly unknown[]): unknown[] | undefined {
  const [first, second] = args;
  let values: unknown;
  if (second !== undefined && typeof second !== 'function') values = second;
  else if (typeof first === 'object' && first !== null)
    values = (first as { values?: unknown }).values;
  if (values === undefined) return undefined;
  const list = Array.isArray(values) ? values : [values];
  return list.length === 0 ? undefined : list.map(plain);
}

/** A value as the profile keeps it: binary data by its size. */
function plain(value: unknown): unknown {
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof Uint8Array) return `<${value.byteLength} bytes>`;
  if (value instanceof Date) return value.toISOString();
  return value;
}

/** The application used a mysql2 pool: the profiler can read its database. */
export function hasMysqlPool(): boolean {
  return latestPool?.deref() !== undefined;
}

/** A statement run in a read-only transaction, rolled back, on a connection of the pool. */
export function queryMysql(statement: string): Promise<readonly Record<string, unknown>[]> {
  return inTransaction(
    'START TRANSACTION READ ONLY',
    statement,
    [],
    'No mysql2 pool was used yet.',
  );
}

/**
 * The plan of a MySQL query, with EXPLAIN and without running it, on a connection of the
 * application's pool: MySQL's tree, or MariaDB's table, with the values the query was sent with.
 * MySQL refuses to explain a write in a
 * read-only transaction: EXPLAIN, which runs nothing, is asked in a transaction rolled back.
 */
export async function explainMysql(statement: string, params: readonly unknown[]): Promise<string> {
  const single = statement.trim().replace(/;\s*$/, '');
  if (single.includes(';')) throw new Error('The statement holds more than one statement.');
  const missing =
    'No mysql2 pool was used yet: EXPLAIN needs the application to query through a mysql2 pool, under the preload.';
  try {
    const rows = await inTransaction(
      'START TRANSACTION',
      `EXPLAIN FORMAT=TREE ${single}`,
      params,
      missing,
    );
    const tree = rows.map((row) => String(Object.values(row)[0])).join('\n');
    // A single-table UPDATE or DELETE has no tree: the table then.
    if (!tree.includes('not executable by iterator executor')) return tree;
  } catch (error) {
    if (!hasMysqlPool()) throw error;
    // MariaDB, and MySQL before 8.0.16, have no tree; a statement EXPLAIN refuses fails below too.
  }
  return table(await inTransaction('START TRANSACTION', `EXPLAIN ${single}`, params, missing));
}

/** One statement in a transaction that is rolled back, on a connection of the pool. */
async function inTransaction(
  begin: 'START TRANSACTION' | 'START TRANSACTION READ ONLY',
  statement: string,
  params: readonly unknown[],
  noPool: string,
): Promise<Record<string, unknown>[]> {
  const pool = latestPool?.deref();
  if (pool === undefined) throw new Error(noPool);
  // The profiler's own queries are not recorded.
  return context.with(suppressTracing(context.active()), async () => {
    const connection = await new Promise<MysqlConnection>((resolve, reject) =>
      pool.getConnection((error, got) => (error === null ? resolve(got) : reject(error))),
    );
    const run = (sql: string, values: readonly unknown[] = []): Promise<unknown> =>
      new Promise((resolve, reject) =>
        connection.query(sql, values, (error, rows) =>
          error === null ? resolve(rows) : reject(error),
        ),
      );
    let open = false;
    try {
      await run(begin);
      open = true;
      return (await run(statement, params)) as Record<string, unknown>[];
    } finally {
      // A connection whose transaction could not be closed is not handed back to the application.
      const clean =
        !open ||
        (await run('ROLLBACK').then(
          () => true,
          () => false,
        ));
      if (clean) connection.release();
      else connection.destroy();
    }
  });
}

/** Rows as an aligned table, the way the mysql client prints them. */
function table(rows: readonly Record<string, unknown>[]): string {
  const [first] = rows;
  if (first === undefined) return '(no plan)';
  const columns = Object.keys(first);
  const cells = rows.map((row) => columns.map((column) => String(row[column] ?? 'NULL')));
  const widths = columns.map((column, index) =>
    Math.max(column.length, ...cells.map((line) => (line[index] ?? '').length)),
  );
  const line = (values: readonly string[]): string =>
    values
      .map((value, index) => value.padEnd(widths[index] ?? 0))
      .join(' | ')
      .trimEnd();
  return [
    line(columns),
    widths.map((width) => '-'.repeat(width)).join('-+-'),
    ...cells.map(line),
  ].join('\n');
}
