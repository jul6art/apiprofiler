import type { IncomingMessage } from 'node:http';
import type { ProfilerOptions } from '@apiprofiler/node';
import {
  handleProfilerRequest,
  profileOfRequest,
  recordHandlerError,
  startAdapter,
} from '@apiprofiler/node';
import type { MiddlewareHandler } from 'hono';
import { matchedRoutes } from 'hono/route';

export type { ProfilerOptions } from '@apiprofiler/node';

/**
 * The Hono middleware: `app.use(profiler())`, before the routes. It serves the profiler under
 * `/_profiler` and adds the route, the handler, the parameters and the errors to each profile.
 * Profiles need the Node request, which `@hono/node-server` passes in `c.env.incoming`.
 */
export function profiler(options: ProfilerOptions = {}): MiddlewareHandler {
  const runtime = startAdapter('hono', options);
  if (runtime === undefined) {
    return async (_context, next) => {
      await next();
    };
  }

  return async function apiprofiler(context, next) {
    const answer = await handleProfilerRequest(runtime, context.req.raw);
    if (answer !== undefined) return answer;

    const incoming = (context.env as { incoming?: IncomingMessage } | undefined)?.incoming;
    const profile = incoming === undefined ? undefined : profileOfRequest(incoming);
    await next();
    if (profile === undefined) return undefined;

    try {
      if (context.error !== undefined) recordHandlerError(runtime, profile, context.error);
      // Hono's auth middlewares keep the user in the context: jwt() as jwtPayload.
      const read = context.get as unknown as (key: string) => unknown;
      const user = read('user') ?? read('jwtPayload');
      if (user !== undefined) profile.setUser(user);
      // The endpoint is the last matched route that is not a middleware on every path.
      const routes = matchedRoutes(context);
      let index = routes.length - 1;
      while (index >= 0 && isMiddleware(routes[index], apiprofiler)) index--;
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
    return undefined;
  };
}

function isMiddleware(
  route: { path: string; handler: unknown } | undefined,
  self: unknown,
): boolean {
  return route === undefined || route.handler === self || route.path === '*' || route.path === '/*';
}
