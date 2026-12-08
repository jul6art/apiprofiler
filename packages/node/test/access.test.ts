import { MemoryStorage } from '@apiprofiler/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Runtime } from '../src/runtime.ts';
import { start } from '../src/runtime.ts';
import { handleProfilerRequest } from '../src/server.ts';

let runtime: Runtime;

beforeAll(() => {
  runtime = start({ storage: new MemoryStorage(), port: 7411, accessToken: 's3cret' }) as Runtime;
});
afterAll(async () => {
  await runtime.stop();
});

const ask = (path: string, headers: Record<string, string> = {}) =>
  handleProfilerRequest(
    runtime,
    new Request(`http://localhost:3000${path}`, {
      headers: { host: 'localhost:3000', ...headers },
    }),
  );

describe('the access token', () => {
  it('refuses the profiler to whoever does not give it', async () => {
    const response = await ask('/_profiler/');
    expect(response?.status).toBe(401);
    expect((await ask('/_profiler/', { authorization: 'Bearer wrong' }))?.status).toBe(401);
    expect(
      (await ask('/_profiler/api/profiles', { cookie: 'apiprofiler_access=wrong' }))?.status,
    ).toBe(401);
  });

  it('lets an agent in with Authorization: Bearer', async () => {
    expect((await ask('/_profiler/', { authorization: 'Bearer s3cret' }))?.status).toBe(200);
  });

  it('sets a cookie for a browser given ?access_token= once', async () => {
    const response = await ask('/_profiler/latest?access_token=s3cret&x=1');
    expect(response?.status).toBe(303);
    expect(response?.headers.get('location')).toBe('/_profiler/latest?x=1');
    expect(response?.headers.get('set-cookie')).toBe(
      'apiprofiler_access=s3cret; Path=/_profiler; HttpOnly; SameSite=Strict',
    );
    expect(
      (await ask('/_profiler/api/profiles', { cookie: 'theme=dark; apiprofiler_access=s3cret' }))
        ?.status,
    ).toBe(200);
    expect((await ask('/_profiler/?access_token=nope'))?.status).toBe(401);
  });

  it('still refuses a foreign host, token or not', async () => {
    const response = await handleProfilerRequest(
      runtime,
      new Request('http://evil.test/_profiler/', {
        headers: { host: 'evil.test', authorization: 'Bearer s3cret' },
      }),
    );
    expect(response?.status).toBe(403);
  });
});
