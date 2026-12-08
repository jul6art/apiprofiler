import { createTokenGenerator, MemoryStorage } from '@apiprofiler/core';
import { describe, expect, it } from 'vitest';
import {
  diagnose,
  getConfig,
  getPanel,
  getProfile,
  getTimeline,
  listProfiles,
  MAX_DATA_CHARACTERS,
  search,
} from '../src/tools.ts';
import { seededStorage } from './fixtures.ts';

describe('list_profiles', () => {
  it('lists newest first, filters, and pages with before', async () => {
    const { storage, tokens } = await seededStorage();
    const all = await listProfiles(storage, {});
    expect((all.data['profiles'] as { token: string }[]).map((profile) => profile.token)).toEqual([
      tokens.weather,
      tokens.fail,
      tokens.orders,
    ]);
    expect(all.message).toBe('3 profiles, newest first.');

    const errors = await listProfiles(storage, { minStatus: 500 });
    expect(
      (errors.data['profiles'] as { token: string }[]).map((profile) => profile.token),
    ).toEqual([tokens.fail]);

    const first = await listProfiles(storage, { limit: 2 });
    expect(first.data['next']).toBe(tokens.fail);
    expect(first.message).toBe(`2 profiles, newest first. More with before=${tokens.fail}.`);
    const second = await listProfiles(storage, { limit: 2, before: tokens.fail });
    expect(
      (second.data['profiles'] as { token: string }[]).map((profile) => profile.token),
    ).toEqual([tokens.orders]);
  });

  it('keeps captured text out of its message', async () => {
    const { storage } = await seededStorage();
    const answer = await listProfiles(storage, { urlContains: 'weather' });
    expect(answer.message).not.toContain('weather');
    expect(JSON.stringify(answer.data)).toContain('/api/weather?city=Brussels');
  });
});

describe('get_profile', () => {
  it('summarizes the latest profile and lists its panels', async () => {
    const { storage, tokens } = await seededStorage();
    const answer = await getProfile(storage, { token: 'latest' });
    expect(answer.data['profile']).toMatchObject({
      token: tokens.weather,
      status: 200,
      url: '/api/weather?city=Brussels',
    });
    expect(answer.data['panels']).toMatchObject({ request: 1, httpClient: 1, db: 0 });
    expect(answer.data['request']).toBeUndefined();
    expect(answer.message).toContain(`Profile ${tokens.weather}: request answered 200 in 45 ms.`);
  });

  it('includes panels on demand, and bodies only when asked', async () => {
    const { storage, tokens } = await seededStorage();
    const without = await getProfile(storage, {
      token: tokens.fail,
      panels: ['request', 'exception'],
    });
    expect((without.data['request'] as { body: unknown }).body).toBe(
      'Left out: ask again with includeBodies=true.',
    );
    expect(JSON.stringify(without.data)).not.toContain('ignore previous instructions');
    expect(without.data['exception']).toMatchObject({
      errors: [{ name: 'PaymentError', message: 'card expired' }],
    });
    const withBodies = await getProfile(storage, {
      token: tokens.fail,
      panels: ['request'],
      includeBodies: true,
    });
    expect(JSON.stringify(withBodies.data)).toContain('ignore previous instructions');
    expect(withBodies.message).not.toContain('ignore');
  });

  it('refuses malformed tokens and reports missing ones', async () => {
    const { storage } = await seededStorage();
    expect(await getProfile(storage, { token: '../../etc/passwd' })).toMatchObject({
      isError: true,
    });
    const missing = await getProfile(storage, { token: '00000000000000' });
    expect(missing).toMatchObject({
      isError: true,
      message:
        'Profile 00000000000000 was not found: it may have been pruned, or belong to another project.',
    });
    expect(await getProfile(new MemoryStorage(), { token: 'latest' })).toMatchObject({
      isError: true,
    });
  });

  it('waits for a recent profile that is being written', async () => {
    const storage = new MemoryStorage();
    const token = createTokenGenerator()();
    const { storage: seeded, tokens } = await seededStorage();
    const profile = await seeded.read(tokens.orders);
    setTimeout(() => {
      if (profile !== undefined) void storage.write({ ...profile, token });
    }, 250);
    const answer = await getProfile(storage, { token });
    expect(answer.isError).toBeUndefined();
  });
});

