import type { ExplainInput } from '@apiprofiler/mcp';
import { explainPostgres } from './pg-explain.ts';
import { explainSqlite } from './sqlite.ts';

/** The databases whose queries EXPLAIN reads, as OpenTelemetry names them. */
export const EXPLAINED_SYSTEMS: readonly string[] = ['postgresql', 'sqlite'];

/**
 * The plan of a recorded query, without running it, on the connection of the application that
 * ran it: EXPLAIN on PostgreSQL, EXPLAIN QUERY PLAN on SQLite.
 */
export async function explainPlan(query: ExplainInput): Promise<string> {
  switch (query.system) {
    case 'postgresql':
      return explainPostgres(query.system, query.statement, query.params);
    case 'sqlite':
      return explainSqlite(query.statement, query.params, query.database);
    default:
      throw new Error(
        `Only PostgreSQL and SQLite queries are explained, not ${query.system} ones.`,
      );
  }
}
