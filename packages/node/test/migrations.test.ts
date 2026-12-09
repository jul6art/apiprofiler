import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import Database from 'better-sqlite3';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { MigrationDatabase } from '../src/migrations.ts';
import { migrationFolders, readMigrations } from '../src/migrations.ts';

let root: string;
let db: PGlite;
const postgres: MigrationDatabase = {
  dialect: 'postgresql',
  query: async (statement) => (await db.query<Record<string, unknown>>(statement)).rows,
};

// PGlite starts a WebAssembly PostgreSQL: seconds on a busy machine.
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'apiprofiler-migrations-'));
  for (const name of ['20261201000000_init', '20261208000000_orders'])
    await mkdir(join(root, 'prisma', 'migrations', name), { recursive: true }).then(() =>
      writeFile(join(root, 'prisma', 'migrations', name, 'migration.sql'), 'SELECT 1;'),
    );
  await writeFile(join(root, 'knexfile.js'), 'module.exports = {};');
  await mkdir(join(root, 'migrations'));
  for (const name of ['20261201_users.js', '20261208_orders.js', 'types.d.ts'])
    await writeFile(join(root, 'migrations', name), '');
  await writeFile(join(root, 'drizzle.config.ts'), 'export default {};');
  await mkdir(join(root, 'drizzle', 'meta'), { recursive: true });
  await writeFile(
    join(root, 'drizzle', 'meta', '_journal.json'),
    JSON.stringify({
      entries: [
        { idx: 0, tag: '0000_first', when: 1764547200000 },
        { idx: 1, tag: '0001_second', when: 1765152000000 },
      ],
    }),
  );
  db = await PGlite.create();
  await db.exec(`
    CREATE TABLE _prisma_migrations (migration_name text, finished_at timestamptz, rolled_back_at timestamptz);
    INSERT INTO _prisma_migrations VALUES ('20261201000000_init', now(), NULL);
    INSERT INTO _prisma_migrations VALUES ('20261208000000_orders', NULL, NULL);
    CREATE TABLE knex_migrations (name text);
    INSERT INTO knex_migrations VALUES ('20261201_users.js'), ('20261208_orders.js');
  `);
}, 30_000);

afterAll(async () => {
  await db.close();
  await rm(root, { recursive: true, force: true });
});

describe('the migrations panel', () => {
  it('finds the folders of Prisma, Knex and Drizzle in the project', () => {
    expect(
      migrationFolders(root).map((folder) => [folder.tool, folder.directory, folder.names]),
    ).toEqual([
      ['prisma', 'prisma/migrations', ['20261201000000_init', '20261208000000_orders']],
      ['knex', 'migrations', ['20261201_users.js', '20261208_orders.js']],
      ['drizzle', 'drizzle', ['0000_first', '0001_second']],
    ]);
  });

  it('tells, for each, what the database ran and what it has not', async () => {
    const sources = await readMigrations(migrationFolders(root), postgres);
    expect(sources.map(({ checkedAt: _, ...source }) => source)).toEqual([
      // A migration that did not finish is not applied.
      {
        tool: 'prisma',
        directory: 'prisma/migrations',
        applied: 1,
        pending: ['20261208000000_orders'],
        lastApplied: '20261201000000_init',
      },
      {
        tool: 'knex',
        directory: 'migrations',
        applied: 2,
        pending: [],
        lastApplied: '20261208_orders.js',
      },
      // No table yet: nothing ran.
      { tool: 'drizzle', directory: 'drizzle', applied: 0, pending: ['0000_first', '0001_second'] },
    ]);
  });

  it('reads a Drizzle migration by the time of its journal entry', async () => {
    await db.exec(`
      CREATE SCHEMA drizzle;
      CREATE TABLE drizzle.__drizzle_migrations (hash text, created_at bigint);
      INSERT INTO drizzle.__drizzle_migrations VALUES ('a1', 1764547200000);
    `);
    const [, , drizzle] = await readMigrations(migrationFolders(root), postgres);
    expect(drizzle).toMatchObject({
      applied: 1,
      pending: ['0001_second'],
      lastApplied: '0000_first',
    });
  });

  it('says why a database could not be read', async () => {
    const [prisma] = await readMigrations(migrationFolders(root), {
      dialect: 'postgresql',
      query: async () => {
        throw new Error('connection refused');
      },
    });
    expect(prisma).toMatchObject({ tool: 'prisma', pending: [], error: 'connection refused' });
  });
});

describe('the migrations of TypeORM', () => {
  it('reads them by the timestamp of their file, when the project depends on TypeORM', async () => {
    const project = await mkdtemp(join(tmpdir(), 'apiprofiler-typeorm-'));
    try {
      await writeFile(join(project, 'package.json'), '{"dependencies":{"typeorm":"0.3.0"}}');
      await mkdir(join(project, 'src', 'migrations'), { recursive: true });
      for (const name of ['1764547200000-CreateUsers.ts', '1765152000000-CreateOrders.ts'])
        await writeFile(join(project, 'src', 'migrations', name), '');
      await db.exec(`
        CREATE TABLE migrations (id serial, "timestamp" bigint, name varchar);
        INSERT INTO migrations ("timestamp", name) VALUES (1764547200000, 'CreateUsers1764547200000');
      `);
      const [typeorm] = await readMigrations(migrationFolders(project), postgres);
      expect(typeorm).toMatchObject({
        tool: 'typeorm',
        directory: 'src/migrations',
        applied: 1,
        pending: ['1765152000000-CreateOrders'],
        lastApplied: '1764547200000-CreateUsers',
      });
      // Without TypeORM among its dependencies, such files are not taken for its migrations.
      await writeFile(join(project, 'package.json'), '{"dependencies":{}}');
      expect(migrationFolders(project)).toEqual([]);
    } finally {
      await rm(project, { recursive: true, force: true });
    }
  });
});

describe('the migrations of a SQLite database', () => {
  it("reads each tool's table with SQLite's names", async () => {
    const sqlite = new Database(':memory:');
    sqlite.exec(`
      CREATE TABLE _prisma_migrations (migration_name text, finished_at text, rolled_back_at text);
      INSERT INTO _prisma_migrations VALUES ('20261201000000_init', '2026-12-01', NULL);
      CREATE TABLE __drizzle_migrations (id integer, hash text, created_at numeric);
      INSERT INTO __drizzle_migrations VALUES (1, 'a1', 1764547200000);
    `);
    const database: MigrationDatabase = {
      dialect: 'sqlite',
      query: async (statement) => sqlite.prepare(statement).all() as Record<string, unknown>[],
    };
    const sources = await readMigrations(migrationFolders(root), database);
    expect(
      sources.map(({ tool, applied, pending, error }) => [tool, applied, pending, error]),
    ).toEqual([
      ['prisma', 1, ['20261208000000_orders'], undefined],
      // No table yet: nothing ran.
      ['knex', 0, ['20261201_users.js', '20261208_orders.js'], undefined],
      ['drizzle', 1, ['0001_second'], undefined],
    ]);
    sqlite.close();
  });
});