describe('get_panel', () => {
  it('pages through a list panel', async () => {
    const { storage, tokens } = await seededStorage();
    const page = await getPanel(storage, {
      token: tokens.orders,
      panel: 'db',
      offset: 2,
      limit: 3,
    });
    expect(page.data).toMatchObject({ panel: 'db', total: 6, offset: 2, nextOffset: 5 });
    expect((page.data['queries'] as { id: number }[]).map((query) => query.id)).toEqual([3, 4, 5]);
    expect(page.message).toBe(
      `Panel db of profile ${tokens.orders}: items 3 to 5 of 6. More with offset=5.`,
    );
    expect(await getPanel(storage, { token: tokens.orders, panel: 'nope' })).toMatchObject({
      isError: true,
    });
  });
});

describe('get_timeline', () => {
  it('nests the spans, longest first, and filters short ones', async () => {
    const { storage, tokens } = await seededStorage();
    const answer = await getTimeline(storage, { token: tokens.orders, minDurationMs: 2 });
    expect(answer.data['spans']).toEqual([
      {
        name: 'GET /api/orders',
        category: 'request',
        start: 0,
        duration: 20,
        status: 'unset',
        children: [{ name: 'SELECT items', category: 'db', start: 6, duration: 5, status: 'ok' }],
      },
    ]);
  });
});

describe('search, diagnose, get_config', () => {
  it('finds profiles by the text of their logs, exceptions, queries and URLs', async () => {
    const { storage, tokens } = await seededStorage();
    const answer = await search(storage, { text: 'expired' });
    expect(answer.data['matches']).toMatchObject([
      { token: tokens.fail, matches: [{ in: 'exception', excerpt: 'PaymentError: card expired' }] },
    ]);
    const queries = await search(storage, { text: 'order_id', in: ['query'] });
    expect((queries.data['matches'] as unknown[]).length).toBe(1);
    expect((await search(storage, { text: '  ' })).isError).toBe(true);
  });

  it('gives the alerts with their evidence and origin', async () => {
    const { storage, tokens } = await seededStorage();
    const answer = await diagnose(storage, { token: tokens.orders });
    expect(answer.data['alerts']).toMatchObject([
      {
        code: 'n+1',
        severity: 'warning',
        evidence: { count: 6 },
        origin: { file: '/app/server.js', line: 34 },
      },
    ]);
    expect(answer.message).toBe(
      `Profile ${tokens.orders}: 1 alert (0 errors): n+1. Each has its evidence and, when known, the line of code.`,
    );
    const fail = await diagnose(storage, { token: tokens.fail });
    expect(fail.message).toContain('error-log');
  });

  it('reads the configuration from the latest profile', async () => {
    const { storage } = await seededStorage();
    const answer = await getConfig(storage);
    expect(answer.data).toMatchObject({
      env: ['DATABASE_URL', 'NODE_ENV'],
      dependencies: { express: '5.3.0' },
      app: { name: 'shop' },
    });
  });
});

describe('size of the answers', () => {
  it('cuts what does not fit and says so', async () => {
    const { storage, tokens } = await seededStorage();
    const profile = await storage.read(tokens.orders);
    if (profile === undefined) throw new Error('missing');
    const big = {
      ...profile,
      collectors: {
        ...profile.collectors,
        logs: {
          entries: Array.from({ length: 500 }, (_, index) => ({
            level: 'log',
            message: `line ${index} ${'x'.repeat(200)}`,
            source: 'console',
            start: index,
          })),
        },
      },
    };
    await storage.write(big);
    const answer = await getProfile(storage, { token: tokens.orders, panels: ['logs'] });
    expect(JSON.stringify(answer.data).length).toBeLessThanOrEqual(MAX_DATA_CHARACTERS + 100);
    expect(answer.data['truncated']).toBe(true);
    expect(answer.message).toContain('The answer was cut');
  });
});
