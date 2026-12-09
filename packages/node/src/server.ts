import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import type { ProfileStorage } from '@apiprofiler/core';
import { isAllowedRequest } from '@apiprofiler/core';
import type { McpActions } from '@apiprofiler/mcp';
import { explainQuery, mcpFetchHandler, replayRequest } from '@apiprofiler/mcp';
import { handleUiRequest } from '@apiprofiler/ui';
import { pathOf } from './options.ts';
import type { Runtime } from './runtime.ts';

/** What a handler of the profiler's routes is given. */
export interface HandlerContext {
  readonly storage: ProfileStorage;
  /** Path of the profiler, `/_profiler` by default. */
  readonly basePath: string;
  /** Path below `basePath`, starting with `/` (`/` for the base path itself). */
  readonly subPath: string;
  readonly ide: string;
  /** The MCP action tools the application turned on, if any. */
  readonly mcpActions?: McpActions;
}

/**
 * A handler of the profiler's routes, in web-standard form so that every framework (and the
 * local server) can mount it. It returns nothing for a route it does not serve.
 */
export type ProfilerHandler = (
  request: Request,
  context: HandlerContext,
) => Promise<Response | undefined> | Response | undefined;

/** The MCP server, Streamable HTTP, under `<path>/mcp`. */
const handleMcpRequest: ProfilerHandler = (request, context) =>
  context.subPath === '/mcp'
    ? mcpFetchHandler(context.storage, undefined, context.mcpActions)(request)
    : undefined;

/**
 * EXPLAIN from the database panel, when the application turned the actions on: a POST, which a
 * page of another site cannot send here (Host and Origin are checked first).
 */
const handleExplainRequest: ProfilerHandler = async (request, context) => {
  const match = /^\/api\/profiles\/([0-9a-z]{14})\/queries\/(\d{1,6})\/explain$/.exec(
    context.subPath,
  );
  if (match === null || request.method !== 'POST') return undefined;
  const explain = context.mcpActions?.explain;
  if (explain === undefined)
    return json({ error: 'Turn the actions on (the mcp.actions option) to explain queries.' }, 403);
  const answer = await explainQuery(context.storage, explain, {
    token: match[1] as string,
    queryId: Number(match[2]),
  });
  return answer.isError === true
    ? json({ error: answer.message }, 422)
    : json({ plan: answer.data['plan'] });
};

/**
 * Replays a recorded request from the request panel, when the application turned the actions on:
 * as replay_request does, without its cookies and authorization, to the local application only.
 */
const handleReplayRequest: ProfilerHandler = async (request, context) => {
  const match = /^\/api\/profiles\/([0-9a-z]{14})\/replay$/.exec(context.subPath);
  if (match === null || request.method !== 'POST') return undefined;
  const actions = context.mcpActions;
  if (actions?.replay !== true)
    return json({ error: 'Turn the actions on (the mcp.actions option) to replay requests.' }, 403);
  const cpu = new URL(request.url).searchParams.get('cpu') === '1';
  const answer = await replayRequest(context.storage, actions, {
    token: match[1] as string,
    ...(cpu ? { cpu } : {}),
  });
  return answer.isError === true ? json({ error: answer.message }, 422) : json(answer.data);
};

const handlers: ProfilerHandler[] = [
  handleMcpRequest,
  handleExplainRequest,
  handleReplayRequest,
  handleUiRequest,
];

/** Adds a handler of the profiler's routes; the UI and the MCP server register theirs. */
export function registerHandler(handler: ProfilerHandler): void {
  if (!handlers.includes(handler)) handlers.push(handler);
}

/**
 * Answers a request to the profiler's path, or returns nothing when the request is not for the
 * profiler. Requests whose Host or Origin is not local get a 403: the UI and the MCP server
 * must not be reachable from a page of another site (DNS rebinding).
 */
export async function handleProfilerRequest(
  runtime: Runtime,
  request: Request,
): Promise<Response | undefined> {
  const basePath = runtime.options.path;
  const url = new URL(request.url);
  if (url.pathname !== basePath && !url.pathname.startsWith(`${basePath}/`)) return undefined;

  const headers: Record<string, string> = {};
  request.headers.forEach((value, name) => {
    headers[name] = value;
  });
  if (!isAllowedRequest(headers, runtime.options.allowedHosts)) {
    return json(
      {
        error: 'Forbidden: the profiler only answers local requests. See the allowedHosts option.',
      },
      403,
    );
  }

  const token = runtime.options.accessToken;
  if (token !== undefined) {
    const denied = checkAccess(request, url, token, basePath);
    if (denied !== undefined) return denied;
  }

  const context: HandlerContext = {
    storage: runtime.storage,
    basePath,
    subPath: url.pathname.slice(basePath.length) || '/',
    ide: runtime.options.ide,
    ...(runtime.mcpActions === undefined ? {} : { mcpActions: runtime.mcpActions }),
  };
  try {
    for (const handler of handlers) {
      const response = await handler(request, context);
      if (response !== undefined) return response;
    }
  } catch (error) {
    runtime.reportError(error);
    return json({ error: 'The profiler failed to answer; see the application output.' }, 500);
  }
  return json({ error: 'Not found' }, 404);
}

const COOKIE = 'apiprofiler_access';

/**
 * With an access token, every route of the profiler requires it: `Authorization: Bearer`
 * (agents, scripts), or a cookie that `?access_token=` sets once (browsers). Returns the
 * answer that refuses or sets the cookie, or nothing when the request may go on.
 */
