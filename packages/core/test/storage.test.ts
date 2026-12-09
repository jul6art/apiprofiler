import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Profile, ProfileStorage } from '../src/index.ts';
import {
  createTokenGenerator,
  emptyCounts,
  FileStorage,
  findProjectRoot,
  MemoryStorage,
  openProfileStorage,
  resolveProfileDirectory,
  SqliteStorage,
} from '../src/index.ts';
import { APP } from './helpers.ts';

const DAY = 24 * 60 * 60 * 1000;
const BASE_TIME = Date.UTC(2026, 11, 8, 10, 0, 0);

function makeProfiles(count: number, step = 1000): Profile[] {
  let time = BASE_TIME;
  const generate = createTokenGenerator({ now: () => time, random: () => 0 });
  return Array.from({ length: count }, (_, index) => {
    time = BASE_TIME + index * step;
    const token = generate();
    return {
      token,
      schemaVersion: 1,
      type: index % 3 === 2 ? 'job' : 'request',
      traceId: null,
      parentToken: index === 1 ? 'parent00000000' : null,
      startedAt: new Date(time).toISOString(),
      durationMs: index * 10,
      summary: {
        method: index % 2 === 0 ? 'GET' : 'POST',
        url: `/items/${index}`,
        status: index === 3 ? 500 : 200,
        ip: '127.0.0.1',
        counts: emptyCounts(),
        alerts: index === 4 ? ['n+1'] : [],
      },
      app: APP,
      collectors: { logs: { entries: [{ message: `log ${index}` }] } },
      spans: [],
      alerts: [],
    };
  });
}

const storages: [
  string,
  () => Promise<{ storage: ProfileStorage; now: { value: number }; cleanup: () => Promise<void> }>,
][] = [
  [
    'MemoryStorage',
    async () => {
      const now = { value: BASE_TIME + 10_000 };
      return { storage: new MemoryStorage({ now: () => now.value }), now, cleanup: async () => {} };
    },
  ],
  [
    'FileStorage',
    async () => {
      const directory = await mkdtemp(join(tmpdir(), 'apiprofiler-'));
      const now = { value: BASE_TIME + 10_000 };
      return {
        storage: new FileStorage({ directory, now: () => now.value, pruneIntervalMs: 0 }),
        now,
        cleanup: () => rm(directory, { recursive: true, force: true }),
      };
    },
  ],
  [
    'SqliteStorage',
    async () => {
      const directory = await mkdtemp(join(tmpdir(), 'apiprofiler-'));
      const now = { value: BASE_TIME + 10_000 };
      const storage = new SqliteStorage({
        file: join(directory, 'profiles.db'),
        now: () => now.value,
      });
      return {
        storage,
        now,
        cleanup: async () => {
          storage.close();
          await rm(directory, { recursive: true, force: true });
        },
      };
    },
  ],
];

