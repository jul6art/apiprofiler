import { MemoryStorage } from '@apiprofiler/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resolveOptions } from '../src/options.ts';
import type { Runtime } from '../src/runtime.ts';
import { start } from '../src/runtime.ts';
import { listen } from './helpers.ts';

let runtime: Runtime;
let app: Awaited<ReturnType<typeof listen>>;

beforeAll(async () => {
  runtime = start({ storage: new MemoryStorage(), port: 7420 }) as Runtime;
  app = await listen((request, response) => {
    if (request.url === '/own') response.setHeader('Server-Timing', 'app;dur=1.5');
    if (request.url === '/head') {
      response.writeHead(200, { 'server-timing': 'render;dur=2' });
      response.end('ok');
      return;
    }
    response.end('ok');
  });
});

afterAll(async () => {
  await app.close();
  await runtime.stop();
});

async function timing(path: string): Promise<string | null> {
  const response = await fetch(`${app.url}${path}`);
  await response.text();
  return response.headers.get('server-timing');
}

describe('the Server-Timing header', () => {
  it('gives the time until the headers, for the network panel of the browser', async () => {
    expect(await timing('/')).toMatch(/^total;dur=\d+\.\d{2};desc="until the headers"$/);
  });

  it("adds to the application's own, set either way", async () => {
    expect(await timing('/own')).toMatch(/^app;dur=1\.5, total;dur=/);
    expect(await timing('/head')).toMatch(/^render;dur=2, total;dur=/);
  });

  it('is on by default, off with the option', () => {
    expect(resolveOptions({}, {}).serverTiming).toBe(true);
    expect(resolveOptions({ serverTiming: false }, {}).serverTiming).toBe(false);
  });
});
