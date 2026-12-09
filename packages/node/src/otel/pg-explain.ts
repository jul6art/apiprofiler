import type {
  InstrumentationConfig,
  InstrumentationModuleDefinition,
} from '@opentelemetry/instrumentation';
import {
  InstrumentationBase,
  InstrumentationNodeModuleDefinition,
} from '@opentelemetry/instrumentation';
import { withCallSite } from './pending.ts';

/** The parts of a pg pool and of its clients that EXPLAIN uses. */
interface PgClient {
  query(config: { text: string; values: readonly unknown[] }): Promise<{ rows: unknown[] }>;
  /** `true` destroys the client instead of handing it back to the pool. */
  release(destroy?: boolean): void;
}
interface PgPool {
  connect(): Promise<PgClient>;
}

let latestPool: WeakRef<PgPool> | undefined;
const WATCHED = Symbol('apiprofiler.watched');

/**
 * Keeps a reference to the pg pool the application uses last, for EXPLAIN: a pool gives a client
 * of its own, outside the application's transactions. A bare `pg.Client` is not used, since a
 * failing EXPLAIN would abort the transaction it may be in.
 *
 * `pool.query()` runs its query once a client is free, out of the application's stack: the call
 * gives its line to the query's span.
 */
export class PgPoolInstrumentation extends InstrumentationBase<InstrumentationConfig> {
  constructor() {
    super('@apiprofiler/instrumentation-pg-pool', '0.0.0', {});
  }

  protected init(): InstrumentationModuleDefinition[] {
    return [
      new InstrumentationNodeModuleDefinition(
        'pg',
        ['>=8.0.0 <10'],
        (moduleExports: Record<string, unknown>) => {
          for (const target of [moduleExports, moduleExports['default']]) {
            const Pool = (target as { Pool?: { prototype?: Record<string, unknown> } } | undefined)
              ?.Pool;
            const prototype = Pool?.prototype;
            const connect = prototype?.['connect'];
            if (prototype === undefined || typeof connect !== 'function' || WATCHED in connect)
              continue;
            const watched = function (this: PgPool, ...args: unknown[]): unknown {
              latestPool = new WeakRef(this);
              return (connect as (...rest: unknown[]) => unknown).apply(this, args);
            };
            Object.defineProperty(watched, WATCHED, { value: true });
            prototype['connect'] = watched;
            const query = prototype['query'];
            if (typeof query !== 'function') continue;
            const located = function (this: PgPool, ...args: unknown[]): unknown {
              return withCallSite(located, () =>
                (query as (...rest: unknown[]) => unknown).apply(this, args),
              );
            };
            prototype['query'] = located;
          }
          return moduleExports;
        },
      ),
    ];
  }
}

/** Runs a statement with its values in a read-only transaction, rolled back. */
export type PostgresRun = (
  statement: string,
  params: readonly unknown[],
) => Promise<readonly Record<string, unknown>[]>;

/**
 * The plan of a PostgreSQL query, with `EXPLAIN` and without running it, on a client of the
 * application's pool, or through the given connection (postgres.js'). One statement only: no `;`
 * but a final one. EXPLAIN without ANALYZE runs nothing; it is still asked in a read-only
 * transaction, rolled back, so that nothing it plans can write.
 */
export async function explainPostgres(
  system: string,
  statement: string,
  params: readonly unknown[],
  run: PostgresRun = (text, values) =>
    readOnly(
      text,
      values,
      'No pg pool or postgres.js connection was used yet: EXPLAIN needs the application to query PostgreSQL, under the preload.',
    ),
): Promise<string> {
  if (system !== 'postgresql')
    throw new Error(`Only PostgreSQL queries are explained, not ${system} ones.`);
  const single = statement.trim().replace(/;\s*$/, '');
  if (single.includes(';')) throw new Error('The statement holds more than one statement.');
  const rows = await run(`EXPLAIN ${single}`, params);
  return rows.map((row) => String(row['QUERY PLAN'])).join('\n');
}

/** The application used a pg pool: the profiler can read its database. */
export function hasPgPool(): boolean {
  return latestPool?.deref() !== undefined;
}

/** A statement run in a read-only transaction, rolled back, on a client of the application's pool. */
export function queryPostgres(statement: string): Promise<readonly Record<string, unknown>[]> {
  return readOnly(statement, [], 'No pg pool was used yet.');
}

async function readOnly(
  statement: string,
  params: readonly unknown[],
  noPool: string,
): Promise<Record<string, unknown>[]> {
  const pool = latestPool?.deref();
  if (pool === undefined) throw new Error(noPool);
  const client = await pool.connect();
  let open = false;
  try {
    await client.query({ text: 'BEGIN READ ONLY', values: [] });
    open = true;
    const { rows } = await client.query({ text: statement, values: params });
    return rows as Record<string, unknown>[];
  } finally {
    // A client whose transaction could not be closed is not handed back to the application.
    const clean =
      !open ||
      (await client.query({ text: 'ROLLBACK', values: [] }).then(
        () => true,
        () => false,
      ));
    if (clean) client.release();
    else client.release(true);
  }
}
