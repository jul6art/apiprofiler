import type { ActiveProfile, CustomCollector } from '@apiprofiler/core';
import { MemoryStorage } from '@apiprofiler/core';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Collector } from '../src/collector.ts';
import { CustomCollectors, defineCollector } from '../src/collector.ts';
import type { Runtime } from '../src/runtime.ts';
import { start } from '../src/runtime.ts';
import { listen, waitForProfile } from './helpers.ts';

interface FlagCheck {
  readonly flag: string;
  readonly on: boolean;
}

const storage = new MemoryStorage();
const opened: string[] = [];
const ended: string[] = [];
const warnings: string[] = [];
let isEnabled: (flag: string, on: boolean) => boolean = (_, on) => on;
let runtime: Runtime;
let app: Awaited<ReturnType<typeof listen>>;

beforeAll(async () => {
  const write = process.stderr.write.bind(process.stderr);
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk, ...rest) => {
    if (String(chunk).includes('the collector')) {
      warnings.push(String(chunk));
      return true;
    }
    return write(chunk, ...(rest as []));
  });
  runtime = start({
    storage,
    port: 7419,
    collectors: {
      flags: defineCollector<FlagCheck>({
        title: 'Feature flags',
        icon: 'events',
        setup(api) {
          isEnabled = (flag, on) => {
            api.record({ flag, on });
            return on;
          };
          api.onProfileStart((profile) => opened.push(profile.token));
          api.onProfileEnd((profile, record) => {
            ended.push(profile.token);
            record({ flag: 'read-at-the-end', on: true });
          });
          return () => {
            isEnabled = (_, on) => on;
          };
        },
        panel: [{ type: 'table', columns: [{ key: 'flag', format: 'code' }, { key: 'on' }] }],
        summarize: (entries) => ({ count: entries.length, label: `${entries.length} flags` }),
        diagnose: (entries) =>
          entries.some((entry) => entry.flag === 'nobody-defined-it')
            ? [{ code: 'unknown-flag', message: 'A flag nobody defined was read.' }]
            : [],
      }),
      broken: defineCollector({
        setup(api) {
          api.onProfileStart((_profile, record) => record({ step: 'opened' }));
        },
        summarize: () => {
          throw new Error('summarize failed');
        },
      }),
      'Bad Name': defineCollector({}),
      // A built-in name: refused by the types, and by the runtime when the types are bypassed.
      ...({ db: defineCollector({}) } as Record<string, Collector>),
    },
  }) as Runtime;
  app = await listen((request, response) => {
    isEnabled('checkout-v2', true);
    if (request.url === '/unknown') isEnabled('nobody-defined-it', false);
    response.end('ok');
  });
});

let stopped = false;
async function stop(): Promise<void> {
  if (stopped) return;
  stopped = true;
  await app.close();
  await runtime.stop();
}
afterAll(async () => {
  await stop();
  vi.restoreAllMocks();
});

async function profileOf(path: string) {
  const response = await fetch(`${app.url}${path}`);
  await response.text();
  return waitForProfile(storage, response.headers.get('x-debug-token'));
}

describe('defineCollector', () => {
  it("records the application's entries in a panel described by data", async () => {
    const profile = await profileOf('/');
    expect(profile.collectors['flags']).toEqual({
      entries: [
        { flag: 'checkout-v2', on: true },
        { flag: 'read-at-the-end', on: true },
      ],
      title: 'Feature flags',
      icon: 'events',
      panel: [{ type: 'table', columns: [{ key: 'flag', format: 'code' }, { key: 'on' }] }],
      summary: { count: 2, label: '2 flags' },
    } satisfies CustomCollector);
    expect(profile.summary.custom).toEqual({ flags: { count: 2, label: '2 flags' } });
    expect(opened).toContain(profile.token);
    expect(ended).toContain(profile.token);
    // Under the load of the whole suite, profiler-overhead may come: only the collector's count.
    expect(profile.alerts.filter((alert) => alert.code.startsWith('flags/'))).toEqual([]);
  });

  it('raises its alerts, under its name', async () => {
    const profile = await profileOf('/unknown');
    expect(profile.alerts.filter((alert) => alert.code.includes('/'))).toEqual([
      {
        code: 'flags/unknown-flag',
        severity: 'warning',
        message: 'A flag nobody defined was read.',
        evidence: {},
      },
    ]);
    expect(profile.summary.alerts).toContain('flags/unknown-flag');
  });

  it('leaves out a name taken or malformed, and survives its errors', async () => {
    expect(warnings.join('')).toMatch(/"Bad Name" is ignored: a name starts with a lowercase/);
    expect(warnings.join('')).toMatch(/"db" is ignored: a built-in panel has this name/);
    const reported = vi.spyOn(runtime, 'reportError');
    const profile = await profileOf('/');
    // Its panel is written without the summary that failed, and the failure is reported.
    expect(profile.collectors['broken']).toEqual({ entries: [{ step: 'opened' }] });
    expect(reported).toHaveBeenCalledWith(expect.objectContaining({ message: 'summarize failed' }));
    reported.mockRestore();
  });

  it('runs the end its setup returned when the profiler stops', async () => {
    const before = isEnabled;
    await stop();
    expect(isEnabled).not.toBe(before);
  });
});

describe('the spans a custom collector listens to', () => {
  it('reach it with the means to record in their profile', () => {
    const recorded: [string, unknown][] = [];
    const custom = new CustomCollectors(
      new Map([
        [
          'tables',
          defineCollector<{ table: string }>({
            setup(api) {
              api.onSpan((span, record) => {
                const table = span.attributes['db.collection.name'];
                if (typeof table === 'string') record({ table });
              });
            },
          }).definition,
        ],
      ]),
    );
    const report = vi.fn();
    custom.setup(() => undefined, report);
    expect(custom.listensToSpans).toBe(true);
    const profile = {
      record: (name: string, entry: unknown) => recorded.push([name, entry]),
    } as unknown as ActiveProfile;
    custom.spanEnded(
      profile,
      {
        name: 'find users',
        kind: 'client',
        scope: 'mongodb',
        attributes: { 'db.collection.name': 'users' },
        durationMs: 2,
        failed: false,
      },
      report,
    );
    expect(recorded).toEqual([['tables', { table: 'users' }]]);
    expect(report).not.toHaveBeenCalled();
  });
});
