// The two adapters of docs/adapters.md, on two small frameworks written here: what the guide says
// must work as it says.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ExceptionCollector, Profile, RoutingCollector } from '@apiprofiler/core';
import { MemoryStorage } from '@apiprofiler/core';
import { afterEach, describe, expect, it } from 'vitest';
import type { ProfilerOptions } from '../src/index.ts';
import {
  ensureRequestProfile,
  getRuntime,
  handleNodeRequest,
  handleProfilerRequest,
  lifecycleStep,
  openFetchProfile,
  profileOf,
  profileOfRequest,
  recordHandlerError,
  startAdapter,
} from '../src/index.ts';

// --- A framework on node:http: routes with parameters, hooks around each request. ---------------

type Handler = (request: IncomingMessage, params: Record<string, string>) => unknown;
interface Route {
  readonly method: string;
  readonly path: string;
  readonly handler: Handler;
}
interface Hooks {
  onRequest?: (request: IncomingMessage, response: ServerResponse) => Promise<boolean>;
  onRoute?: (request: IncomingMessage, route: Route, params: Record<string, string>) => void;
  onError?: (request: IncomingMessage, error: unknown) => void;
}

function tiny() {
  const routes: Route[] = [];
  const hooks: Hooks = {};
  return {
    routes,
    hooks,
    get(path: string, handler: Handler): void {
      routes.push({ method: 'GET', path, handler });
    },
    async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
      if ((await hooks.onRequest?.(request, response)) === true) return;
      const url = new URL(request.url ?? '/', 'http://localhost');
      for (const route of routes) {
        const names: string[] = [];
        const pattern = route.path.replace(/:(\w+)/g, (_, name: string) => {
          names.push(name);
          return '([^/]+)';
        });
        const found = new RegExp(`^${pattern}$`).exec(url.pathname);
        if (request.method !== route.method || found === null) continue;
        const params = Object.fromEntries(names.map((name, index) => [name, found[index + 1]]));
        hooks.onRoute?.(request, route, params as Record<string, string>);
        try {
          response.end(
            JSON.stringify(await route.handler(request, params as Record<string, string>)),
          );
        } catch (error) {
          hooks.onError?.(request, error);
          response.statusCode = 500;
          response.end('failed');
        }
        return;
      }
      response.statusCode = 404;
      response.end('not found');
    },
  };
}

// The adapter, as docs/adapters.md writes it.
function profileTiny(app: ReturnType<typeof tiny>, options: ProfilerOptions = {}): void {
  const runtime = startAdapter('tiny', options);
  if (runtime === undefined) return;
  runtime.routes = () =>
    app.routes.map((route) => ({
      method: route.method,
      path: route.path,
      handler: route.handler.name || 'anonymous',
    }));
  app.hooks.onRequest = async (request, response) => {
    if (await handleNodeRequest(runtime, request, response)) return true;
    ensureRequestProfile(runtime, request, response);
    return false;
  };
  app.hooks.onRoute = (request, route, params) => {
    profileOfRequest(request)?.setRoute(route.path, route.handler.name || 'anonymous', params);
  };
  app.hooks.onError = (request, error) => {
    recordHandlerError(runtime, profileOfRequest(request), error);
  };
}

// --- A framework of fetch handlers: a Request in, a Response out. -------------------------------

type FetchHandler = (request: Request) => Promise<Response>;

function profileFetch(handler: FetchHandler, options: ProfilerOptions = {}): FetchHandler {
  const runtime = startAdapter('fetchy', options);
  if (runtime === undefined) return handler;
  return async (request) => {
    const answer = await handleProfilerRequest(runtime, request);
    if (answer !== undefined) return answer;
    const opened = openFetchProfile(runtime, request);
    if (opened === undefined) return handler(request);
    let response: Response | undefined;
    try {
      response = await opened.run(() => handler(request));
      return response;
    } catch (error) {
      recordHandlerError(runtime, opened.profile, error);
      throw error;
    } finally {
      opened.finish(response);
    }
  };
}

afterEach(async () => {
  await getRuntime()?.stop();
});

async function listen(
  handle: (request: IncomingMessage, response: ServerResponse) => Promise<void>,
): Promise<{ url: string; close(): Promise<void> }> {
  const server = createServer((request, response) => void handle(request, response));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

describe('the adapter guide', () => {
  it('profiles a framework on node:http: route, handler, parameters, errors, routes, the UI', async () => {
    const storage = new MemoryStorage();
    const app = tiny();
    app.get('/users/:id', function showUser(_request, params) {
      const done = lifecycleStep('loadUser');
      done(false);
      return { id: params['id'] };
    });
    app.get('/fails', function failing() {
      throw new Error('tiny failure');
    });
    profileTiny(app, { storage, port: 0 });
    const server = await listen((request, response) => app.handle(request, response));
    try {
      const response = await fetch(`${server.url}/users/7`);
      expect(await response.text()).toBe('{"id":"7"}');
      const profile: Profile = await profileOf(response, { storage });
      expect(profile.summary.route).toBe('/users/:id');
      expect(profile.app.framework?.name).toBe('tiny');
      const routing = profile.collectors['routing'] as RoutingCollector;
      expect(routing).toMatchObject({ handler: 'showUser', params: { id: '7' } });
      expect(routing.routes.map((route) => route.handler)).toEqual(['showUser', 'failing']);
      expect(profile.spans.map((span) => span.name)).toContain('loadUser');

      const failed = await fetch(`${server.url}/fails`);
      await failed.text();
      const failure = await profileOf(failed, { storage });
      const { errors } = failure.collectors['exception'] as ExceptionCollector;
      expect(errors.map((error) => error.message)).toEqual(['tiny failure']);

      // The profiler's UI, in the application.
      const ui = await fetch(`${server.url}/_profiler`);
      expect(ui.status).toBe(200);
      expect(ui.headers.get('content-type')).toMatch(/text\/html/);
    } finally {
      await server.close();
    }
  });

  it('profiles a framework of fetch handlers', async () => {
    const storage = new MemoryStorage();
    const handler = profileFetch(
      async (request) => {
        const url = new URL(request.url);
        if (url.pathname === '/fails') throw new Error('fetch failure');
        console.log('handled', url.pathname);
        return new Response('ok');
      },
      { storage, port: 0 },
    );
    const response = await handler(new Request('http://localhost/hello'));
    expect(response.headers.get('x-debug-token')).toMatch(/^[0-9a-z]{14}$/);
    const profile = await profileOf(response, { storage });
    expect(profile.app.framework?.name).toBe('fetchy');
    expect(JSON.stringify(profile.collectors['logs'])).toContain('handled /hello');

    await expect(handler(new Request('http://localhost/fails'))).rejects.toThrow('fetch failure');
    // Written once the request is over: a moment later.
    let failures = await storage.list({ urlContains: '/fails' });
    for (let attempt = 0; attempt < 100 && failures.length === 0; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      failures = await storage.list({ urlContains: '/fails' });
    }
    expect(failures[0]?.summary.counts.exceptions).toBe(1);

    // A server gives each request its Host; a local one is let in.
    const ui = await handler(
      new Request('http://localhost/_profiler', { headers: { host: 'localhost' } }),
    );
    expect(ui.status).toBe(200);
  });
});
