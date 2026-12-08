import type {
  InstrumentationConfig,
  InstrumentationModuleDefinition,
} from '@opentelemetry/instrumentation';
import {
  InstrumentationBase,
  InstrumentationNodeModuleDefinition,
} from '@opentelemetry/instrumentation';

/** The parts of a pg pool and of its clients that EXPLAIN uses. */
interface PgClient {
  query(config: { text: string; values: readonly unknown[] }): Promise<{ rows: unknown[] }>;
  release(): void;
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
          }
          return moduleExports;
        },
      ),
    ];
  }
}

/**
 * The plan of a PostgreSQL query, with `EXPLAIN` and without running it, on a client of the
 * application's pool. One statement only: no `;` but a final one.
 */
export async function explainPostgres(
  system: string,
  statement: string,
  params: readonly unknown[],
): Promise<string> {
  if (system !== 'postgresql')
    throw new Error(`Only PostgreSQL queries are explained, not ${system} ones.`);
  const single = statement.trim().replace(/;\s*$/, '');
  if (single.includes(';')) throw new Error('The statement holds more than one statement.');
  const pool = latestPool?.deref();
  if (pool === undefined)
    throw new Error(
      'No pg pool was used yet: EXPLAIN needs the application to query through a pg.Pool, under the preload.',
    );
  const client = await pool.connect();
  try {
    const { rows } = await client.query({ text: `EXPLAIN ${single}`, values: params });
    return rows.map((row) => String((row as Record<string, unknown>)['QUERY PLAN'])).join('\n');
  } finally {
    client.release();
  }
}
