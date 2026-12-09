import { createTokenGenerator, MemoryStorage } from '@apiprofiler/core';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resolveOptions } from '../src/options.ts';
import { explainPostgres, PgPoolInstrumentation } from '../src/otel/pg-explain.ts';
import type { Runtime } from '../src/runtime.ts';
import { start } from '../src/runtime.ts';
import { handleProfilerRequest } from '../src/server.ts';

let db: PGlite;
let socket: PGLiteSocketServer;
let pool: pg.Pool;

// PGlite starts a WebAssembly PostgreSQL: seconds on a busy machine.
beforeAll(async () => {
  db = await PGlite.create();
  socket = new PGLiteSocketServer({ db, port: 0, host: '127.0.0.1' });
  await socket.start();
  // What the preload does when the application imports pg.
  const [definition] = new PgPoolInstrumentation().getModuleDefinitions();
  definition?.patch?.(pg as unknown as Record<string, unknown>);
}, 30_000);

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

  it('asks in a read-only transaction, rolled back, and leaves the client clean', async () => {
    const statements: string[] = [];
    const released: unknown[] = [];
    class Pool {
      async connect(): Promise<object> {
        return {
          query: async ({ text }: { text: string }) => {
            statements.push(text);
            return {
              rows: text.startsWith('EXPLAIN') ? [{ 'QUERY PLAN': 'Seq Scan on items' }] : [],
            };
          },
          release: (destroy?: boolean) => released.push(destroy),
        };
      }
    }
    const [definition] = new PgPoolInstrumentation().getModuleDefinitions();
    definition?.patch?.({ Pool });
    await new Pool().connect();
    try {
      expect(await explainPostgres('postgresql', 'SELECT * FROM items', [])).toBe(
        'Seq Scan on items',
      );
      expect(statements).toEqual(['BEGIN READ ONLY', 'EXPLAIN SELECT * FROM items', 'ROLLBACK']);
      expect(released).toEqual([undefined]);
    } finally {
      // The real pool is the latest one again, for the tests that follow.
      (await pool.connect()).release();
    }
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

async function body(response: Response | undefined): Promise<Record<string, unknown>> {
  if (response === undefined) throw new Error('The profiler did not answer');
  return (await response.json()) as Record<string, unknown>;
}

describe('the explain route of the database panel', () => {
  it('explains a query of a profile, when the actions are on', async () => {
    const storage = new MemoryStorage();
    const runtime = start({ storage, port: 7414, mcp: { actions: true } }) as Runtime;
    try {
      const profile = runtime.recorder.open({ type: 'request' });
      profile.addQuery({
        system: 'postgresql',
        statement: 'SELECT * FROM items WHERE order_id = $1',
        params: [7],
        startTime: 0,
        durationMs: 1,
      });
      profile.addQuery({ system: 'mongodb', statement: 'find', startTime: 0, durationMs: 1 });
      profile.end();
      await runtime.recorder.flush();
      const post = (id: number): Promise<Response | undefined> =>
        handleProfilerRequest(
          runtime,
          new Request(
            `http://localhost/_profiler/api/profiles/${profile.token}/queries/${id}/explain`,
            {
              method: 'POST',
              headers: { host: 'localhost' },
            },
          ),
        );
      const explained = await post(1);
      expect(explained?.status).toBe(200);
      expect((await body(explained))['plan']).toMatch(/items/);
      const refused = await post(2);
      expect(refused?.status).toBe(422);
      expect((await body(refused))['error']).toMatch(/are explained, not mongodb ones/);
    } finally {
      await runtime.stop();
    }
  });

  it('is refused while the actions are off', async () => {
    const runtime = start({ storage: new MemoryStorage(), port: 7415 }) as Runtime;
    try {
      const token = createTokenGenerator()();
      const response = await handleProfilerRequest(
        runtime,
        new Request(`http://localhost/_profiler/api/profiles/${token}/queries/1/explain`, {
          method: 'POST',
          headers: { host: 'localhost' },
        }),
      );
      expect(response?.status).toBe(403);
      expect((await body(response))['error']).toMatch(/mcp.actions/);
    } finally {
      await runtime.stop();
    }
  });
});
