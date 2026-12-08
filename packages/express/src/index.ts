import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ActiveProfile } from '@apiprofiler/core';
import type { ProfilerOptions, Runtime } from '@apiprofiler/node';
import {
  ensureRequestProfile,
  expressRoutes,
  handleNodeRequest,
  profileOfRequest,
  recordHandlerError,
  startAdapter,
  watchExpressJson,
  watchExpressViews,
} from '@apiprofiler/node';

export type { ProfileOfOptions, ProfilerOptions, ResponseLike } from '@apiprofiler/node';
export { profileOf } from '@apiprofiler/node';

/** The parts of an Express request the adapter reads; Express 4 and 5 both have them. */
interface ExpressRequest extends IncomingMessage {
  readonly app?: ExpressApp;
  readonly baseUrl?: string;
  readonly params?: Record<string, string>;
  readonly route?: {
    readonly path?: unknown;
    readonly stack?: readonly { readonly handle?: unknown }[];
  };
}

interface ExpressApp {
  readonly _router?: { readonly stack?: readonly object[] };
  readonly router?: { readonly stack?: readonly object[] };
}

type Next = (error?: unknown) => void;
export type ProfilerMiddleware = (
  request: IncomingMessage,
  response: ServerResponse,
  next: Next,
) => void;

const patchedLayers = new WeakSet<object>();

/**
 * The Express middleware: `app.use(profiler())`, before the routes. It serves the profiler under
 * `/_profiler` and adds the route, the handler, the parameters and the errors to each profile.
 */
export function profiler(options: ProfilerOptions = {}): ProfilerMiddleware {
  const runtime = startAdapter('express', options);
  if (runtime === undefined) return (_request, _response, next) => next();

  return function apiprofiler(request, response, next) {
    const expressRequest = request as ExpressRequest;
    handleNodeRequest(runtime, request, response).then(
      (handled) => {
        if (handled) return;
        // A server that does not publish Node's HTTP diagnostics channels (Bun's node:http): the
        // profile opens here.
        ensureRequestProfile(runtime, request, response);
        const profile = profileOfRequest(request);
        if (profile !== undefined) {
          watchErrors(runtime, expressRequest);
          watchRoutes(runtime, expressRequest);
          watchExpressViews(response);
          watchExpressJson(response);
          response.once('finish', () => recordRoute(profile, expressRequest));
          response.once('close', () => recordRoute(profile, expressRequest));
        }
        next();
      },
      (error: unknown) => {
        runtime.reportError(error);
        next();
      },
    );
  };
}

function recordRoute(profile: ActiveProfile, request: ExpressRequest): void {
  const route = request.route;
  if (route === undefined || profile.route !== undefined) return;
  const path = typeof route.path === 'string' ? route.path : String(route.path);
  const handler = route.stack?.at(-1)?.handle;
  const name = typeof handler === 'function' && handler.name !== '' ? handler.name : undefined;
  profile.setRoute(`${request.baseUrl ?? ''}${path}`, name ?? 'anonymous', {
    ...(request.params ?? {}),
  });
}

/**
 * Errors thrown by a handler, or passed to `next(error)`, all go through the `next` that the
 * router's layer gives the handler: `handleRequest` in Express 5, `handle_request` in Express 4.
 * The layer prototype is wrapped once, to see the error when it is handed on.
 */
function watchErrors(runtime: Runtime, request: ExpressRequest): void {
  const app = request.app;
  if (app === undefined) return;
  let stack: readonly object[] | undefined;
  try {
    stack = app._router?.stack ?? app.router?.stack;
  } catch {
    return; // Express 4 throws on `app.router`.
  }
  const layer = stack?.[0];
  if (layer === undefined) return;
  const prototype = Object.getPrototypeOf(layer) as Record<string, unknown>;
  if (patchedLayers.has(prototype)) return;
  patchedLayers.add(prototype);

  for (const method of ['handleRequest', 'handle_request']) {
    const original = prototype[method];
    if (typeof original !== 'function') continue;
    prototype[method] = function (
      this: unknown,
      incoming: unknown,
      outgoing: unknown,
      next: unknown,
    ) {
      if (typeof next !== 'function' || typeof incoming !== 'object' || incoming === null) {
        return (original as (...args: unknown[]) => unknown).call(this, incoming, outgoing, next);
      }
      const watched = (error?: unknown, ...rest: unknown[]) => {
        if (error !== undefined && error !== null && error !== 'route' && error !== 'router') {
          recordHandlerError(runtime, profileOfRequest(incoming), error);
        }
        return (next as (...args: unknown[]) => unknown)(error, ...rest);
      };
      return (original as (...args: unknown[]) => unknown).call(this, incoming, outgoing, watched);
    };
  }
}

const tables = new WeakMap<object, { routes: ReturnType<typeof expressRoutes>; at: number }>();

/** The route table of the request's application, read again every two seconds at most. */
function watchRoutes(runtime: Runtime, request: ExpressRequest): void {
  const app = request.app;
  if (app === undefined || runtime.routes !== undefined) return;
  runtime.routes = () => {
    const cached = tables.get(app);
    if (cached !== undefined && Date.now() - cached.at < 2000) return cached.routes;
    let stack: readonly object[] | undefined;
    try {
      stack = app._router?.stack ?? app.router?.stack;
    } catch {
      stack = undefined;
    }
    const routes = expressRoutes(stack);
    tables.set(app, { routes, at: Date.now() });
    return routes;
  };
}
