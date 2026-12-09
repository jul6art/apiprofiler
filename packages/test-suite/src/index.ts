import type {
  ExceptionCollector,
  LogsCollector,
  Profile,
  RequestCollector,
  RoutingCollector,
  SerializerCollector,
  ValidationCollector,
  ViewsCollector,
} from '@apiprofiler/core';
import { MemoryStorage, REDACTED } from '@apiprofiler/core';
import type { ResponseLike } from '@apiprofiler/node';
import { profileOf as profileOfResponse } from '@apiprofiler/node';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * An application under test, built by each adapter's test with the same routes:
 *
 * - `GET /users/:id`, handler `getUser`: logs `loading user <id>`, answers `{ "id": <id> }`;
 * - `POST /users`, handler `createUser`: answers the JSON body it received;
 * - `GET /error`, handler `fail`: throws `new Error('boom')`, the framework answers 500;
 * - with `validation`, `POST /signup` validates its body: `email`, required, must be an e-mail
 *   address; the framework answers 400;
 * - with `views`, `GET /page` renders the template `page` (`<h1>{{title}}</h1>`) with
 *   `{ "title": "Hello" }`.
 *
 * The adapter is given `options`, which carry a memory storage.
 */
export interface AdapterUnderTest {
  readonly framework: string;
  /** File of the routes: the frames of errors thrown there are the application's. */
  readonly routesFile: string;
  /** The adapter can read the application's route table (Hono's middleware cannot). */
  readonly routeTable?: boolean;
  /** Its route table names the handlers (NestJS registers wrappers). */
  readonly handlerNames?: boolean;
  /** The framework validates inputs, and the adapter records what it refuses. */
  readonly validation?: boolean;
  /** The framework renders templates, and the adapter records them. */
  readonly views?: boolean;
  start(options: { storage: MemoryStorage; port: number }): Promise<{
    url: string;
    close(): Promise<void>;
    /** Sends a GET request without a server, as the framework's tests do (Fastify's `inject()`). */
    inject?(path: string): Promise<ResponseLike>;
  }>;
}

