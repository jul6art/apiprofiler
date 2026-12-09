import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { get } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Profile } from '@apiprofiler/core';
import { createTokenGenerator, emptyCounts, FileStorage } from '@apiprofiler/core';
import { describe, expect, it } from 'vitest';

const CLI = fileURLToPath(new URL('../bin/apiprofiler.js', import.meta.url));

describe('apiprofiler open', () => {
  it("serves the folder's profiles, the UI and its API, without the application", async () => {
    const directory = await mkdtemp(join(tmpdir(), 'apiprofiler-open-'));
    const token = createTokenGenerator()();
    const profile: Profile = {
      token,
      schemaVersion: 1,
      type: 'request',
      traceId: null,
      parentToken: null,
      startedAt: new Date().toISOString(),
      durationMs: 12,
      summary: { method: 'GET', url: '/orders', status: 200, counts: emptyCounts(), alerts: [] },
      app: { name: 'shop', pid: 1, runtime: { name: 'node', version: 'v24' } },
      collectors: {},
      spans: [],
      alerts: [],
    };
    await new FileStorage({ directory }).write(profile);
    const child = spawn(process.execPath, [CLI, 'open', token, '--port', '0', '--no-browser'], {
      env: { ...process.env, APIPROFILER_DIR: directory },
    });
    try {
      const url = await new Promise<string>((resolve, reject) => {
        let output = '';
        child.stdout.on('data', (chunk) => {
          output += String(chunk);
          const found = /on (http:\/\/127\.0\.0\.1:\d+\/_profiler\/\S+) \(/.exec(output);
          if (found?.[1] !== undefined) resolve(found[1]);
        });
        child.on('exit', (code) => reject(new Error(`apiprofiler open stopped (${code})`)));
      });
      expect(url).toMatch(new RegExp(`/_profiler/${token}$`));
      const page = await fetch(url);
      expect(page.status).toBe(200);
      expect(page.headers.get('content-type')).toMatch(/text\/html/);
      // The profile's page offers no action: there is no application to act on.
      expect(await page.text()).not.toMatch(/content="[^"]*(explain|replay)/);
      const list = await fetch(url.replace(`/${token}`, '/api/profiles'));
      const headers = (await list.json()) as { token: string }[];
      expect(headers.map((entry) => entry.token)).toEqual([token]);
      // Local requests only, as the application's UI (fetch would not send this Host).
      const status = await new Promise<number | undefined>((resolve, reject) => {
        get(url, { headers: { host: 'example.com' } }, (response) => {
          response.resume();
          resolve(response.statusCode);
        }).on('error', reject);
      });
      expect(status).toBe(403);
    } finally {
      child.kill();
      await rm(directory, { recursive: true, force: true });
    }
  }, 30_000);

  it('refuses what is not a profile token', async () => {
    const child = spawn(process.execPath, [CLI, 'open', 'not-a-token', '--no-browser']);
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk);
    });
    const code = await new Promise((resolve) => child.on('close', resolve));
    expect(code).toBe(2);
    expect(stderr).toMatch(/Not a profile token/);
  });
});
