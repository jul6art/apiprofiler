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
