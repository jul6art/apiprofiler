import type { IncomingMessage } from 'node:http';
import type { ActiveProfile } from '@apiprofiler/core';
import type { FetchProfile, ProfilerOptions, Runtime } from '@apiprofiler/node';
import {
  handleProfilerRequest,
  openFetchProfile,
  profileOfRequest,
  recordHandlerError,
  startAdapter,
} from '@apiprofiler/node';
import type { Context, MiddlewareHandler } from 'hono';
import { matchedRoutes } from 'hono/route';
import { recordJson, watchJson } from './serializer.ts';
import { describeRefusedInput } from './validation.ts';
import { watchRender } from './views.ts';

export type { ProfileOfOptions, ProfilerOptions, ResponseLike } from '@apiprofiler/node';
export { profileOf } from '@apiprofiler/node';

/**
 * The Hono middleware: `app.use(profiler())`, before the routes. It serves the profiler under
 * `/_profiler` and adds the route, the handler, the parameters, the errors, the views `c.render`
 * renders and the inputs Hono's validators refuse to each profile.
 * Under `@hono/node-server`, the profile is the Node request's (`c.env.incoming`); a request
 * without one, such as `app.request()` in a test, gets a profile of its own.
 */
export function profiler(options: ProfilerOptions = {}): MiddlewareHandler {
  const runtime = startAdapter('hono', options);
  if (runtime === undefined) {
    return async (_context, next) => {
      await next();
    };
  }

  const middleware: MiddlewareHandler = async function apiprofiler(context, next) {
    const answer = await handleProfilerRequest(runtime, context.req.raw);
    if (answer !== undefined) return answer;

    const incoming = (context.env as { incoming?: IncomingMessage } | undefined)?.incoming;
    let fetched: FetchProfile | undefined;
    if (incoming === undefined) {
      try {
        fetched = openFetchProfile(runtime, context.req.raw, bunPort(context.env));
      } catch (error) {
        runtime.reportError(error);
      }
    }
    const profile = incoming === undefined ? fetched?.profile : profileOfRequest(incoming);
    if (profile !== undefined) watchRender(runtime, context, profile);
    const jsonCall = profile === undefined ? undefined : watchJson(runtime, context);
    try {
      await (fetched === undefined ? next() : fetched.run(next));
      if (profile !== undefined) {
        describeRequest(runtime, context, profile, middleware);
        await describeRefusedInput(runtime, context, profile);
        const call = jsonCall?.();
        if (call !== undefined) recordJson(runtime, profile, call);
      }
    } finally {
      fetched?.finish(context.res);
    }
    return undefined;
  };
  return middleware;
}

/** The port of the `Bun.serve` server, which Bun gives as the environment of `app.fetch`. */
function bunPort(env: unknown): number | undefined {
  if (!('Bun' in globalThis)) return undefined;
  const given = env as { port?: unknown; server?: { port?: unknown } } | null | undefined;
  const port = given?.server?.port ?? given?.port;
  return typeof port === 'number' ? port : undefined;
}

/** Adds the route, the handler, the parameters, the user and the error to the profile. */
function describeRequest(
  runtime: Runtime,
  context: Context,
  profile: ActiveProfile,
  middleware: MiddlewareHandler,
): void {
  try {
    if (context.error !== undefined) recordHandlerError(runtime, profile, context.error);
    // Hono's auth middlewares keep the user in the context: jwt() as jwtPayload.
    const read = context.get as unknown as (key: string) => unknown;
    const user = read('user') ?? read('jwtPayload');
    if (user !== undefined) profile.setUser(user);
    // The endpoint is the last matched route that is not a middleware on every path.
    const routes = matchedRoutes(context);
    let index = routes.length - 1;
    while (index >= 0 && isMiddleware(routes[index], middleware)) index--;
    const endpoint = routes[index];
    if (endpoint !== undefined) {
      // `param()` reads the parameters of the route at `routeIndex`.
      const previous = context.req.routeIndex;
      context.req.routeIndex = index;
      const params = context.req.param();
      context.req.routeIndex = previous;
      const name = endpoint.handler.name;
      profile.setRoute(endpoint.path, name === '' ? 'anonymous' : name, { ...params });
    }
  } catch (error) {
    runtime.reportError(error);
  }
}

function isMiddleware(
  route: { path: string; handler: unknown } | undefined,
  self: unknown,
): boolean {
  return route === undefined || route.handler === self || route.path === '*' || route.path === '/*';
}
