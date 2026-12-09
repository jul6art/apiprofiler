import type { CpuCollector } from '@apiprofiler/core';
import { MemoryStorage } from '@apiprofiler/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Runtime } from '../src/runtime.ts';
import { start } from '../src/runtime.ts';
import { listen, waitForProfile } from './helpers.ts';

const storage = new MemoryStorage();
let runtime: Runtime;
let app: Awaited<ReturnType<typeof listen>>;
/** Lets the /slow request answer. */
let release: (() => void) | undefined;

/** Work for the CPU: about 40 ms of it. */
function crunch(): number {
  const until = performance.now() + 40;
  let sum = 0;
  while (performance.now() < until) sum += Math.sqrt(sum + 1);
  return sum;
}

beforeAll(async () => {
  runtime = start({ storage, port: 7435 }) as Runtime;
  app = await listen(async (request, response) => {
    if (request.url === '/slow') await new Promise<void>((resolve) => (release = resolve));
    response.end(String(crunch()));
  });
});

afterAll(async () => {
  await app.close();
  await runtime.stop();
});

async function cpuOf(response: Response): Promise<CpuCollector | undefined> {
  await response.text();
  const profile = await waitForProfile(storage, response.headers.get('x-debug-token'));
  return profile.collectors['cpu'] as CpuCollector | undefined;
}

describe('the CPU panel', () => {
  it('samples the CPU of a request that asks for it, with the X-Apiprofiler-Cpu header', async () => {
    const cpu = await cpuOf(await fetch(app.url, { headers: { 'x-apiprofiler-cpu': '1' } }));
    expect(cpu?.unavailable).toBeUndefined();
    expect(cpu?.samples).toBeGreaterThan(0);
    expect(cpu?.nodes[0]?.parent).toBe(-1);
    const work = cpu?.nodes.find((node) => node.name === 'crunch');
    expect(work?.totalMs).toBeGreaterThan(0);
    expect(work?.file).toMatch(/cpu\.test\.ts/);
  });

  it('leaves the other requests alone', async () => {
    expect(await cpuOf(await fetch(app.url))).toBeUndefined();
  });

  it('samples one request at a time, and counts those that ran meanwhile', async () => {
    const slow = fetch(`${app.url}/slow`, { headers: { 'x-apiprofiler-cpu': '1' } });
    for (let attempt = 0; attempt < 100 && release === undefined; attempt++)
      await new Promise((resolve) => setTimeout(resolve, 10));
    const second = await cpuOf(await fetch(app.url, { headers: { 'x-apiprofiler-cpu': '1' } }));
    expect(second?.unavailable).toMatch(/Another request was being profiled/);
    release?.();
    const first = await cpuOf(await slow);
    expect(first?.concurrent).toBe(1);
    expect(first?.nodes.length).toBeGreaterThan(0);
  });
});
