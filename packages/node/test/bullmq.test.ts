import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CacheCollector, LogsCollector, MessagesCollector, Profile } from '@apiprofiler/core';
import { FileStorage } from '@apiprofiler/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const REGISTER = fileURLToPath(new URL('../dist/register.js', import.meta.url));
const APP = fileURLToPath(new URL('./fixtures/bullmq.mjs', import.meta.url));
// A Redis server: a service in CI; set it to run these tests on a machine.
const REDIS = process.env['APIPROFILER_TEST_REDIS'];

describe.skipIf(REDIS === undefined)('BullMQ, under the preload', () => {
  let directory: string;
  let storage: FileStorage;
  let request: Profile;
  let job: Profile;

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), 'apiprofiler-bullmq-'));
    storage = new FileStorage({ directory });
    const child = spawn(process.execPath, ['--import', REGISTER, APP], {
      env: { ...process.env, APIPROFILER_DIR: directory, NODE_ENV: 'development' },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk);
    });
    const code = await new Promise<number | null>((resolve) => child.on('close', resolve));
    if (code !== 0) throw new Error(`The fixture failed (${code}):\n${stderr}`);
    const { token } = JSON.parse(stdout.trim().split('\n').at(-1) ?? '{}') as { token: string };
    const found = await storage.read(token);
    if (found === undefined) throw new Error(`No profile for ${token}`);
    request = found;
    const [header] = await storage.list({ parentToken: token });
    const child$ = header === undefined ? undefined : await storage.read(header.token);
    if (child$ === undefined) throw new Error('The job has no profile linked to the request');
    job = child$;
  }, 30_000);

  afterAll(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it('lists the job a request queues as a message sent', () => {
    const { messages } = request.collectors['messages'] as MessagesCollector;
    expect(messages).toMatchObject([
      { system: 'bullmq', operation: 'add', destination: expect.stringMatching(/^emails-\d+$/) },
    ]);
    // BullMQ's own Redis commands are the broker's, not cache calls of the application.
    expect(request.collectors['cache']).toBeUndefined();
  });

  it('opens a job profile for its processing, linked to the request', () => {
    expect(job).toMatchObject({
      type: 'job',
      parentToken: request.token,
      traceId: request.traceId,
    });
    expect(job.summary.name).toMatch(/^process emails-\d+$/);
    const logs = (job.collectors['logs'] as LogsCollector).entries;
    expect(logs.map((entry) => entry.message)).toContain('sending to ada@example.com');
    // The processor's own Redis call stays; the broker's moving of the job does not.
    const calls = (job.collectors['cache'] as CacheCollector).calls;
    expect(calls.map((call) => call.operation)).toEqual(['get']);
  });
});