describe.each(storages)('%s', (_name, create) => {
  let storage: ProfileStorage;
  let now: { value: number };
  let cleanup: () => Promise<void>;

  beforeEach(async () => {
    ({ storage, now, cleanup } = await create());
  });
  afterEach(async () => {
    await cleanup();
  });

  it('reads back what it wrote', async () => {
    const [profile] = makeProfiles(1) as [Profile];
    await storage.write(profile);
    expect(await storage.read(profile.token)).toEqual(profile);
    const { collectors, spans, alerts, ...header } = profile;
    expect(await storage.readHeader(profile.token)).toEqual(header);
  });

  it('returns nothing for unknown or malformed tokens', async () => {
    expect(await storage.read('zzzzzzzzzzzzzz')).toBeUndefined();
    expect(await storage.read('../../etc/passwd')).toBeUndefined();
    expect(await storage.readHeader('NOT-A-TOKEN')).toBeUndefined();
  });

  it('lists newest first and filters', async () => {
    const profiles = makeProfiles(6);
    for (const profile of profiles) await storage.write(profile);
    const tokens = profiles.map((profile) => profile.token) as [
      string,
      string,
      string,
      string,
      string,
      string,
    ];

    expect((await storage.list()).map((header) => header.token)).toEqual([...tokens].reverse());
    expect((await storage.list({ limit: 2 })).map((header) => header.token)).toEqual([
      tokens[5],
      tokens[4],
    ]);
    expect((await storage.list({ before: tokens[2] })).map((header) => header.token)).toEqual([
      tokens[1],
      tokens[0],
    ]);
    expect((await storage.list({ type: 'job' })).map((header) => header.token)).toEqual([
      tokens[5],
      tokens[2],
    ]);
    expect((await storage.list({ method: 'post' })).length).toBe(3);
    expect((await storage.list({ urlContains: 'ITEMS/3' })).map((header) => header.token)).toEqual([
      tokens[3],
    ]);
    expect((await storage.list({ minStatus: 500 })).map((header) => header.token)).toEqual([
      tokens[3],
    ]);
    expect((await storage.list({ minDurationMs: 40 })).map((header) => header.token)).toEqual([
      tokens[5],
      tokens[4],
    ]);
    expect((await storage.list({ hasAlert: true })).map((header) => header.token)).toEqual([
      tokens[4],
    ]);
    expect((await storage.list({ hasAlert: 'n+1' })).map((header) => header.token)).toEqual([
      tokens[4],
    ]);
    expect(
      (await storage.list({ parentToken: 'parent00000000' })).map((header) => header.token),
    ).toEqual([tokens[1]]);
    expect((await storage.list({ since: BASE_TIME + 4000 })).map((header) => header.token)).toEqual(
      [tokens[5], tokens[4]],
    );
    expect((await storage.list({ until: BASE_TIME + 1000 })).map((header) => header.token)).toEqual(
      [tokens[0]],
    );
  });

  it('prunes beyond the retention', async () => {
    const profiles = makeProfiles(3, DAY / 2);
    for (const profile of profiles) await storage.write(profile);
    now.value = BASE_TIME + DAY + 1;
    expect(await storage.prune()).toBe(1);
    expect((await storage.list()).map((header) => header.token)).toEqual([
      profiles[2]?.token,
      profiles[1]?.token,
    ]);
  });

  it('clears everything', async () => {
    for (const profile of makeProfiles(2)) await storage.write(profile);
    await storage.clear();
    expect(await storage.list()).toEqual([]);
  });
});

