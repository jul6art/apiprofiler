import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DbCollector, Profile } from '@apiprofiler/core';
import { FileStorage } from '@apiprofiler/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { explainPlan } from '../src/otel/explain.ts';
import { SqliteInstrumentation, watchNodeSqlite } from '../src/otel/sqlite.ts';
import { runFixture } from './helpers.ts';

const REGISTER = fileURLToPath(new URL('../dist/register.js', import.meta.url));
const APP = fileURLToPath(new URL('./fixtures/sqlite.mjs', import.meta.url));
const require = createRequire(import.meta.url);

/** The line of the fixture that holds a text. */
function lineOf(text: string): number {
  return (
    readFileSync(APP, 'utf8')
      .split('\n')
      .findIndex((line) => line.includes(text)) + 1
  );
}

describe('SQLite, under the preload', () => {
  let directory: string;
  let profiles: Record<string, Profile>;

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), 'apiprofiler-sqlite-'));
    const storage = new FileStorage({ directory });
    const child = spawn(process.execPath, ['--import', REGISTER, APP], {
      env: { ...process.env, APIPROFILER_DIR: directory, NODE_ENV: 'development' },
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
    const tokens = JSON.parse(stdout.trim().split('\n').at(-1) ?? '{}') as Record<string, string>;
    profiles = {};
    for (const [path, token] of Object.entries(tokens)) {
      const profile = await storage.read(token);
      if (profile === undefined) throw new Error(`No profile for ${path}:\n${stderr}`);
      profiles[path] = profile;
    }
  }, 60_000);

  afterAll(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  function queries(path: string): DbCollector['queries'] {
    return ((profiles[path] as Profile).collectors['db'] as DbCollector).queries;
  }

  it("lists better-sqlite3's statements with their parameters, rows and line", () => {
    const listed = queries('/better');
    expect(
      listed.map(({ system, statement, params, rows }) => [system, statement, params, rows]),
    ).toEqual([
      ['sqlite', 'SELECT * FROM users WHERE name = @name', [{ name: 'Ada' }], 1],
      ['sqlite', 'SELECT id FROM users WHERE id > ?', [0], 1],
      // An iteration, timed until it is done.
      ['sqlite', 'SELECT * FROM users', undefined, 1],
      ['sqlite', 'SELECT * FROM users WHERE id = ?', [1, 2], undefined],
    ]);
    expect(listed[3]?.error).toMatch(/Too many parameter values/);
    for (const query of listed) {
      expect(query.database).toBe(':memory:');
      expect(query.origin?.file).toMatch(/fixtures\/sqlite\.mjs$/);
    }
    expect(listed[0]?.origin?.line).toBe(lineOf('WHERE name = @name'));
  });

  it("lists node:sqlite's statements, tagged templates included", () => {
    const listed = queries('/native');
    const expected: unknown[][] = [
      ['INSERT INTO orders (user_id) VALUES (?)', [1], undefined],
      ['SELECT * FROM orders WHERE user_id = :user', [{ user: 1 }], 1],
    ];
    // Node 24's tag stores.
    if (listed.length === 3) expected.push(['SELECT id FROM orders WHERE id = ?', [1], 1]);
    expect(listed.map(({ statement, params, rows }) => [statement, params, rows])).toEqual(
      expected,
    );
    expect(listed[1]?.origin?.line).toBe(lineOf('WHERE user_id = :user'));
  });
});

describe('the profiles kept in SQLite', () => {
  it('go to one database with APIPROFILER_STORAGE=sqlite, read back as files are', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'apiprofiler-sqlite-storage-'));
    try {
      const profiles = await runFixture(APP, directory, { APIPROFILER_STORAGE: 'sqlite' });
      const better = profiles['/better'];
      if (better === undefined) throw new Error('No profile for /better');
      expect((better.collectors['db'] as DbCollector).queries).toHaveLength(4);
      const files = await readdir(directory);
      expect(files).toContain('profiles.db');
      expect(files.filter((name) => name.endsWith('.json'))).toEqual([]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, 60_000);
});

