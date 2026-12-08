import { MemoryStorage } from '@apiprofiler/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Runtime } from '../src/runtime.ts';
import { start } from '../src/runtime.ts';
import { handleProfilerRequest } from '../src/server.ts';
import { listen, waitForProfile } from './helpers.ts';

const storage = new MemoryStorage();
let runtime: Runtime;
let app: Awaited<ReturnType<typeof listen>>;

beforeAll(async () => {
  runtime = start({ storage, port: 7423, mcp: { actions: true } }) as Runtime;
  app = await listen((request, response) => {
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ cookie: request.headers.cookie ?? null }));
  });
});

afterAll(async () => {
  await app.close();
  await runtime.stop();
});

async function replay(token: string): Promise<Response> {
  const answer = await handleProfilerRequest(
    runtime,
    new Request(`http://localhost/_profiler/api/profiles/${token}/replay`, {
      method: 'POST',
      headers: { host: 'localhost' },
    }),
  );
  if (answer === undefined) throw new Error('The profiler did not answer');
  return answer;
}

describe('the replay route of the request panel', () => {
  it('sends a recorded request again, without its cookies, and gives the new profile', async () => {
    const first = await fetch(`${app.url}/orders?page=2`, { headers: { cookie: 'sid=secret' } });
    await first.text();
    const token = first.headers.get('x-debug-token') as string;
    await waitForProfile(storage, token);
    const answer = await replay(token);
    expect(answer.status).toBe(200);
    const body = (await answer.json()) as { token: string; status: number; leftOut: string[] };
    expect(body).toMatchObject({ status: 200, leftOut: ['cookie'] });
    const replayed = await waitForProfile(storage, body.token);
    expect(replayed.summary.url).toBe('/orders?page=2');
    expect(replayed.token).not.toBe(token);
  });

  it('is refused while the actions are off', async () => {
    runtime.configure({ storage, port: 7423, mcp: { actions: false } });
    const answer = await replay('mxaaaaaaaaaaaa');
    expect(answer.status).toBe(403);
    expect(((await answer.json()) as { error: string }).error).toMatch(/mcp\.actions/);
  });
});