describe('FileStorage', () => {
  let directory: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'apiprofiler-'));
  });
  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it('stores two files per profile and keeps no temporary file', async () => {
    // The profiles are dated BASE_TIME: on the real clock, the retention would drop them.
    const storage = new FileStorage({ directory, now: () => BASE_TIME });
    const [profile] = makeProfiles(1) as [Profile];
    await storage.write(profile);
    expect((await readdir(directory)).sort()).toEqual([
      `${profile.token}.data.json.gz`,
      `${profile.token}.json`,
    ]);
  });

  it('keeps at most the configured number of profiles', async () => {
    const storage = new FileStorage({
      directory,
      retention: { maxProfiles: 2, maxAgeMs: 10 * DAY },
      now: () => BASE_TIME,
      pruneIntervalMs: 0,
    });
    const profiles = makeProfiles(4);
    for (const profile of profiles) await storage.write(profile);
    await storage.prune();
    expect((await storage.list()).map((header) => header.token)).toEqual([
      profiles[3]?.token,
      profiles[2]?.token,
    ]);
  });

  it('writes synchronously', async () => {
    // The profiles are dated BASE_TIME: on the real clock, the retention would drop them.
    const storage = new FileStorage({ directory, now: () => BASE_TIME });
    const [profile] = makeProfiles(1) as [Profile];
    storage.writeSync(profile);
    expect(await storage.read(profile.token)).toEqual(profile);
  });

  it('shows the header of a profile whose data is missing, marked incomplete', async () => {
    // The profiles are dated BASE_TIME: on the real clock, the retention would drop them.
    const storage = new FileStorage({ directory, now: () => BASE_TIME });
    const [profile] = makeProfiles(1) as [Profile];
    await storage.write(profile);
    await rm(join(directory, `${profile.token}.data.json.gz`));
    expect(await storage.read(profile.token)).toMatchObject({
      token: profile.token,
      summary: { incomplete: true },
      collectors: {},
    });
  });

  it('ignores files that are not profiles and damaged headers', async () => {
    // The profiles are dated BASE_TIME: on the real clock, the retention would drop them.
    const storage = new FileStorage({ directory, now: () => BASE_TIME });
    const [profile] = makeProfiles(1) as [Profile];
    await storage.write(profile);
    await writeFile(join(directory, 'notes.json'), '{}');
    await writeFile(join(directory, 'zzzzzzzzzzzzzz.json'), '{broken');
    // Damaged in every other way a file can be: empty, emptied to {}, another profile's header
    // under this name, a folder with a profile's name, data that is not a profile's.
    const [empty, blank, copied, data] = makeProfiles(5, 10)
      .slice(1)
      .map((item) => item.token);
    await writeFile(join(directory, `${empty}.json`), '');
    await writeFile(join(directory, `${blank}.json`), '{}');
    await writeFile(
      join(directory, `${copied}.json`),
      JSON.stringify({ ...profile, token: profile.token }),
    );
    await mkdir(join(directory, 'yyyyyyyyyyyyyy.json'));
    const damaged = { ...profile, token: data as string };
    await storage.write(damaged);
    await writeFile(join(directory, `${data}.data.json.gz`), gzipSync('"text"'));
    expect((await storage.list()).map((header) => header.token)).toEqual([data, profile.token]);
    for (const token of [empty, blank, copied, 'yyyyyyyyyyyyyy'])
      expect(await storage.read(token as string)).toBeUndefined();
    expect(await storage.read(data as string)).toMatchObject({ summary: { incomplete: true } });
  });

  it('lists an empty folder that does not exist yet', async () => {
    expect(await new FileStorage({ directory: join(directory, 'missing') }).list()).toEqual([]);
  });

  it('finds the project root and the profile folder', async () => {
    const project = join(directory, 'project');
    const nested = join(project, 'src', 'deep');
    await import('node:fs/promises').then(({ mkdir }) => mkdir(nested, { recursive: true }));
    await writeFile(join(project, 'package.json'), '{}');
    expect(findProjectRoot(nested)).toBe(project);
    expect(resolveProfileDirectory(nested, {})).toBe(join(project, '.apiprofiler'));
    expect(resolveProfileDirectory(nested, { APIPROFILER_DIR: '/tmp/profiles' })).toBe(
      '/tmp/profiles',
    );
  });
});

describe('openProfileStorage', () => {
  let directory: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'apiprofiler-'));
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it('keeps files unless SQLite is asked for, or the folder already holds its database', () => {
    expect(openProfileStorage({ directory }, {})).toBeInstanceOf(FileStorage);
    const asked = openProfileStorage({ directory }, { APIPROFILER_STORAGE: 'sqlite' });
    expect(asked).toBeInstanceOf(SqliteStorage);
    // Written by the application: the CLI and the MCP server read it without being told.
    (asked as SqliteStorage).writeSync(makeProfiles(1)[0] as Profile);
    (asked as SqliteStorage).close();
    expect(openProfileStorage({ directory }, {})).toBeInstanceOf(SqliteStorage);
    expect(openProfileStorage({ directory, kind: 'files' }, {})).toBeInstanceOf(FileStorage);
  });

  it('shares one database between a writer and a reader, as the application and the CLI do', async () => {
    const file = join(directory, 'profiles.db');
    const writer = new SqliteStorage({ file, now: () => BASE_TIME });
    const reader = new SqliteStorage({ file, now: () => BASE_TIME });
    const [first, second] = makeProfiles(2) as [Profile, Profile];
    await writer.write(first);
    expect((await reader.list()).map((header) => header.token)).toEqual([first.token]);
    await writer.write(second);
    expect((await reader.list()).map((header) => header.token)).toEqual([
      second.token,
      first.token,
    ]);
    expect(await reader.read(second.token)).toEqual(second);
    writer.close();
    reader.close();
  });
});
