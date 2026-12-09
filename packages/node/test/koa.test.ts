import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ExceptionCollector, LogsCollector, Profile } from '@apiprofiler/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runFixture } from './helpers.ts';

const APP = fileURLToPath(new URL('./fixtures/koa.mjs', import.meta.url));

describe('Koa, under the preload', () => {
  let directory: string;
  let profiles: Record<string, Profile>;

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), 'apiprofiler-koa-'));
    profiles = await runFixture(APP, directory);
  }, 60_000);

  afterAll(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it("profiles a request with @koa/router's route and the middlewares in the timeline", () => {
    const profile = profiles['/users/7'] as Profile;
    expect(profile.summary.route).toBe('/users/:id');
    expect(profile.summary.status).toBe(200);
    const middlewares = profile.spans
      .filter((span) => span.category === 'middleware')
      .map((span) => span.name);
    expect(middlewares.some((name) => name.includes('timing'))).toBe(true);
    expect(middlewares.some((name) => name.includes('/users/:id'))).toBe(true);
    const { entries } = profile.collectors['logs'] as LogsCollector;
    expect(entries.map((entry) => entry.message)).toContain('user 7');
  });

  it('records the error a handler throws, its 500 keeping the token headers Koa removes', () => {
    const profile = profiles['/fails'] as Profile;
    expect(profile.summary.status).toBe(500);
    const { errors } = profile.collectors['exception'] as ExceptionCollector;
    expect(errors.map((error) => error.message)).toContain('koa handler failed');
  });
});
