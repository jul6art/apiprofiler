import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DbCollector, Profile } from '@apiprofiler/core';
import { FileStorage } from '@apiprofiler/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const REGISTER = fileURLToPath(new URL('../dist/register.js', import.meta.url));
const APP = fileURLToPath(new URL('./fixtures/mongoose.mjs', import.meta.url));
// A MongoDB server: a service in CI; set it to run these tests on a machine.
const MONGODB = process.env['APIPROFILER_TEST_MONGODB'];

describe.skipIf(MONGODB === undefined)('MongoDB and Mongoose, under the preload', () => {
  let directory: string;
  let profiles: Record<string, Profile>;

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), 'apiprofiler-mongoose-'));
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
      if (profile === undefined) throw new Error(`No profile for ${path}`);
      profiles[path] = profile;
    }
  }, 60_000);

  afterAll(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it("lists each Mongoose query once: the driver's, where the application called Mongoose", () => {
    const profile = profiles['/users'] as Profile;
    const { queries } = profile.collectors['db'] as DbCollector;
    expect(queries.map((query) => [query.system, query.operation])).toEqual([
      ['mongodb', 'insert'],
      ['mongodb', 'find'],
    ]);
    // The driver's statement, its values left out.
    expect(queries[1]?.statement).toContain('"filter":{"name":"?"}');
    expect(queries.map((query) => query.origin?.file)).toEqual([APP, APP]);
    // Mongoose's spans stay in the timeline, the driver's inside them.
    const find = profile.spans.find((span) => span.name === 'find users');
    expect(find).toBeDefined();
    expect(profile.spans.some((span) => span.parentId === find?.id)).toBe(true);
    // No duplicate: each query is there once. (The first insert creates the collection: on a
    // slow runner it may be a slow query.)
    expect(profile.alerts.map((alert) => alert.code)).not.toContain('duplicate-query');
  });

  it('records the queries of the driver used on its own', () => {
    const profile = profiles['/driver'] as Profile;
    const { queries } = profile.collectors['db'] as DbCollector;
    expect(queries).toMatchObject([{ system: 'mongodb', operation: 'insert' }]);
    expect(queries[0]?.origin?.file).toBe(APP);
  });
});