function checkAccess(
  request: Request,
  url: URL,
  token: string,
  basePath: string,
): Response | undefined {
  const given = url.searchParams.get('access_token');
  if (given !== null) {
    if (!sameSecret(given, token)) return json({ error: 'Unauthorized: wrong access token.' }, 401);
    url.searchParams.delete('access_token');
    const secure = url.protocol === 'https:' ? '; Secure' : '';
    return new Response(null, {
      status: 303,
      headers: {
        location: `${url.pathname}${url.search}`,
        'set-cookie': `${COOKIE}=${encodeURIComponent(token)}; Path=${basePath}; HttpOnly; SameSite=Strict${secure}`,
        'cache-control': 'no-store',
      },
    });
  }
  const bearer = /^Bearer\s+(.+)$/i.exec(request.headers.get('authorization') ?? '')?.[1];
  const cookie = cookieValue(request.headers.get('cookie'), COOKIE);
  if (
    (bearer !== undefined && sameSecret(bearer, token)) ||
    (cookie !== undefined && sameSecret(cookie, token))
  )
    return undefined;
  return json(
    {
      error:
        'Unauthorized: this profiler requires its access token (Authorization: Bearer, or ?access_token= once in a browser).',
    },
    401,
  );
}

function sameSecret(given: string, expected: string): boolean {
  const a = createHash('sha256').update(given).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

function cookieValue(header: string | null, name: string): string | undefined {
  for (const part of (header ?? '').split(';')) {
    const [key, ...value] = part.trim().split('=');
    if (key === name) {
      try {
        return decodeURIComponent(value.join('='));
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

/** Serves a `node:http` request to the profiler's path; returns false for any other path. */
export async function handleNodeRequest(
  runtime: Runtime,
  request: IncomingMessage,
  response: ServerResponse,
): Promise<boolean> {
  const path = pathOf(request.url);
  const basePath = runtime.options.path;
  if (path !== basePath && !path.startsWith(`${basePath}/`)) return false;
  const answer = await handleProfilerRequest(runtime, toFetchRequest(request));
  if (answer === undefined) return false;
  await writeFetchResponse(answer, response);
  return true;
}

/** A `Request` for an `IncomingMessage`, its body streamed. */
export function toFetchRequest(request: IncomingMessage): Request {
  const host = request.headers.host ?? '127.0.0.1';
  const url = new URL(request.url ?? '/', `http://${host}`);
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    if (value === undefined) continue;
    for (const item of Array.isArray(value) ? value : [value]) headers.append(name, item);
  }
  const method = request.method ?? 'GET';
  if (method === 'GET' || method === 'HEAD') return new Request(url, { method, headers });

  // A body parser that ran first (Nest's, or `express.json()` placed before the adapter) has
  // read the stream: rebuild the body from what it parsed.
  const parsed = (request as { body?: unknown }).body;
  if (
    request.readableEnded ||
    (parsed !== undefined && request.readableLength === 0 && request.complete)
  ) {
    headers.delete('content-length');
    const body =
      parsed === undefined
        ? null
        : typeof parsed === 'string' || parsed instanceof Uint8Array
          ? parsed
          : JSON.stringify(parsed);
    return new Request(url, { method, headers, body });
  }
  return new Request(url, {
    method,
    headers,
    body: Readable.toWeb(request) as ReadableStream,
    duplex: 'half',
  } as RequestInit);
}

/** Writes a `Response` to a `ServerResponse`, streaming its body (server-sent events too). */
export async function writeFetchResponse(
  answer: Response,
  response: ServerResponse,
): Promise<void> {
  response.statusCode = answer.status;
  const cookies = answer.headers.getSetCookie();
  answer.headers.forEach((value, name) => {
    if (name !== 'set-cookie') response.setHeader(name, value);
  });
  if (cookies.length > 0) response.setHeader('set-cookie', cookies);
  if (answer.body === null) {
    response.end();
    return;
  }
  response.flushHeaders();
  const body = Readable.fromWeb(answer.body as NodeReadableStream);
  await new Promise<void>((resolve, reject) => {
    body.on('error', reject);
    response.on('close', resolve);
    body.pipe(response);
  });
}

/**
 * Starts the local server of the generic mode, bound to 127.0.0.1, unless an adapter serves the
 * profiler in the application. When the port is taken, another process of the project is
 * assumed to serve the same profile folder.
 */
export function ensureLocalServer(runtime: Runtime): void {
  if (runtime.mounted || runtime.localServer !== undefined || localServers.has(runtime)) return;
  const server: Server = createServer((request, response) => {
    handleNodeRequest(runtime, request, response)
      .then((handled) => {
        if (handled) return;
        response.statusCode = 302;
        response.setHeader('location', runtime.options.path);
        response.end();
      })
      .catch((error: unknown) => {
        runtime.reportError(error);
        if (!response.headersSent) response.statusCode = 500;
        response.end();
      });
  });
  localServers.set(runtime, server);
  server.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code === 'EADDRINUSE') {
      runtime.log(
        `port ${runtime.options.port} is taken: the profiler UI of another process may be there. Set APIPROFILER_PORT to change it.`,
      );
    } else {
      runtime.reportError(error);
    }
  });
  server.listen(runtime.options.port, '127.0.0.1', () => {
    const { port } = server.address() as AddressInfo;
    runtime.localServer = { port };
    runtime.log(`profiler UI on http://127.0.0.1:${port}${runtime.options.path}`);
  });
  server.unref();
}

/** Stops the local server of a runtime, if it started one. */
export function stopLocalServer(runtime: Runtime): Promise<void> {
  const server = localServers.get(runtime);
  localServers.delete(runtime);
  if (server === undefined) return Promise.resolve();
  return new Promise((resolve) => {
    server.closeAllConnections();
    server.close(() => resolve());
  });
}

const localServers = new WeakMap<Runtime, Server>();

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}
