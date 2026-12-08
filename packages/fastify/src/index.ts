import type { RouteEntry, ValidationInput } from '@apiprofiler/core';
import type { ProfilerOptions } from '@apiprofiler/node';
import {
  ensureRequestProfile,
  handleNodeRequest,
  profileOfRequest,
  recordHandlerError,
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

  // Authentication plugins put the user on Fastify's request, not on Node's.
  fastify.addHook('onResponse', async (request) => {
    const user = (request as { user?: unknown }).user;
    if (user !== undefined) profileOfRequest(request.raw)?.setUser(user);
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
