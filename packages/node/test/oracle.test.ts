import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DbCollector, Profile } from '@apiprofiler/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runFixture } from './helpers.ts';

const APP = fileURLToPath(new URL('./fixtures/oracle.mjs', import.meta.url));
// An Oracle database: a job of its own in CI; set it to run these tests on a machine.
const ORACLE = process.env['APIPROFILER_TEST_ORACLE'];

describe.skipIf(ORACLE === undefined)('Oracle, under the preload', () => {
  let directory: string;
  let profile: Profile;

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), 'apiprofiler-oracle-'));
    const profiles = await runFixture(APP, directory);
    const found = profiles['/orders'];
    if (found === undefined) throw new Error('No profile for /orders');
    profile = found;
  }, 120_000);

  afterAll(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it('lists the queries of an oracledb pool, with their values and their line', () => {
    const { queries } = profile.collectors['db'] as DbCollector;
    // Taking and giving back the connection are not queries.
    expect(queries).toHaveLength(6);
    expect(queries.every((query) => query.system === 'oracle.db')).toBe(true);
    expect(queries[0]?.statement).toMatch(/^SELECT id FROM orders_\d+ ORDER BY id$/);
    // The instrumentation gives the values as text.
    expect(queries.slice(1).map((query) => query.params)).toEqual([
      ['1'],
      ['2'],
      ['3'],
      ['4'],
      ['5'],
    ]);
    const source = readFileSync(APP, 'utf8').split('\n');
    const line = source.findIndex((text) => text.includes('WHERE id = :id')) + 1;
    expect(queries[1]?.origin).toMatchObject({ file: APP, line });
  });

  it('finds the N+1 of the loop', () => {
    expect(profile.summary.alerts).toContain('n+1');
  });
});
