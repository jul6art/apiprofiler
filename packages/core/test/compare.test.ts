import { describe, expect, it } from 'vitest';
import type { Profile } from '../src/index.ts';
import { compareProfiles, emptyCounts } from '../src/index.ts';

function profile(
  collectors: Profile['collectors'],
  alerts: Profile['summary']['alerts'] = [],
): Profile {
  return {
    token: 'mxaaaaaaaaaaaa',
    schemaVersion: 1,
    type: 'request',
    traceId: null,
    parentToken: null,
    startedAt: '2026-12-08T10:00:00.000Z',
    durationMs: 10,
    summary: { method: 'GET', url: '/', status: 200, counts: emptyCounts(), alerts },
    app: { name: 'app', pid: 1, runtime: { name: 'node', version: 'v24' } },
    collectors,
    spans: [],
    alerts: [],
  };
}

const call = (url: string) => ({ method: 'GET', url, start: 0, durationMs: 1 });

describe('compareProfiles', () => {
  it('tells the outgoing calls, exceptions and logs the head has more or fewer of', () => {
    const base = profile({
      httpClient: {
        calls: [call('https://api.test/users/1?x=1'), call('https://api.test/users/1?x=2')],
      },
      logs: { entries: [{ level: 'warn', message: 'slow', source: 'console', start: 0 }] },
    });
    const head = profile(
      {
        httpClient: { calls: [call('https://api.test/users/1'), call('https://api.test/rates')] },
        logs: {
          entries: [
            { level: 'warn', message: 'slow', source: 'console', start: 0 },
            { level: 'info', message: 'started', source: 'console', start: 0 },
            { level: 'error', message: 'rates down', source: 'console', start: 0 },
          ],
        },
        exception: {
          errors: [
            { name: 'TypeError', message: 'x is undefined', stack: '', frames: [], start: 0 },
          ],
        },
      },
      ['error-log'],
    );
    expect(compareProfiles(base, head)).toMatchObject({
      callsAdded: [{ call: 'GET https://api.test/rates', count: 1 }],
      callsRemoved: [{ call: 'GET https://api.test/users/1', count: 1 }],
      newLogs: ['error: rates down'],
      newExceptions: ['TypeError: x is undefined'],
      alertsAdded: ['error-log'],
      alertsRemoved: [],
    });
  });
});
