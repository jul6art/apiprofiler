import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resolveOptions } from '../src/options.ts';
import { explainPostgres, PgPoolInstrumentation } from '../src/otel/pg-explain.ts';

let db: PGlite;
let socket: PGLiteSocketServer;
let pool: pg.Pool;

beforeAll(async () => {
  db = await PGlite.create();
  socket = new PGLiteSocketServer({ db, port: 0, host: '127.0.0.1' });
  await socket.start();
  // What the preload does when the application imports pg.
  const [definition] = new PgPoolInstrumentation().getModuleDefinitions();
  definition?.patch?.(pg as unknown as Record<string, unknown>);
});

afterAll(async () => {
  await pool?.end();
  await socket.stop();
  await db.close();
});

describe('explainPostgres', () => {
  it('needs a pool the application used', async () => {
    await expect(explainPostgres('postgresql', 'SELECT 1', [])).rejects.toThrow(/No pg pool/);
  });

  it('gives the plan of a query without running it, on a client of that pool', async () => {
    pool = new pg.Pool({
      host: '127.0.0.1',
      port: Number(socket.getServerConn().split(':').pop()),
      user: 'postgres',
      database: 'postgres',
      max: 1,
    });
    await pool.query('CREATE TABLE items (id serial primary key, order_id int)');
    const plan = await explainPostgres('postgresql', 'DELETE FROM items WHERE order_id = $1;', [7]);
    expect(plan).toMatch(/Delete on items/);
    // EXPLAIN without ANALYZE runs nothing.
    await pool.query('INSERT INTO items (order_id) VALUES (7)');
    await explainPostgres('postgresql', 'DELETE FROM items WHERE order_id = $1', [7]);
    expect((await pool.query('SELECT count(*)::int AS n FROM items')).rows[0]).toEqual({ n: 1 });
  });

  it('refuses another database, and more than one statement', async () => {
    await expect(explainPostgres('mysql', 'SELECT 1', [])).rejects.toThrow(/Only PostgreSQL/);
    await expect(explainPostgres('postgresql', 'SELECT 1; DROP TABLE items', [])).rejects.toThrow(
      /more than one statement/,
    );
  });
});

describe('the mcp.actions option', () => {
  it('is off by default, on by the option or APIPROFILER_MCP_ACTIONS', () => {
    expect(resolveOptions({}, {}).mcpActions).toBe(false);
    expect(resolveOptions({ mcp: { actions: true } }, {}).mcpActions).toBe(true);
    expect(resolveOptions({}, { APIPROFILER_MCP_ACTIONS: '1' }).mcpActions).toBe(true);
    expect(
      resolveOptions({ mcp: { actions: true } }, { APIPROFILER_MCP_ACTIONS: '0' }).mcpActions,
    ).toBe(false);
  });
});