export function adapterSuite(adapter: AdapterUnderTest): void {
  describe(`${adapter.framework} adapter`, () => {
    const storage = new MemoryStorage();
    let app: Awaited<ReturnType<AdapterUnderTest['start']>>;

    beforeAll(async () => {
      app = await adapter.start({ storage, port: 0 });
    });
    afterAll(async () => {
      await app.close();
    });

    const profileOf = async (response: Response): Promise<Profile> => {
      const token = response.headers.get('x-debug-token');
      expect(token).toMatch(/^[0-9a-z]{14}$/);
      for (let attempt = 0; attempt < 100; attempt++) {
        const profile = await storage.read(token as string);
        if (profile !== undefined) return profile;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error(`Profile ${token} was never written`);
    };

    it('records the route, the handler and the parameters', async () => {
      const response = await fetch(`${app.url}/users/42?page=1`);
      expect(await response.json()).toEqual({ id: '42' });
      expect(response.headers.get('x-debug-token-link')).toMatch(
        new RegExp(`^http://localhost:\\d+/_profiler/${response.headers.get('x-debug-token')}$`),
      );
      const profile = await profileOf(response);
      expect(profile.summary).toMatchObject({
        method: 'GET',
        url: '/users/42?page=1',
        status: 200,
        route: '/users/:id',
      });
      expect(profile.summary.handler).toMatch(/getUser$/);
      const request = profile.collectors['request'] as RequestCollector;
      expect(request.params).toEqual({ id: '42' });
      expect(profile.app.framework?.name).toBe(adapter.framework);
      // Read from the installed package, whose exports may leave its package.json out (hono).
      expect(profile.app.framework?.version).toMatch(/^\d+\.\d+\.\d+/);
      const logs = profile.collectors['logs'] as LogsCollector;
      expect(logs.entries.map((entry) => entry.message)).toEqual(['loading user 42']);
    });

    it.skipIf(adapter.routeTable === false)('lists the routes of the application', async () => {
      const response = await fetch(`${app.url}/users/7`);
      await response.text();
      const profile = await profileOf(response);
      const routing = profile.collectors['routing'] as RoutingCollector | undefined;
      expect(routing?.route).toBe('/users/:id');
      const table = (routing?.routes ?? []).map((route) => `${route.method} ${route.path}`);
      expect(table).toEqual(
        expect.arrayContaining(['GET /users/:id', 'POST /users', 'GET /error']),
      );
      expect(table.some((line) => line.includes('/_profiler'))).toBe(false);
      if (adapter.handlerNames !== false) {
        expect(routing?.routes).toEqual(
          expect.arrayContaining([{ method: 'GET', path: '/users/:id', handler: 'getUser' }]),
        );
      }
    });

    it('captures the request and response bodies, redacted', async () => {
      const response = await fetch(`${app.url}/users`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Ada', password: 'p' }),
      });
      expect(await response.json()).toEqual({ name: 'Ada', password: 'p' });
      const profile = await profileOf(response);
      const request = profile.collectors['request'] as RequestCollector;
      expect(profile.summary.route).toBe('/users');
      expect(request.body?.value).toEqual({ name: 'Ada', password: REDACTED });
      expect(request.response?.body?.value).toEqual({ name: 'Ada', password: REDACTED });
    });

    it('records the error a handler throws', async () => {
      const response = await fetch(`${app.url}/error`);
      expect(response.status).toBe(500);
      await response.text();
      const profile = await profileOf(response);
      expect(profile.summary).toMatchObject({ status: 500, route: '/error' });
      const errors = (profile.collectors['exception'] as ExceptionCollector).errors;
      expect(errors).toHaveLength(1);
      expect(errors[0]).toMatchObject({ name: 'Error', message: 'boom', source: 'handler' });
      expect(errors[0]?.frames.find((frame) => frame.app)?.file).toBe(adapter.routesFile);
    });

    it.runIf(adapter.validation === true)('records the inputs the framework refuses', async () => {
      const response = await fetch(`${app.url}/signup`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'nope' }),
      });
      expect(response.status).toBe(400);
      await response.text();
      const profile = await profileOf(response);
      const failures = (profile.collectors['validation'] as ValidationCollector | undefined)
        ?.failures;
      expect(failures).toHaveLength(1);
      expect(failures?.[0]?.source).toBe(adapter.framework);
      expect(failures?.[0]?.errors.length).toBeGreaterThan(0);
      expect(JSON.stringify(failures?.[0]?.errors)).toContain('email');
      // A refused input is not an error of the application.
      expect(profile.summary.counts.exceptions).toBe(0);
    });

    it.runIf(adapter.views === true)('records the templates the application renders', async () => {
      const response = await fetch(`${app.url}/page`);
      expect(response.status).toBe(200);
      expect(await response.text()).toContain('<h1>Hello</h1>');
      const profile = await profileOf(response);
      const renders = (profile.collectors['views'] as ViewsCollector | undefined)?.renders;
      expect(renders).toHaveLength(1);
      expect(renders?.[0]).toMatchObject({ template: 'page', keys: ['title'] });
      expect(renders?.[0]?.durationMs).toBeGreaterThanOrEqual(0);
      expect(renders?.[0]?.error).toBeUndefined();
    });

    it('records the serialization of a JSON response, with its size', async () => {
      const response = await fetch(`${app.url}/users/42`);
      const text = await response.text();
      const profile = await profileOf(response);
      const serializer = profile.collectors['serializer'] as SerializerCollector | undefined;
      expect(serializer?.serializations).toMatchObject([
        { serializer: 'JSON.stringify', shape: 'object of 1 key', bytes: Buffer.byteLength(text) },
      ]);
      expect(serializer?.serializations[0]?.durationMs).toBeGreaterThanOrEqual(0);
    });

    it('gives the profile of a response to profileOf, for assertions in tests', async () => {
      const response = await fetch(`${app.url}/users/7`);
      await response.text();
      const profile = await profileOfResponse(response, { storage });
      expect(profile.summary).toMatchObject({ status: 200, route: '/users/:id' });
      expect(profile.summary.counts.exceptions).toBe(0);
    });

    it('profiles a request sent without a server, as tests do', async (context) => {
      if (app.inject === undefined) {
        context.skip();
        return;
      }
      const profile = await profileOfResponse(await app.inject('/users/8'), { storage });
      expect(profile.summary).toMatchObject({ method: 'GET', status: 200, route: '/users/:id' });
      const logs = (profile.collectors['logs'] as LogsCollector).entries;
      expect(logs.map((entry) => entry.message)).toContain('loading user 8');
    });

    it('serves the profiler under /_profiler, to local requests only', async () => {
      const response = await fetch(`${app.url}/_profiler/api/nothing-here`);
      expect(response.headers.get('x-debug-token')).toBeNull();
      expect(response.headers.get('content-type')).toMatch(/^application\/json/);
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: 'Not found' });

      const port = new URL(app.url).port;
      const forbidden = await new Promise<number>((resolve, reject) => {
        import('node:http').then(({ request }) => {
          const outgoing = request(
            { host: '127.0.0.1', port, path: '/_profiler', headers: { host: 'evil.test' } },
            (incoming) => {
              incoming.resume();
              resolve(incoming.statusCode ?? 0);
            },
          );
          outgoing.on('error', reject);
          outgoing.end();
        }, reject);
      });
      expect(forbidden).toBe(403);
    });

    it('serves the MCP server under /_profiler/mcp', async () => {
      const response = await fetch(`${app.url}/_profiler/mcp`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-11-25',
            capabilities: {},
            clientInfo: { name: 'suite', version: '1' },
          },
        }),
      });
      expect(response.status).toBe(200);
      expect(response.headers.get('x-debug-token')).toBeNull();
      const text = await response.text();
      const json = text.startsWith('{')
        ? text
        : (text.split('\n').find((line) => line.startsWith('data: ')) ?? '').slice(6);
      expect(JSON.parse(json)).toMatchObject({
        id: 1,
        result: { serverInfo: { name: 'apiprofiler' } },
      });
    });

    it('lets the application answer everything else', async () => {
      const response = await fetch(`${app.url}/nowhere`);
      expect(response.status).toBe(404);
      await response.text();
      const profile = await profileOf(response);
      expect(profile.summary.status).toBe(404);
      expect(profile.summary.route).toBeUndefined();
    });
  });
}
