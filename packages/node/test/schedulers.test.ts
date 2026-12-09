import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DbCollector, ExceptionCollector, LogsCollector, Profile } from '@apiprofiler/core';
import { FileStorage } from '@apiprofiler/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runFixture } from './helpers.ts';

const APP = fileURLToPath(new URL('./fixtures/schedulers.mjs', import.meta.url));

describe('scheduled tasks, under the preload', () => {
  let directory: string;
  let profiles: Profile[];

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), 'apiprofiler-schedulers-'));
    await runFixture(APP, directory);
    const storage = new FileStorage({ directory });
    profiles = [];
    for (const header of await storage.list()) {
      const profile = await storage.read(header.token);
      if (profile !== undefined) profiles.push(profile);
    }
  }, 60_000);

  afterAll(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  function runsOf(name: string): Profile[] {
    return profiles.filter((profile) => profile.summary.name === name);
  }

  function firstRun(name: string): Profile {
    const [run] = runsOf(name);
    if (run === undefined) throw new Error(`No run of ${name}`);
    return run;
  }

  it('gives each run of a job its own schedule profile, with what it did', () => {
    for (const name of ['cron cleanup', 'cron digest', 'cron ping', 'schedule report']) {
      const runs = runsOf(name);
      expect(runs.length, name).toBeGreaterThanOrEqual(1);
      for (const run of runs) {
        expect(run.type).toBe('schedule');
        expect((run.collectors['db'] as DbCollector).queries).toHaveLength(1);
      }
    }
    expect(profiles.every((profile) => profile.type === 'schedule')).toBe(true);
  });

  it('closes the profile of an async task once it settles', () => {
    const run = firstRun('cron cleanup');
    expect(run.durationMs).toBeGreaterThanOrEqual(15);
    const { entries } = run.collectors['logs'] as LogsCollector;
    expect(entries.map((entry) => entry.message)).toContain('cleanup done');
  });

  it("records a task's error, which still reaches the scheduler", () => {
    const run = firstRun('schedule report');
    const { errors } = run.collectors['exception'] as ExceptionCollector;
    expect(errors.map((error) => error.message)).toContain('the report failed');
  });
});
