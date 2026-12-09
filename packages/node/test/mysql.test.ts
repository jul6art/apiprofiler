import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DbCollector } from '@apiprofiler/core';
import { FileStorage } from '@apiprofiler/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrationFolders, readMigrations } from '../src/migrations.ts';
import { explainPlan } from '../src/otel/explain.ts';
import { queryMysql, watchPool } from '../src/otel/mysql-pool.ts';

const REGISTER = fileURLToPath(new URL('../dist/register.js', import.meta.url));
const APP = fileURLToPath(new URL('./fixtures/mysql.mjs', import.meta.url));
// A MySQL server: a service in CI; set it to run these tests on a machine.
const MYSQL = process.env['APIPROFILER_TEST_MYSQL'];
const require = createRequire(import.meta.url);

/** The line of the fixture that holds a text. */
function lineOf(text: string): number {
  return (
    readFileSync(APP, 'utf8')
      .split('\n')
      .findIndex((line) => line.includes(text)) + 1
  );
}

interface Pool {
  query(statement: string, callback: (error: Error | null, rows: unknown) => void): void;
  end(callback: () => void): void;
}

describe.skipIf(MYSQL === undefined)('MySQL', () => {
  let pool: Pool;
  const run = (statement: string): Promise<unknown> =>
    new Promise((resolve, reject) =>
      pool.query(statement, (error, rows) => (error === null ? resolve(rows) : reject(error))),
    );

  beforeAll(async () => {
    // What the preload does when the application loads mysql2: its pools are in a file of their own.
    watchPool(require(join(require.resolve('mysql2'), '..', 'lib', 'pool.js')));
    const mysql = require('mysql2') as { createPool(uri: string): Pool };
    pool = mysql.createPool(MYSQL as string);
    await run('CREATE TABLE IF NOT EXISTS explained (id int PRIMARY KEY, name varchar(50))');
    await run('DELETE FROM explained');
    await run("INSERT INTO explained VALUES (1, 'Ada')");
  });

  afterAll(async () => {
    await run('DROP TABLE IF EXISTS explained').catch(() => {});
    await run('DROP TABLE IF EXISTS knex_migrations').catch(() => {});
    await new Promise<void>((resolve) => pool.end(resolve));
  });

  it("explains a query on a connection of the application's pool, without running it", async () => {
    const plan = await explainPlan({
      system: 'mysql',
      statement: 'DELETE FROM explained WHERE id = 1;',
      params: [],
    });
    expect(plan).toMatch(/explained/);
    expect(await run('SELECT count(*) AS n FROM explained')).toEqual([{ n: 1 }]);
    await expect(
      explainPlan({ system: 'mysql', statement: 'SELECT 1; DROP TABLE explained', params: [] }),
    ).rejects.toThrow(/more than one statement/);
  });

  it('reads in a read-only transaction', async () => {
    await expect(queryMysql("INSERT INTO explained VALUES (2, 'Grace')")).rejects.toThrow(
      /READ ONLY transaction/,
    );
    expect(await queryMysql('SELECT name FROM explained')).toEqual([{ name: 'Ada' }]);
  });

  it('reads the migrations a tool recorded, with MySQL names', async () => {
    const root = await mkdtemp(join(tmpdir(), 'apiprofiler-mysql-migrations-'));
    try {
      const { mkdir, writeFile } = await import('node:fs/promises');
      await writeFile(join(root, 'knexfile.js'), 'module.exports = {};');
      await mkdir(join(root, 'migrations'));
      for (const name of ['20261201_users.js', '20261208_orders.js'])
        await writeFile(join(root, 'migrations', name), '');
      const database = { dialect: 'mysql', query: queryMysql } as const;
      // No table yet: nothing ran.
      expect((await readMigrations(migrationFolders(root), database))[0]).toMatchObject({
        applied: 0,
        pending: ['20261201_users.js', '20261208_orders.js'],
      });
      await run('CREATE TABLE knex_migrations (name varchar(255))');
      await run("INSERT INTO knex_migrations VALUES ('20261201_users.js')");
      expect((await readMigrations(migrationFolders(root), database))[0]).toMatchObject({
        applied: 1,
        pending: ['20261208_orders.js'],
        lastApplied: '20261201_users.js',
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('under the preload: the rows of each query, and the plan from the profiler', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'apiprofiler-mysql-'));
    try {
      const child = spawn(process.execPath, ['--import', REGISTER, APP], {
        env: {
          ...process.env,
          APIPROFILER_DIR: directory,
          APIPROFILER_PORT: '7431',
          APIPROFILER_MCP_ACTIONS: '1',
          NODE_ENV: 'development',
        },
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk) => {
        stdout += String(chunk);
      });
      child.stderr.on('data', (chunk) => {
        stderr += String(chunk);
      });
      const code = await new Promise<number | null>((resolve) => child.on('close', resolve));
      if (code !== 0) throw new Error(`The fixture failed (${code}):\n${stderr}`);
      const { token, plan } = JSON.parse(stdout.trim().split('\n').at(-1) ?? '{}') as {
        token: string;
        plan?: string;
      };
      const profile = await new FileStorage({ directory }).read(token);
      if (profile === undefined) throw new Error(`No profile:\n${stderr}`);
      const { queries } = profile.collectors['db'] as DbCollector;
      // Through a pool, with the line and the values of the call to it.
      expect(
        queries.map(({ system, params, rows, origin }) => [system, params, rows, origin?.line]),
      ).toEqual([
        ['mysql', ['Ada', 'Grace'], undefined, lineOf('INSERT INTO')],
        ['mysql', [0], 2, lineOf('SELECT id, name')],
      ]);
      expect(plan).toMatch(/users_\d+/);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, 60_000);
});
