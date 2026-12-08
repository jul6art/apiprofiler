import { createTokenGenerator, MemoryStorage } from '@apiprofiler/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Runtime } from '../src/runtime.ts';
import { start } from '../src/runtime.ts';
import { profileOf } from '../src/testing.ts';
import { listen } from './helpers.ts';

const storage = new MemoryStorage();
let runtime: Runtime;
let app: Awaited<ReturnType<typeof listen>>;

beforeAll(async () => {
  runtime = start({ storage, port: 7412 }) as Runtime;
  app = await listen((_request, response) => {
    response.setHeader('content-type', 'application/json');
    response.end('{"ok":true}');
  });
});

afterAll(async () => {
  await app.close();
  await runtime.stop();
});

describe('profileOf', () => {
  it("waits for a fetch response's profile, in the running profiler's storage", async () => {
    const response = await fetch(`${app.url}/orders?page=2`);
    await response.text();
    const profile = await profileOf(response);
    expect(profile.token).toBe(response.headers.get('x-debug-token'));
    expect(profile.summary).toMatchObject({ method: 'GET', url: '/orders?page=2', status: 200 });
  });

  it('reads the headers of supertest and inject() responses, or a token', async () => {
    const response = await fetch(`${app.url}/users`);
    await response.text();
    const token = response.headers.get('x-debug-token') as string;
    for (const value of [
      { headers: { 'x-debug-token': token } },
      { headers: { 'x-debug-token': [token] } },
      token,
    ]) {
      expect((await profileOf(value)).token).toBe(token);
    }
  });

  it('says why when there is no profile', async () => {
    await expect(profileOf({ headers: {} })).rejects.toThrow(/no X-Debug-Token header/);
    await expect(profileOf('../../etc/passwd')).rejects.toThrow(/Not a profile token/);
    const never = createTokenGenerator()();
    await expect(profileOf(never, { timeoutMs: 30 })).rejects.toThrow(
      `The profile ${never} was not written within 30 ms.`,
    );
  });
});