describe('@libsql/client, under the preload', () => {
  it("lists a local database's statements through libsql, with the line that asked", async () => {
    const directory = await mkdtemp(join(tmpdir(), 'apiprofiler-libsql-'));
    try {
      const app = fileURLToPath(new URL('./fixtures/libsql.mjs', import.meta.url));
      const { '/notes': profile } = await runFixture(app, directory);
      if (profile === undefined) throw new Error('No profile for /notes');
      const { queries } = profile.collectors['db'] as DbCollector;
      const source = readFileSync(app, 'utf8').split('\n');
      const line = (text: string): number => source.findIndex((row) => row.includes(text)) + 1;
      expect(
        queries.map(({ system, statement, params, rows, origin }) => [
          system,
          statement,
          params,
          rows,
          origin?.line,
        ]),
      ).toEqual([
        [
          'sqlite',
          'INSERT INTO notes (body) VALUES (?)',
          ['first'],
          undefined,
          line('INSERT INTO'),
        ],
        ['sqlite', 'SELECT * FROM notes WHERE id = ?', [1], 1, line('SELECT * FROM')],
      ]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, 60_000);
});

describe('EXPLAIN QUERY PLAN', () => {
  it('needs a database the application used', async () => {
    await expect(
      explainPlan({ system: 'sqlite', statement: 'SELECT 1', params: [] }),
    ).rejects.toThrow(/No SQLite database/);
  });

  it('gives the plan of a better-sqlite3 query, on its database, without running it', async () => {
    const Database = require('better-sqlite3') as new (
      file: string,
    ) => {
      exec(source: string): void;
      prepare(source: string): { get(...params: unknown[]): unknown };
    };
    // What the preload does when the application loads better-sqlite3.
    const definition = new SqliteInstrumentation()
      .getModuleDefinitions()
      .find(({ name }) => name === 'better-sqlite3');
    definition?.patch?.(Database);
    const db = new Database(':memory:');
    db.exec(
      'CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT); CREATE INDEX by_name ON users (name)',
    );
    db.prepare('SELECT 1').get();
    const plan = await explainPlan({
      system: 'sqlite',
      statement: 'SELECT * FROM users WHERE name = @name;',
      params: [{ name: 'Ada' }],
      database: ':memory:',
    });
    expect(plan).toMatch(/SEARCH users USING (?:COVERING )?INDEX by_name/);
    // EXPLAIN QUERY PLAN runs nothing.
    db.exec("INSERT INTO users (name) VALUES ('Ada')");
    await explainPlan({ system: 'sqlite', statement: 'DELETE FROM users', params: [] });
    expect(db.prepare('SELECT count(*) AS n FROM users').get()).toEqual({ n: 1 });
    await expect(
      explainPlan({ system: 'sqlite', statement: 'SELECT 1; DROP TABLE users', params: [] }),
    ).rejects.toThrow(/more than one statement/);
  });

  it('gives the plan of a node:sqlite query', async () => {
    const sqlite = require('node:sqlite') as typeof import('node:sqlite');
    watchNodeSqlite(sqlite);
    const db = new sqlite.DatabaseSync(':memory:');
    db.exec('CREATE TABLE orders (id INTEGER PRIMARY KEY, user_id INTEGER)');
    db.prepare('SELECT 1').get();
    const plan = await explainPlan({
      system: 'sqlite',
      statement: 'SELECT * FROM orders WHERE id = ?',
      params: [3],
    });
    expect(plan).toMatch(/SEARCH orders USING INTEGER PRIMARY KEY/);
  });

  it('gives the plan of a libsql query', async () => {
    const Libsql = require('libsql') as new (
      file: string,
    ) => { exec(source: string): void; prepare(source: string): { get(): unknown } };
    new SqliteInstrumentation()
      .getModuleDefinitions()
      .find(({ name }) => name === 'libsql')
      ?.patch?.(Libsql);
    const db = new Libsql(':memory:');
    db.exec('CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT)');
    db.prepare('SELECT 1').get();
    const plan = await explainPlan({
      system: 'sqlite',
      statement: 'SELECT * FROM notes WHERE id = ?',
      params: [1],
    });
    expect(plan).toMatch(/SEARCH notes USING INTEGER PRIMARY KEY/);
  });

  it('refuses a database it cannot read', async () => {
    await expect(explainPlan({ system: 'mongodb', statement: 'find', params: [] })).rejects.toThrow(
      /Only PostgreSQL, MySQL and SQLite/,
    );
  });
});
