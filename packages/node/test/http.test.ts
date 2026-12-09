import { EventEmitter } from 'node:events';
import { request as httpRequest } from 'node:http';
import type {
  DumpCollector,
  EventsCollector,
  LogsCollector,
  RequestCollector,
  SpanRecord,
} from '@apiprofiler/core';
import { MemoryStorage, REDACTED } from '@apiprofiler/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { currentToken, dump, measure } from '../src/api.ts';
import { watchEvents } from '../src/events.ts';
import type { Runtime } from '../src/runtime.ts';
import { start } from '../src/runtime.ts';
import { listen, waitForProfile } from './helpers.ts';

const storage = new MemoryStorage();
const bus = new EventEmitter();
bus.on('order.created', () => {});
bus.on('order.created', () => {});
let runtime: Runtime;
let app: Awaited<ReturnType<typeof listen>>;
/** Called when the /hang route receives its request. */
let hung: (() => void) | undefined;

beforeAll(async () => {
  runtime = start({ storage, port: 7400 }) as Runtime;
  app = await listen(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost');
    if (url.pathname === '/json') {
      let body = '';
      for await (const chunk of request) body += String(chunk);
      console.log('received', JSON.parse(body));
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ echoed: JSON.parse(body), secret: 's' }));
    } else if (url.pathname === '/slow-log') {
      const id = url.searchParams.get('id');
      await new Promise((resolve) => setTimeout(resolve, Number(url.searchParams.get('wait'))));
      console.warn(`log of ${id}`);
      response.end(currentToken());
    } else if (url.pathname === '/cors') {
      response.setHeader('Access-Control-Allow-Origin', '*');
      response.setHeader('Access-Control-Expose-Headers', 'X-Custom');
      response.end('ok');
    } else if (url.pathname === '/debug') {
      dump({ user: 'ada', password: 'p' }, 'user');
      const value = await measure('compute', async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        return 42;
      });
      response.end(String(value));
    } else if (url.pathname === '/events') {
      bus.emit('order.created', { id: 7 });
      bus.emit('order.unheard');
      response.end('ok');
    } else if (url.pathname === '/deprecated') {
      process.emitWarning('the v1 API is going away', {
        type: 'DeprecationWarning',
        code: 'APP001',
      });
      await new Promise((resolve) => setTimeout(resolve, 5));
      response.end('ok');
    } else if (url.pathname === '/old') {
      response.statusCode = 302;
      response.setHeader('location', '/new?from=old');
      response.end();
    } else if (url.pathname === '/block') {
      const end = Date.now() + 80;
      while (Date.now() < end) {
        // Blocks the event loop on purpose.
      }
      response.end('done');
    } else if (url.pathname === '/me') {
      (request as unknown as { user: unknown }).user = {
        id: 7,
        username: 'ada',
        roles: ['admin', 'billing'],
        password: 'x',
      };
      response.end('me');
    } else if (url.pathname === '/page') {
      const html =
        '<!doctype html><html><head lang="en"><script src="/app.js"></script></head><body><h1>Page</h1></body></html>';
      response.setHeader('content-type', 'text/html; charset=utf-8');
      response.setHeader('content-length', Buffer.byteLength(html));
      response.end(html);
    } else if (url.pathname === '/streamed-page') {
      response.setHeader('content-type', 'text/html');
      response.write('<html><body>');
      response.end('</body></html>');
    } else if (url.pathname === '/binary') {
      response.setHeader('content-type', 'image/png');
      response.end(Buffer.alloc(100));
    } else if (url.pathname === '/hang') {
      // Never answers: the client gives up.
      hung?.();
    } else {
      response.statusCode = 404;
      response.end('not found');
    }
  });
});

afterAll(async () => {
  await app.close();
  await runtime.stop();
});

