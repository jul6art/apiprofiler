import { describe, expect, it } from 'vitest';
import { callPattern } from '../src/diagnose.ts';
import type { HttpClientCollector } from '../src/index.ts';
import { createTestRecorder } from './helpers.ts';

describe('callPattern', () => {
  it('replaces the ids of a path and leaves the query out', () => {
    expect(callPattern('get', 'https://api.test/users/42/orders?page=2')).toBe(
      'GET https://api.test/users/{id}/orders',
    );
    expect(
      callPattern('GET', 'https://api.test/carts/0b1f3c5e-9d2a-4f6b-8c7d-1e2f3a4b5c6d/items'),
    ).toBe('GET https://api.test/carts/{id}/items');
    expect(callPattern('GET', 'https://api.test/files/a8F3kL0pQ9zX2vB7mN4c')).toBe(
      'GET https://api.test/files/{id}',
    );
    expect(callPattern('GET', 'https://api.test/users/me')).toBe('GET https://api.test/users/me');
  });
});

describe('the alerts of outgoing calls', () => {
  it('finds a loop over a list, and the same GET sent twice', async () => {
    const { recorder, storage, clock } = createTestRecorder();
    const profile = recorder.open({ type: 'request' });
    const call = (url: string, method = 'GET') =>
      profile.addHttpCall({ method, url, status: 200, startTime: clock.now, durationMs: 10 });
    for (let id = 1; id <= 5; id++) call(`https://users.test/users/${id}`);
    call('https://rates.test/eur');
    call('https://rates.test/eur');
    // A POST sent twice is two actions, not a duplicate.
    call('https://hooks.test/notify', 'POST');
    call('https://hooks.test/notify', 'POST');
    profile.end();
    await recorder.flush();
    const stored = await storage.read(profile.token);
    if (stored === undefined) throw new Error('The profile was not written');
    expect((stored.collectors['httpClient'] as HttpClientCollector).calls).toHaveLength(9);
    expect(
      stored.alerts.map((alert) => [
        alert.code,
        alert.evidence['pattern'] ?? alert.evidence['call'],
      ]),
    ).toEqual([
      ['http-loop', 'GET https://users.test/users/{id}'],
      ['duplicate-http-call', 'GET https://rates.test/eur'],
    ]);
  });
});

describe('the alerts of the cache and of the response', () => {
  it('finds a cache command run once per id, and a response too large', async () => {
    const { recorder, storage, clock } = createTestRecorder({
      thresholds: { largeResponseBytes: 1000 },
    });
    const profile = recorder.open({ type: 'request' });
    for (let id = 1; id <= 5; id++)
      profile.addCacheCall({
        system: 'redis',
        operation: 'get',
        statement: `get user:${id}:profile`,
        startTime: clock.now,
        durationMs: 1,
      });
    profile.addCacheCall({
      system: 'redis',
      operation: 'get',
      statement: 'get settings',
      startTime: clock.now,
      durationMs: 1,
    });
    profile.addSerialization({
      serializer: 'JSON.stringify',
      shape: 'array of 900',
      bytes: 25_000,
      startTime: clock.now,
      durationMs: 2,
    });
    profile.end();
    await recorder.flush();
    const stored = await storage.read(profile.token);
    if (stored === undefined) throw new Error('The profile was not written');
    expect(
      stored.alerts.map((alert) => [
        alert.code,
        alert.evidence['pattern'] ?? alert.evidence['bytes'],
      ]),
    ).toEqual([
      ['cache-loop', 'GET user:{id}:profile'],
      ['large-response', 25_000],
    ]);
    expect(stored.alerts[1]?.message).toBe(
      'The response is 25 kB of serialized data (array of 900): a page of it, or fewer fields, would answer faster.',
    );
  });
});
