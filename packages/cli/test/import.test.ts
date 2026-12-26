import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Profile } from '@apiprofiler/core';
import { emptyCounts, MemoryStorage } from '@apiprofiler/core';
import { describe, expect, it } from 'vitest';
import { importProfiles, notAProfile } from '../src/import.ts';

const profile: Profile = {
  token: 'mxaaaaaaaaaaaa',
  schemaVersion: 1,
  type: 'request',
  traceId: null,
  parentToken: 'mx00000000000a',
  startedAt: '2026-12-01T10:00:00.000Z',
  durationMs: 12,
  summary: { method: 'GET', url: '/orders', status: 500, counts: emptyCounts(), alerts: [] },
  app: { name: 'shop', pid: 1, runtime: { name: 'node', version: 'v24' } },
  collectors: {},
  spans: [],
  alerts: [],
};

describe('apiprofiler import', () => {
  it('puts a profile file in the folder under a new token, and refuses what is not one', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'apiprofiler-import-'));
    try {
      await writeFile(join(directory, 'good.json'), JSON.stringify(profile));
      await writeFile(join(directory, 'other.json'), '{"hello":"world"}');
      const storage = new MemoryStorage();
      const lines: string[] = [];
      const code = await importProfiles(
        storage,
        [join(directory, 'good.json'), join(directory, 'other.json')],
        (line) => lines.push(line),
      );
      expect(code).toBe(1);
      const [header] = await storage.list();
      const stored = await storage.read(header?.token ?? '');
      expect(stored).toMatchObject({ ...profile, token: header?.token, parentToken: null });
      expect(header?.token).not.toBe(profile.token);
      expect(lines[0]).toBe(
        `${join(directory, 'good.json')}: profile mxaaaaaaaaaaaa imported as ${header?.token}`,
      );
      expect(lines[1]).toBe(
        `${join(directory, 'other.json')}: not a profile, it has no schemaVersion`,
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('leaves the port of the application behind: a replay would reach a service of this machine', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'apiprofiler-import-'));
    try {
      const request = { method: 'GET', url: '/orders', headers: { host: 'localhost:6379' } };
      const file = join(directory, 'sent.json');
      await writeFile(
        file,
        JSON.stringify({
          ...profile,
          collectors: { request: { ...request, port: 6379 }, logs: 1 },
        }),
      );
      const storage = new MemoryStorage();
      expect(await importProfiles(storage, [file], () => {})).toBe(0);
      const [header] = await storage.list();
      const stored = await storage.read(header?.token ?? '');
      expect(stored?.collectors).toEqual({ request, logs: 1 });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('tells why a value is not a profile', () => {
    expect(notAProfile(profile)).toBeUndefined();
    expect(notAProfile({ ...profile, schemaVersion: 2 })).toMatch(/newer profiler/);
    expect(notAProfile({ ...profile, type: 'batch' })).toBe('its type is unknown');
    expect(notAProfile([])).toBe('it has no schemaVersion');
  });
});