describe('request profiles without the preload', () => {
  it('puts the token and the link of the profile on the response', async () => {
    const response = await fetch(`${app.url}/missing`);
    const token = response.headers.get('x-debug-token');
    expect(token).toMatch(/^[0-9a-z]{14}$/);
    expect(response.headers.get('x-debug-token-link')).toBe(
      `http://127.0.0.1:7400/_profiler/${token}`,
    );
    await response.text();
    const profile = await waitForProfile(storage, token);
    expect(profile.summary).toMatchObject({ method: 'GET', url: '/missing', status: 404 });
    expect(profile.spans.map((span: SpanRecord) => span.name)).toEqual(['GET /missing']);
  });

  it('captures and redacts the bodies, headers and logs', async () => {
    const response = await fetch(`${app.url}/json?apikey=k`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer t', cookie: 'sid=1' },
      body: JSON.stringify({ name: 'n', password: 'p' }),
    });
    await response.json();
    const profile = await waitForProfile(storage, response.headers.get('x-debug-token'));
    const request = profile.collectors['request'] as RequestCollector;
    expect(profile.summary.url).toBe(`/json?apikey=${REDACTED}`);
    expect(request.headers['authorization']).toBe(REDACTED);
    expect(request.headers['cookie']).toBe(REDACTED);
    expect(request.cookies).toEqual(['sid']);
    expect(request.body?.value).toEqual({ name: 'n', password: REDACTED });
    expect(request.response?.body?.value).toEqual({
      echoed: { name: 'n', password: REDACTED },
      secret: REDACTED,
    });
    const logs = profile.collectors['logs'] as LogsCollector;
    expect(logs.entries.map((entry) => entry.message)).toEqual([
      "received { name: 'n', password: 'p' }",
    ]);
    expect(logs.entries[0]?.context).toEqual([
      { t: 'object', props: { name: 'n', password: { t: 'redacted' } } },
    ]);
  });

  it('files the logs of concurrent requests in their own profiles', async () => {
    const responses = await Promise.all(
      [30, 10, 20].map((wait, id) => fetch(`${app.url}/slow-log?id=${id}&wait=${wait}`)),
    );
    for (const [id, response] of responses.entries()) {
      const token = response.headers.get('x-debug-token');
      expect(await response.text()).toBe(token);
      const profile = await waitForProfile(storage, token);
      const logs = profile.collectors['logs'] as LogsCollector;
      expect(logs.entries.map((entry) => entry.message)).toEqual([`log of ${id}`]);
      expect(profile.summary.counts.logWarnings).toBe(1);
    }
  });

  it('leaves static files, health probes and the profiler alone', async () => {
    for (const path of ['/favicon.ico', '/healthz', '/_profiler/latest']) {
      const response = await fetch(`${app.url}${path}`);
      expect(response.headers.get('x-debug-token')).toBeNull();
      await response.text();
    }
  });

  it('exposes the token headers to other origins', async () => {
    const response = await fetch(`${app.url}/cors`);
    expect(response.headers.get('access-control-expose-headers')).toBe(
      'X-Custom, X-Debug-Token, X-Debug-Token-Link',
    );
    await response.text();
  });

  it('records dumps with their call site, and measured sections', async () => {
    const response = await fetch(`${app.url}/debug`);
    expect(await response.text()).toBe('42');
    const profile = await waitForProfile(storage, response.headers.get('x-debug-token'));
    const dumps = (profile.collectors['dump'] as DumpCollector).dumps;
    expect(dumps).toHaveLength(1);
    expect(dumps[0]?.label).toBe('user');
    expect(dumps[0]?.value).toEqual({
      t: 'object',
      props: { user: 'ada', password: { t: 'redacted' } },
    });
    expect(dumps[0]?.origin?.file).toMatch(/http\.test\.ts$/);
    const section = profile.spans.find((span) => span.name === 'compute');
    expect(section?.category).toBe('section');
    expect(section?.duration).toBeGreaterThanOrEqual(4);
  });

  it('reports an event loop blocked by the request', async () => {
    const response = await fetch(`${app.url}/block`);
    await response.text();
    const profile = await waitForProfile(storage, response.headers.get('x-debug-token'));
    expect(profile.summary.alerts).toContain('event-loop-blocked');
  });

  it('keeps the size of a binary body but not its bytes', async () => {
    const response = await fetch(`${app.url}/binary`);
    await response.arrayBuffer();
    const profile = await waitForProfile(storage, response.headers.get('x-debug-token'));
    expect((profile.collectors['request'] as RequestCollector).response?.body).toEqual({
      contentType: 'image/png',
      size: 100,
      truncated: false,
      omitted: 'binary',
    });
  });

  it('marks the response of a request the client gave up on', async () => {
    const received = new Promise<void>((resolve) => {
      hung = resolve;
    });
    const request = httpRequest({ host: '127.0.0.1', port: new URL(app.url).port, path: '/hang' });
    request.on('error', () => {});
    request.end();
    // The client gives up once the server has the request, however long that takes.
    await received;
    request.destroy();
    let header: { token: string } | undefined;
    for (let attempt = 0; attempt < 100 && header === undefined; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      [header] = await storage.list({ urlContains: '/hang' });
    }
    const profile = await waitForProfile(storage, header?.token ?? null);
    expect((profile.collectors['request'] as RequestCollector).response?.aborted).toBe(true);
  });

  it('serves the profiler on a local port when no adapter mounts it', async () => {
    for (let attempt = 0; attempt < 50 && runtime.localServer === undefined; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(runtime.localServer?.port).toBe(7400);
    const missing = await fetch('http://127.0.0.1:7400/_profiler/api/nothing');
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: 'Not found' });
    const elsewhere = await fetch('http://127.0.0.1:7400/somewhere', { redirect: 'manual' });
    expect(elsewhere.status).toBe(302);
    expect(elsewhere.headers.get('location')).toBe('/_profiler');
    await elsewhere.text();
    const forbidden = await new Promise<number>((resolve) => {
      httpRequest(
        { host: '127.0.0.1', port: 7400, path: '/_profiler', headers: { host: 'evil.test' } },
        (incoming) => {
          incoming.resume();
          resolve(incoming.statusCode ?? 0);
        },
      ).end();
    });
    expect(forbidden).toBe(403);
  });

  it('injects the toolbar in the HTML pages, once an adapter serves the profiler', async () => {
    const before = await (await fetch(`${app.url}/page`)).text();
    expect(before).not.toContain('toolbar.js');
    runtime.mounted = true;
    try {
      const response = await fetch(`${app.url}/page`);
      const html = await response.text();
      const token = response.headers.get('x-debug-token');
      expect(html).toBe(
        // The script that watches the page's calls before the page's own scripts, which may call
        // the API as they start; the toolbar, a module, at the end.
        `<!doctype html><html><head lang="en"><script src="/_profiler/assets/client/calls.js"></script><script src="/app.js"></script></head><body><h1>Page</h1><script type="module" src="/_profiler/assets/client/toolbar.js" data-apiprofiler-token="${token}" data-apiprofiler-base="/_profiler"></script></body></html>`,
      );
      expect(Number(response.headers.get('content-length'))).toBe(Buffer.byteLength(html));
      const profile = await waitForProfile(storage, token);
      expect(
        (profile.collectors['request'] as RequestCollector).response?.body?.text,
      ).not.toContain('toolbar.js');
      expect(await (await fetch(`${app.url}/streamed-page`)).text()).toBe(
        '<html><body></body></html>',
      );
      expect(
        await (
          await fetch(`${app.url}/json`, {
            method: 'POST',
            body: '{}',
            headers: { 'content-type': 'application/json' },
          })
        ).text(),
      ).not.toContain('toolbar');
    } finally {
      runtime.mounted = false;
    }
  });

  it('records the user a request was made as', async () => {
    const response = await fetch(`${app.url}/me`);
    await response.text();
    const profile = await waitForProfile(storage, response.headers.get('x-debug-token'));
    expect(profile.summary.user).toBe('ada');
    expect(profile.collectors['security']).toEqual({
      label: 'ada',
      roles: ['admin', 'billing'],
      user: {
        t: 'object',
        props: {
          id: 7,
          username: 'ada',
          roles: { t: 'array', items: ['admin', 'billing'] },
          password: { t: 'redacted' },
        },
      },
    });
  });

  it('records the events of a watched emitter, and stops when told', async () => {
    const stop = watchEvents(bus, { name: 'bus' });
    expect(watchEvents(bus)).toBe(stop);
    const response = await fetch(`${app.url}/events`);
    await response.text();
    stop();
    const profile = await waitForProfile(storage, response.headers.get('x-debug-token'));
    const events = (profile.collectors['events'] as EventsCollector).events;
    expect(events.map((event) => [event.emitter, event.event, event.listeners])).toEqual([
      ['bus', 'order.created', 2],
      ['bus', 'order.unheard', 0],
    ]);
    expect(events[0]?.origin?.file).toMatch(/http\.test\.ts$/);
    expect(Object.hasOwn(bus, 'emit')).toBe(false);
  });

  it('records a deprecation once, not again as the error Node prints for it', async () => {
    const response = await fetch(`${app.url}/deprecated`);
    await response.text();
    const profile = await waitForProfile(storage, response.headers.get('x-debug-token'));
    const entries = (profile.collectors['logs'] as LogsCollector).entries;
    expect(entries.map((entry) => [entry.level, entry.source])).toEqual([
      ['deprecation', 'process'],
    ]);
    expect(profile.summary.alerts).not.toContain('error-log');
  });

  it('links the request that follows a redirect to the redirect', async () => {
    const response = await fetch(`${app.url}/old`);
    await response.text();
    expect(new URL(response.url).pathname).toBe('/new');
    const landed = await waitForProfile(storage, response.headers.get('x-debug-token'));
    const [redirect] = await storage.list({ urlContains: '/old' });
    expect(redirect?.summary.status).toBe(302);
    expect(landed.summary).toMatchObject({ url: '/new?from=old', redirectedFrom: redirect?.token });
    // The redirect is used once: the next request to the same address stands alone.
    const again = await fetch(`${app.url}/new?from=old`);
    await again.text();
    const alone = await waitForProfile(storage, again.headers.get('x-debug-token'));
    expect(alone.summary.redirectedFrom).toBeUndefined();
  });

  it('records nothing outside a request', () => {
    expect(currentToken()).toBeUndefined();
    expect(() => dump('nowhere')).not.toThrow();
    expect(measure('outside', () => 1)).toBe(1);
  });
});
