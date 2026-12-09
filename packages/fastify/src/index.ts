import type { RouteEntry, ValidationInput } from '@apiprofiler/core';
import type { ProfilerOptions, Runtime } from '@apiprofiler/node';
import {
  ensureRequestProfile,
  handleNodeRequest,
  profileOfRequest,
  recordHandlerError,
  shapeOf,
  sizeOf,
  startAdapter,
} from '@apiprofiler/node';
import type { FastifyPluginAsync, FastifyReply, FastifyRequest, HTTPMethods } from 'fastify';
import fastifyPlugin from 'fastify-plugin';

export type { ProfileOfOptions, ProfilerOptions, ResponseLike } from '@apiprofiler/node';
export { profileOf } from '@apiprofiler/node';

// HEAD comes with GET: Fastify exposes it on its own.
const METHODS: HTTPMethods[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];

const plugin: FastifyPluginAsync<ProfilerOptions> = async (fastify, options) => {
  const runtime = startAdapter('fastify', options);
  if (runtime === undefined) return;

  // The profiler answers in `onRequest`, before Fastify reads the body: the MCP server reads it.
  const serve = async (request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply> => {
    reply.hijack();
    try {
      if (!(await handleNodeRequest(runtime, request.raw, reply.raw))) {
        reply.raw.statusCode = 404;
        reply.raw.end();
      }
    } catch (error) {
      runtime.reportError(error);
      if (!reply.raw.headersSent) reply.raw.statusCode = 500;
      reply.raw.end();
    }
    return reply;
  };
  const path = runtime.options.path;
  // Every route registered after the plugin: the plugin is registered first.
  const routes: RouteEntry[] = [];
  fastify.addHook('onRoute', (route) => {
    if (route.url === path || route.url.startsWith(`${path}/`)) return;
    const name = (route.handler as { name?: string } | undefined)?.name;
    for (const method of Array.isArray(route.method) ? route.method : [route.method]) {
      if (
        method === 'HEAD' &&
        route.prefixTrailingSlash !== undefined &&
        !Array.isArray(route.method)
      )
        continue;
      routes.push({
        method,
        path: route.url,
        handler: name === undefined || name === '' ? 'anonymous' : name,
      });
    }
  });
  runtime.routes = () =>
    routes.filter(
      (route) =>
        route.method !== 'HEAD' ||
        !routes.some((other) => other.method === 'GET' && other.path === route.path),
    );
  for (const url of [path, `${path}/*`]) {
    fastify.route({ method: METHODS, url, onRequest: serve, handler: async () => undefined });
  }

  // A request that does not come through the server, such as inject() in a test, gets its profile
  // here. A callback hook: the profile becomes current for the rest of the request.
  fastify.addHook('onRequest', (request, reply, done) => {
    ensureRequestProfile(runtime, request.raw, reply.raw);
    watchReplyViews(runtime, reply);
    done();
  });

  fastify.addHook('onRequest', async (request) => {
    const profile = profileOfRequest(request.raw);
    const route = request.routeOptions.url;
    if (profile === undefined || route === undefined) return;
    const handler = request.routeOptions.handler as { name?: string } | undefined;
    profile.setRoute(
      route,
      handler?.name !== undefined && handler.name !== '' ? handler.name : 'anonymous',
      { ...(request.params as Record<string, string> | undefined) },
    );
  });

  // The serialization of the response: from the value the handler gave to the payload sent, by
  // the route's response schema (fast-json-stringify) or JSON.stringify.
  const serializing = new WeakMap<object, { start: number; shape: string | undefined }>();
  fastify.addHook('preSerialization', async (request, _reply, payload) => {
    if (profileOfRequest(request.raw) !== undefined)
      serializing.set(request, { start: runtime.recorder.now(), shape: shapeOf(payload) });
    return payload;
  });
  fastify.addHook('onSend', async (request, reply, payload) => {
    const started = serializing.get(request);
    const profile = profileOfRequest(request.raw);
    if (started === undefined || profile === undefined) return payload;
    serializing.delete(request);
    const schemas = request.routeOptions.schema?.response as Record<string, unknown> | undefined;
    const status = String(reply.statusCode);
    const schema =
      schemas === undefined
        ? undefined
        : [status, `${status[0]}xx`, 'default'].find((key) => schemas[key] !== undefined);
    const bytes = sizeOf(payload);
    profile.addSerialization({
      serializer: schema === undefined ? 'JSON.stringify' : 'fast-json-stringify',
      ...(schema === undefined ? {} : { schema: `response ${schema}` }),
      ...(started.shape === undefined ? {} : { shape: started.shape }),
      ...(bytes === undefined ? {} : { bytes }),
      startTime: started.start,
      durationMs: runtime.recorder.now() - started.start,
    });
    return payload;
  });

  // Authentication and session plugins put the user and the session (@fastify/session,
  // @fastify/secure-session) on Fastify's request, not on Node's.
  fastify.addHook('onResponse', async (request) => {
    const profile = profileOfRequest(request.raw);
    const { user, session } = request as { user?: unknown; session?: unknown };
    if (user !== undefined) profile?.setUser(user);
    if (session !== undefined) profile?.setSession(plainSession(session));
  });

  fastify.addHook('onError', async (request, _reply, error) => {
    const profile = profileOfRequest(request.raw);
    const failure = validationFailure(error);
    if (failure === undefined) recordHandlerError(runtime, profile, error);
    else profile?.addValidationFailure(failure);
  });
};

/** The Fastify plugin: `await app.register(profiler)`, with the profiler's options if any. */
const profiler: FastifyPluginAsync<ProfilerOptions> = fastifyPlugin(plugin, {
  name: '@apiprofiler/fastify',
  fastify: '5.x',
});

export default profiler;
export { profiler };

interface SchemaError {
  readonly instancePath?: unknown;
  readonly keyword?: unknown;
  readonly message?: unknown;
  readonly params?: { readonly missingProperty?: unknown };
}

/** The errors of a schema validation (Ajv's, as Fastify attaches them), by path. */
function validationFailure(error: unknown): ValidationInput | undefined {
  const { validation, validationContext } = error as {
    validation?: unknown;
    validationContext?: unknown;
  };
  if (!Array.isArray(validation)) return undefined;
  return {
    source: 'fastify',
    ...(typeof validationContext === 'string' ? { location: validationContext } : {}),
    errors: (validation as SchemaError[]).map((item) => {
      // `/items/0/name` reads `items.0.name`; a missing property is named in the params.
      const pointer = typeof item.instancePath === 'string' ? item.instancePath : '';
      const missing = item.params?.missingProperty;
      const path = [
        ...pointer
          .split('/')
          .slice(1)
          .map((part) => part.replaceAll('~1', '/').replaceAll('~0', '~')),
        ...(typeof missing === 'string' ? [missing] : []),
      ].join('.');
      return {
        ...(path === '' ? {} : { path }),
        message: typeof item.message === 'string' ? item.message : 'invalid',
        ...(typeof item.keyword === 'string' ? { keyword: item.keyword } : {}),
      };
    }),
  };
}

type ViewMethod = (
  this: FastifyReply,
  page: unknown,
  data?: unknown,
  ...rest: unknown[]
) => unknown;

/** The prototypes whose view methods are wrapped, with the names wrapped on each. */
const watchedViews = new WeakMap<object, Set<string>>();

/**
 * Records the templates @fastify/view renders: `reply.view()` and `reply.viewAsync()` live on the
 * prototype of Fastify's replies, where they are wrapped once, the first time a request sees them.
 */
function watchReplyViews(runtime: Runtime, reply: FastifyReply): void {
  for (const name of ['view', 'viewAsync']) {
    let owner: object | null = reply;
    while (owner !== null && !Object.hasOwn(owner, name)) owner = Object.getPrototypeOf(owner);
    if (owner === null || owner === reply) continue;
    const names = watchedViews.get(owner) ?? new Set<string>();
    if (names.has(name)) continue;
    const original = (owner as Record<string, unknown>)[name];
    if (typeof original !== 'function') continue;
    names.add(name);
    watchedViews.set(owner, names);
    (owner as Record<string, unknown>)[name] = async function view(
      this: FastifyReply,
      page: unknown,
      data?: unknown,
      ...rest: unknown[]
    ): Promise<unknown> {
      const profile = profileOfRequest(this.request.raw);
      if (profile === undefined) return (original as ViewMethod).call(this, page, data, ...rest);
      const startTime = runtime.recorder.now();
      const record = (error: unknown): void => {
        try {
          const locals = (this as { locals?: unknown }).locals;
          profile.addRender({
            template: typeof page === 'string' ? page : '(inline template)',
            startTime,
            durationMs: runtime.recorder.now() - startTime,
            keys: [...new Set([...keysOf(locals), ...keysOf(data)])],
            ...(error === undefined
              ? {}
              : { error: error instanceof Error ? error.message : String(error) }),
          });
        } catch (failure) {
          runtime.reportError(failure);
        }
      };
      try {
        const result = await (original as ViewMethod).call(this, page, data, ...rest);
        record(undefined);
        return result;
      } catch (error) {
        record(error);
        throw error;
      }
    };
  }
}

function keysOf(value: unknown): string[] {
  return typeof value === 'object' && value !== null ? Object.keys(value) : [];
}

/**
 * The values of a Fastify session: @fastify/secure-session keeps them behind `data()`, the
 * others as the session's own properties.
 */
function plainSession(session: unknown): unknown {
  const data = (session as { data?: unknown }).data;
  if (typeof data !== 'function') return session;
  try {
    return (data as () => unknown).call(session) ?? session;
  } catch {
    return session;
  }
}
