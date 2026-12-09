import type { ExplainInput } from '@apiprofiler/mcp';
import { explainMysql } from './mysql-pool.ts';
import { explainPostgres, hasPgPool } from './pg-explain.ts';
import { hasPostgresJs, queryPostgresJs } from './postgres-js.ts';
import { explainSqlite } from './sqlite.ts';

/** The databases whose queries EXPLAIN reads, as OpenTelemetry names them. */
export const EXPLAINED_SYSTEMS: readonly string[] = ['postgresql', 'mysql', 'sqlite'];

/**
 * The plan of a recorded query, without running it, on the connection of the application that
 * ran it: EXPLAIN on PostgreSQL and MySQL, EXPLAIN QUERY PLAN on SQLite.
 */
export async function explainPlan(query: ExplainInput): Promise<string> {
  switch (query.system) {
    case 'postgresql':
      // A pg pool when the application has one, else its postgres.js connection.
      return !hasPgPool() && hasPostgresJs()
        ? explainPostgres(query.system, query.statement, query.params, queryPostgresJs)
        : explainPostgres(query.system, query.statement, query.params);
    case 'mysql':
      return explainMysql(query.statement, query.params);
    case 'sqlite':
      return explainSqlite(query.statement, query.params, query.database);
    default:
      throw new Error(
        `Only PostgreSQL, MySQL and SQLite queries are explained, not ${query.system} ones.`,
      );
  }
}
