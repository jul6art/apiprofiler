import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  CacheCollector,
  DbCollector,
  ExceptionCollector,
  GraphqlCollector,
  HttpClientCollector,
  LogsCollector,
  Profile,
} from '@apiprofiler/core';
import { FileStorage, REDACTED } from '@apiprofiler/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const REGISTER = fileURLToPath(new URL('../dist/register.js', import.meta.url));
const APP = fileURLToPath(new URL('./fixtures/app.mjs', import.meta.url));

async function run(
  scenario: string,
  directory: string,
  options: { app?: string; env?: Record<string, string> } = {},
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const child = spawn(process.execPath, ['--import', REGISTER, options.app ?? APP, scenario], {
    env: { ...process.env, APIPROFILER_DIR: directory, NODE_ENV: 'development', ...options.env },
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
  return { code, stdout, stderr };
}

async function read(storage: FileStorage, token: string | null | undefined): Promise<Profile> {
  const profile = token === null || token === undefined ? undefined : await storage.read(token);
  if (profile === undefined) throw new Error(`No profile for ${token}`);
  return profile;
}

describe('the preload', () => {
  let directory: string;
  let storage: FileStorage;
  let tokens: Record<string, string | null>;
  let stderr: string;

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), 'apiprofiler-preload-'));
    storage = new FileStorage({ directory });
    const result = await run('requests', directory);
    if (result.code !== 0)
      throw new Error(`The fixture failed (${result.code}):\n${result.stderr}`);
    tokens = JSON.parse(result.stdout) as Record<string, string | null>;
    stderr = result.stderr;
  }, 60_000);

  afterAll(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it('records the SQL queries of a request, with their origin and the N+1', async () => {
    const profile = await read(storage, tokens['/orders']);
    const queries = (profile.collectors['db'] as DbCollector).queries;
    expect(queries.map((query) => query.statement)).toEqual([
      ...Array(5).fill('SELECT * FROM items WHERE order_id = $1'),
      'UPDATE items SET password = $1 WHERE id = $2',
    ]);
    expect(queries[0]).toMatchObject({ system: 'postgresql', params: ['1'] });
    expect(queries[5]?.params).toEqual([REDACTED, '1']);
    expect(queries[0]?.origin?.file).toBe(APP);
    expect(profile.summary.alerts).toContain('n+1');
    expect(profile.summary.counts.queries).toBe(6);
    const n1 = profile.alerts.find((alert) => alert.code === 'n+1');
    expect(n1?.origin?.file).toBe(APP);
    // The rows of a SELECT, none for an UPDATE without RETURNING.
    expect(queries[0]?.rows).toBe(0);
    expect(queries[5]).not.toHaveProperty('rows');
  });

  it('reports an N+1 below the threshold when the query ran once per row of an earlier one', async () => {
    const profile = await read(storage, tokens['/four-orders']);
    const queries = (profile.collectors['db'] as DbCollector).queries;
    expect(queries.map((query) => [query.statement, query.rows])).toEqual([
      ['SELECT * FROM orders ORDER BY id', 4],
      ...Array(4).fill(['SELECT * FROM items WHERE order_id = $1', 0]),
    ]);
    const n1 = profile.alerts.find((alert) => alert.code === 'n+1');
    expect(n1?.message).toMatch(/^The same query ran 4 times, once per row of query 1 /);
    expect(n1?.evidence).toMatchObject({ count: 4, parentQueryId: 1 });
    expect(n1?.origin?.file).toBe(APP);
  });

  it('builds a timeline whose spans start after the request and nest under it', async () => {
    const profile = await read(storage, tokens['/orders']);
    const [root, ...children] = profile.spans;
    expect(root?.name).toBe('GET /orders');
    expect(root?.category).toBe('request');
    for (const span of children) {
      expect(span.parentId).toBe(root?.id);
      expect(span.start).toBeGreaterThanOrEqual(root?.start ?? 0);
      expect(span.category).toBe('db');
    }
    expect(profile.traceId).toMatch(/^[0-9a-f]{32}$/);
  });

  it('links an outgoing call to the profile of the request it caused', async () => {
    const profile = await read(storage, tokens['/proxy']);
    const calls = (profile.collectors['httpClient'] as HttpClientCollector).calls;
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ method: 'GET', status: 200 });
    const child = await read(storage, calls[0]?.profileToken);
    expect(child.parentToken).toBe(profile.token);
    expect(child.traceId).toBe(profile.traceId);
    expect(child.summary.url).toBe('/data');
  });

  it('records failed queries and error logs', async () => {
    const profile = await read(storage, tokens['/fail']);
    const [query] = (profile.collectors['db'] as DbCollector).queries;
    expect(query?.error).toMatch(/missing_table/);
    expect(profile.summary.status).toBe(500);
    // A slow machine may add the profiler-overhead alert: only the error log is this test's.
    expect(profile.summary.alerts).toContain('error-log');
  });

  it('records the logs of pino, winston and bunyan', async () => {
    const profile = await read(storage, tokens['/logs']);
    const entries = (profile.collectors['logs'] as LogsCollector).entries;
    expect(entries.map((entry) => [entry.source, entry.level, entry.message])).toEqual([
      ['pino', 'warn', 'pino says the stock is low'],
      ['winston', 'error', 'winston says the payment failed'],
      ['bunyan', 'info', 'bunyan says hello'],
    ]);
    expect(entries[0]?.context).toEqual([{ t: 'object', props: { orderId: 7 } }]);
    expect(profile.summary.counts).toMatchObject({ logErrors: 1, logWarnings: 1 });
  });

  it("puts the lifecycle of a framework's request in the timeline", async () => {
    const profile = await read(storage, tokens['/express/hello']);
    const middleware = profile.spans
      .filter((span) => span.category === 'middleware')
      .map((span) => span.name);
    expect(middleware).toEqual(
      expect.arrayContaining(['middleware - jsonParser', 'request handler']),
    );
    expect(profile.spans[0]?.name).toBe('GET /express/hello');
  });

  it('records the calls to a cache store', async () => {
    const profile = await read(storage, tokens['/cache']);
    const cache = profile.collectors['cache'] as CacheCollector;
    // The first command connects (lazyConnect) and waits in ioredis' offline queue, which sends
    // it again: it is listed once.
    const calls = [...cache.calls].sort((a, b) => a.start - b.start);
    expect(calls.map((call) => [call.system, call.operation, call.statement, call.hit])).toEqual([
      ['redis', 'set', 'set user:7 [1 other arguments]', undefined],
      ['redis', 'connect', 'connect', undefined],
      ['redis', 'get', 'get user:7', true],
      ['redis', 'get', 'get missing', false],
    ]);
    expect(calls[0]?.origin?.file).toMatch(/fixtures\/app\.mjs$/);
    expect(profile.summary.counts.cacheCalls).toBe(4);
    expect(profile.summary.counts.queries).toBe(0);
  });

  it('leaves the connections of a pg.Pool out of the queries, and gives each query its line', async () => {
    const profile = await read(storage, tokens['/pool']);
    const queries = (profile.collectors['db'] as DbCollector).queries;
    expect(queries.map((query) => query.statement)).toEqual(['SELECT 1 AS one', 'SELECT 2 AS two']);
    // The pool runs a query once a client is free, out of the application's stack.
    const source = readFileSync(APP, 'utf8').split('\n');
    expect(queries.map((query) => [query.origin?.file, query.origin?.line])).toEqual([
      [APP, source.findIndex((line) => line.includes("'SELECT 1 AS one'")) + 1],
      [APP, source.findIndex((line) => line.includes("'SELECT 2 AS two'")) + 1],
    ]);
    expect(profile.summary.alerts).not.toContain('duplicate-query');
    // Waiting for a connection is still database time in the timeline.
    expect(profile.spans.map((span) => span.name)).toContain('pg-pool.connect');
  });

  it("lists a query once when an ORM's span wraps its driver's (Knex over pg)", async () => {
    const profile = await read(storage, tokens['/knex']);
    const queries = (profile.collectors['db'] as DbCollector).queries;
    expect(queries.map((query) => [query.system, query.statement, query.params])).toEqual([
      ['postgresql', 'select "customer" from "orders" where "id" = $1', ['2']],
    ]);
    // The driver runs after an await: the origin is the ORM's, the line of the application.
    expect(queries[0]?.origin?.file).toBe(APP);
    expect(profile.spans.filter((span) => span.category === 'db').length).toBe(2);
  });

  it('records the calls to a cache-manager cache, hits and misses', async () => {
    const profile = await read(storage, tokens['/cache-manager']);
    const calls = (profile.collectors['cache'] as CacheCollector).calls;
    expect(calls.map((call) => [call.system, call.statement, call.hit])).toEqual([
      ['cache-manager', 'get user:8', false],
      ['cache-manager', 'wrap user:8', false],
      ['cache-manager', 'get user:8', true],
    ]);
    expect(calls[0]?.origin?.file).toMatch(/fixtures\/app\.mjs$/);
  });

  it('leaves a module as it is when its instrumentation fails, and says so', () => {
    // memcached's instrumentation expects CommonJS: on the ES module import it throws.
    expect(stderr).toMatch(/could not instrument memcached: it is left as it is/);
  });

  it('records the calls to memcached', async () => {
    const profile = await read(storage, tokens['/memcached']);
    const calls = (profile.collectors['cache'] as CacheCollector).calls;
    expect(calls.map((call) => [call.system, call.operation])).toEqual([
      ['memcached', 'set'],
      ['memcached', 'get'],
    ]);
  });

  it('records the messages sent to a broker', async () => {
    const profile = await read(storage, tokens['/publish']);
    expect(profile.collectors['messages']).toMatchObject({
      messages: [{ system: 'rabbitmq', operation: 'send', destination: 'orders' }],
    });
    expect(profile.summary.counts.messages).toBe(1);
  });

  it('records the GraphQL operations and resolvers of GraphQL.js 16', async () => {
    const profile = await read(storage, tokens['/graphql']);
    const panel = profile.collectors['graphql'] as GraphqlCollector;
    expect(panel.operations).toMatchObject([{ type: 'query', name: 'Orders', errors: [] }]);
    // The instrumentation masks the values of the document.
    expect(panel.operations[0]?.document).not.toContain('paid');
    expect(panel.resolvers.filter((resolver) => resolver.field === 'Order.customer')).toHaveLength(
      6,
    );
    expect(profile.summary.alerts).toContain('resolver-loop');
  });

  it('records the e-mails sent with nodemailer', async () => {
    const profile = await read(storage, tokens['/mail']);
    expect(profile.collectors['mails']).toMatchObject({
      mails: [
        {
          from: 'Shop <shop@example.test>',
          to: ['ada@example.test'],
          subject: 'Your order',
          html: '<p>Thank you</p>',
          attachments: [{ filename: 'invoice.pdf', contentType: 'application/pdf' }],
        },
      ],
    });
    expect(profile.summary.counts.mails).toBe(1);
  });

  it('writes the open profiles of a process that crashes', async () => {
    const crashDirectory = await mkdtemp(join(tmpdir(), 'apiprofiler-crash-'));
    try {
      const result = await run('crash', crashDirectory);
      expect(result.code).not.toBe(0);
      const crashStorage = new FileStorage({ directory: crashDirectory });
      const [latest] = await crashStorage.list({ urlContains: '/crash' });
      const profile = await read(crashStorage, latest?.token);
      const [error] = (profile.collectors['exception'] as ExceptionCollector).errors;
      expect(error).toMatchObject({
        name: 'Error',
        message: 'crash in a callback',
        source: 'uncaught',
      });
      expect(error?.frames.find((frame) => frame.app)?.file).toBe(APP);
    } finally {
      await rm(crashDirectory, { recursive: true, force: true });
    }
  }, 60_000);

  it('joins the SDK of an application that brings its own, without taking its spans away', async () => {
    const attachDirectory = await mkdtemp(join(tmpdir(), 'apiprofiler-attach-'));
    try {
      const result = await run('', attachDirectory, {
        app: fileURLToPath(new URL('./fixtures/own-sdk.mjs', import.meta.url)),
        env: { APIPROFILER_OTEL: 'attach' },
      });
      if (result.code !== 0)
        throw new Error(`The fixture failed (${result.code}):\n${result.stderr}`);
      const output = JSON.parse(result.stdout) as {
        registered: boolean;
        token: string;
        exported: string[];
      };
      expect(output.registered).toBe(true);
      expect(output.exported).toEqual(expect.arrayContaining(['GET', 'pg.query:SELECT postgres']));
      const profile = await read(new FileStorage({ directory: attachDirectory }), output.token);
      expect(
        (profile.collectors['db'] as DbCollector).queries.map((query) => query.statement),
      ).toEqual(['SELECT 1 AS one', 'SELECT 2 AS two']);
      expect(profile.spans[0]?.name).toBe('GET /orders');
      expect(result.stderr).toContain("joined the application's OpenTelemetry tracer provider");
    } finally {
      await rm(attachDirectory, { recursive: true, force: true });
    }
  }, 60_000);
});
