import type { IncomingMessage } from 'node:http';
import { describe, expect, it } from 'vitest';
import { isIgnored, resolveEnabled, resolveOptions } from '../src/options.ts';

const request = (url: string, method = 'GET', headers: Record<string, string> = {}) =>
  ({ url, method, headers }) as unknown as IncomingMessage;

describe('resolveEnabled', () => {
  it('is on outside production, unless switched off', () => {
    expect(resolveEnabled(undefined, {})).toBe(true);
    expect(resolveEnabled(undefined, { NODE_ENV: 'development' })).toBe(true);
    expect(resolveEnabled(false, {})).toBe(false);
    expect(resolveEnabled(undefined, { APIPROFILER_ENABLED: '0' })).toBe(false);
  });

  it('is off in production unless enabled with an access token', () => {
    expect(resolveEnabled(undefined, { NODE_ENV: 'production' })).toBe(false);
    expect(resolveEnabled(true, { NODE_ENV: 'production', APIPROFILER_TOKEN: 't' })).toBe(true);
    expect(
      resolveEnabled(undefined, {
        NODE_ENV: 'production',
        APIPROFILER_ENABLED: '1',
        APIPROFILER_TOKEN: 't',
      }),
    ).toBe(true);
    expect(() =>
      resolveEnabled(undefined, { NODE_ENV: 'production', APIPROFILER_ENABLED: '1' }),
    ).toThrow(/access token/);
  });
});

describe('ignore rules', () => {
  const { ignore } = resolveOptions(
    { ignore: ['/internal', /^\/metrics$/, (r) => r.url === '/custom'] },
    {},
  );

  it('ignores the profiler, static files, health probes and CORS preflights', () => {
    for (const url of [
      '/_profiler',
      '/_profiler/abc',
      '/app.js',
      '/logo.PNG?v=2',
      '/favicon.ico',
      '/healthz',
      '/ping',
    ]) {
      expect(isIgnored(request(url), ignore)).toBe(true);
    }
    expect(
      isIgnored(request('/api', 'OPTIONS', { 'access-control-request-method': 'POST' }), ignore),
    ).toBe(true);
  });

  it('applies the rules of the user', () => {
    expect(isIgnored(request('/internal/x'), ignore)).toBe(true);
    expect(isIgnored(request('/metrics'), ignore)).toBe(true);
    expect(isIgnored(request('/custom'), ignore)).toBe(true);
  });

  it('profiles everything else', () => {
    for (const url of ['/', '/api/orders', '/_profilerx', '/health/details', '/assets']) {
      expect(isIgnored(request(url), ignore)).toBe(false);
    }
    expect(isIgnored(request('/api', 'OPTIONS'), ignore)).toBe(false);
  });

  it('normalizes the path and reads the port from the environment', () => {
    expect(resolveOptions({ path: 'debug/' }, {}).path).toBe('/debug');
    expect(resolveOptions({}, { APIPROFILER_PORT: '9000' }).port).toBe(9000);
    expect(resolveOptions({}, { APIPROFILER_PORT: 'nope' }).port).toBe(7357);
  });
});

describe('the collectors option', () => {
  it('lists the panels turned off', () => {
    expect(resolveOptions({}, {}).disabledCollectors).toEqual([]);
    expect(
      resolveOptions({ collectors: { graphql: false, cache: false, db: true } }, {})
        .disabledCollectors,
    ).toEqual(['graphql', 'cache']);
  });
});
