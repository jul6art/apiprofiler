import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { cp, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DbCollector, Profile } from '@apiprofiler/core';
import { FileStorage } from '@apiprofiler/core';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const REGISTER = fileURLToPath(new URL('../dist/register.js', import.meta.url));
const APP = fileURLToPath(new URL('./fixtures/postgres-js.mjs', import.meta.url));
/** postgres.js 3, installed as postgres3 next to version 4. */
const VERSION_3 = fileURLToPath(new URL('../../../node_modules/postgres3', import.meta.url));

/** The line of the fixture that holds a text. */
function lineOf(text: string): number {
  return (
    readFileSync(APP, 'utf8')
      .split('\n')
      .findIndex((line) => line.includes(text)) + 1
  );
}

let db: PGlite;
let socket: PGLiteSocketServer;
let url: string;
let directory: string;

// PGlite starts a WebAssembly PostgreSQL: seconds on a busy machine.
beforeAll(async () => {
  db = await PGlite.create();
  socket = new PGLiteSocketServer({ db, port: 0, host: '127.0.0.1' });
  await socket.start();
  url = `postgres://postgres@${socket.getServerConn()}/postgres`;
  directory = await mkdtemp(join(tmpdir(), 'apiprofiler-postgres-js-'));
}, 30_000);

afterAll(async () => {
  await socket.stop();
  await db.close();
  await rm(directory, { recursive: true, force: true });
});

interface Explained {
  readonly plans: readonly (string | undefined)[];
  /** The rows of the table after the plans: EXPLAIN runs nothing. */
  readonly count: number;
}

/** Runs the fixture under the preload; returns its profiles by path, and the plans it asked. */
async function run(app: string, port: number): Promise<[Record<string, Profile>, Explained]> {
  const profiles = join(directory, 'profiles');
  const child = spawn(process.execPath, ['--import', REGISTER, app], {
    env: {
      ...process.env,
      APIPROFILER_DIR: profiles,
      APIPROFILER_TEST_POSTGRES: url,
      APIPROFILER_PORT: String(port),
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
  const lines = stdout.trim().split('\n');
  const tokens = JSON.parse(lines.at(-1) ?? '{}') as Record<string, string>;
  const explained = JSON.parse(lines.at(-2) ?? '{}') as Explained;
  const storage = new FileStorage({ directory: profiles });
  const found: Record<string, Profile> = {};
  for (const [path, token] of Object.entries(tokens)) {
    const profile = await storage.read(token);
    if (profile === undefined) throw new Error(`No profile for ${path}:\n${stderr}`);
    found[path] = profile;
  }
  return [found, explained];
}

function queries(profile: Profile | undefined): DbCollector['queries'] {
  if (profile === undefined) throw new Error('No profile');
  return (profile.collectors['db'] as DbCollector).queries;
}

describe.each([
  ['4', 7436, async () => APP],
  [
    '3',
    7437,
    async () => {
      // Version 3 under its own name, in a project of its own.
      const project = join(directory, 'v3');
      await mkdir(join(project, 'node_modules'), { recursive: true });
      await cp(VERSION_3, join(project, 'node_modules', 'postgres'), { recursive: true });
      await cp(APP, join(project, 'app.mjs'));
      return join(project, 'app.mjs');
    },
  ],
])('postgres.js %s, under the preload', (_version, port, app) => {
  let profiles: Record<string, Profile>;
  let explained: Explained;

  beforeAll(async () => {
    [profiles, explained] = await run(await app(), port);
  }, 60_000);

  it('lists its queries with their parameters, rows, errors and the line that built them', () => {
    const listed = queries(profiles['/users']);
    expect(listed.map(({ system, statement, rows }) => [system, statement, rows])).toEqual([
      ['postgresql', 'INSERT INTO users (name) VALUES ($1)', 0],
      ['postgresql', 'SELECT id, name FROM users WHERE name = $1', 1],
      ['postgresql', 'SELECT count(*) FROM users WHERE id > $1', 1],
      ['postgresql', 'SELECT * FROM missing', undefined],
    ]);
    // Version 3 sends its parameters as text.
    expect(listed.map(({ params }) => params?.map(String))).toEqual([
      ['Ada'],
      ['Ada'],
      ['0'],
      undefined,
    ]);
    expect(listed[3]?.error).toMatch(/relation "missing" does not exist/);
    expect(listed.map(({ origin }) => origin?.line)).toEqual([
      lineOf('INSERT INTO users'),
      lineOf('SELECT id, name'),
      lineOf('sql.unsafe'),
      lineOf('FROM missing'),
    ]);
  });

  it("explains its queries through the application's sql, without running them", () => {
    const [insert, select] = explained.plans;
    expect(insert).toMatch(/Insert on users/);
    expect(select).toMatch(/users/);
    // The fixture inserted one row; EXPLAIN added none.
    expect(explained.count).toBe(1);
  });

  it('finds the N+1 of a loop over postgres.js', () => {
    const profile = profiles['/loop'] as Profile;
    expect(queries(profile)).toHaveLength(5);
    expect(profile.alerts.map(({ code }) => code)).toContain('n+1');
  });
});
