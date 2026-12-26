import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { TLSSocket } from 'node:tls';
import type { ActiveProfile, BodyInput } from '@apiprofiler/core';
import { isTextContentType } from '@apiprofiler/core';
import { CPU_HEADER, CpuSampler } from './cpu.ts';
import { isIgnored, pathOf } from './options.ts';
import { clientOf } from './redirects.ts';
import type { Runtime } from './runtime.ts';
import { ensureLocalServer } from './server.ts';

const PROFILE = Symbol.for('apiprofiler.profile');
const TOKEN_HEADERS = ['X-Debug-Token', 'X-Debug-Token-Link'];

interface RequestStart {
  readonly request: IncomingMessage;
  readonly response: ServerResponse;
}

type Tagged = { [PROFILE]?: ActiveProfile };

/** The profile of a request of this process, if it is profiled. */
export function profileOfRequest(request: object): ActiveProfile | undefined {
  return (request as Tagged)[PROFILE];
}

/**
 * Opens a profile for every incoming request of a `node:http` server, whatever the framework.
 * The request start channel fires before the `request` event, while the response is still
 * writable: the token headers go on it there.
 */
export function watchHttpServer(runtime: Runtime): () => void {
  const onStart = (message: unknown): void => {
    const { request, response } = message as RequestStart;
    try {
      if (isIgnored(request, runtime.options.ignore)) return;
      openRequestProfile(runtime, request, response);
    } catch (error) {
      runtime.reportError(error);
    }
  };
  subscribe('http.server.request.start', onStart);
  return () => unsubscribe('http.server.request.start', onStart);
}

/**
 * Opens the profile of a request that did not come through a `node:http` server, such as one sent
 * with Fastify's `inject()` in a test: the adapter calls it, and it does nothing to a request that
 * has its profile already.
 */
export function ensureRequestProfile(
  runtime: Runtime,
  request: IncomingMessage,
  response: ServerResponse,
): void {
  if (profileOfRequest(request) !== undefined) return;
  try {
    if (isIgnored(request, runtime.options.ignore)) return;
    openRequestProfile(runtime, request, response);
  } catch (error) {
    runtime.reportError(error);
  }
}

function openRequestProfile(
  runtime: Runtime,
  request: IncomingMessage,
  response: ServerResponse,
): void {
  const recorder = runtime.recorder;
  if (!runtime.mounted) ensureLocalServer(runtime);
  const profile = recorder.open({ type: 'request' });
  profile.framework = runtime.framework;
  const started = performance.now();
  (request as Tagged)[PROFILE] = profile;
  (response as Tagged)[PROFILE] = profile;
  runtime.context.enterWith(profile);

  const secure = (request.socket as TLSSocket).encrypted === true;
  const port = request.socket.localPort;
  const link = runtime.profileLink(profile.token, request.headers.host, secure);
  response.setHeader('X-Debug-Token', profile.token);
  response.setHeader('X-Debug-Token-Link', link);
  keepTokenHeaders(response, profile.token, link);
  exposeTokenHeaders(response);
  if (runtime.options.serverTiming) addServerTiming(response, profile);

  profile.setRequest({
    method: request.method ?? 'GET',
    url: request.url ?? '/',
    headers: request.headers,
    httpVersion: request.httpVersion,
    ...(request.socket.remoteAddress === undefined ? {} : { ip: request.socket.remoteAddress }),
    ...(port === undefined || port === 0 ? {} : { port }),
  });
  runtime.cpu.requestStarted(profile, CpuSampler.asked(request.headers[CPU_HEADER]));
  const client = clientOf(request);
  const redirectedFrom = runtime.redirects.take(client, request.url ?? '/');
  if (redirectedFrom !== undefined) profile.redirectedFrom = redirectedFrom;

  if (runtime.mounted && runtime.options.toolbar)
    injectToolbar(response, runtime.options.path, profile.token);
  const captureBodies = runtime.options.captureBodies;
  const maxBytes = runtime.options.maxBodyBytes;
  const requestBody = tapRequestBody(request, captureBodies, maxBytes);
  const responseBody = tapResponseBody(response, captureBodies, maxBytes);

  let ended = false;
  const finish = (aborted: boolean): void => {
    if (ended) return;
    ended = true;
    runtime.cpu.requestEnded(profile);
    profile.stopTiming();
    try {
      profile.routes = runtime.routes?.();
      try {
        profile.setUser(runtime.options.getUser(request));
        // express-session's, on the request itself (Express, NestJS on Express).
        const session = (request as { session?: unknown }).session;
        if (session !== undefined) profile.setSession(session);
      } catch (error) {
        runtime.reportError(error);
      }
      const endTime = recorder.now();
      profile.setRequestBody(requestBody.result(request.headers['content-type']), captureBodies);
      const contentType = response.getHeader('content-type');
      profile.setResponse(
        {
          status: response.statusCode,
          ...(response.statusMessage === undefined
            ? {}
            : { statusMessage: response.statusMessage }),
          headers: response.getHeaders(),
          aborted,
        },
        responseBody.result(typeof contentType === 'string' ? contentType : undefined),
        captureBodies,
      );
      const location = response.getHeader('location');
      if (response.statusCode >= 300 && response.statusCode < 400 && typeof location === 'string')
        runtime.redirects.note(
          client,
          profile.token,
          request.url ?? '/',
          request.headers.host,
          location,
        );
      if (!runtime.modes.has('opentelemetry')) {
        // Without the preload there is no server span: the request itself is the timeline.
        profile.addSpan({
          id: `${profile.token}-request`,
          parentId: null,
          name: `${request.method ?? 'GET'} ${profile.route ?? pathOf(request.url)}`,
          kind: 'server',
          category: 'request',
          startTime: profile.startTime,
          durationMs: endTime - profile.startTime,
          status: response.statusCode >= 500 ? 'error' : 'unset',
        });
      }
      // Runs once the response is sent: not counted as overhead of the request. Ending in a
      // timer lets the adapters' own `finish` listeners add the route first, and lets the
      // event loop monitor, whose timer is overdue after a block, report it to this profile.
      setTimeout(() => profile.end(endTime), 0);
    } catch (error) {
      runtime.reportError(error);
    }
  };
  response.once('finish', () => finish(false));
  response.once('close', () => finish(!response.writableFinished));
  profile.addProfilerTime(performance.now() - started);
}

/**
 * Adds the toolbar's script before `</body>` of an HTML page sent in one piece. Streamed,
 * compressed or partial responses are left as they are. The script is a file served under the
 * profiler's path, so a `script-src 'self'` policy lets it through.
 */
function injectToolbar(response: ServerResponse, path: string, token: string): void {
  const write = response.write;
  const end = response.end;
  let streamed = false;
  response.write = function (this: ServerResponse, ...args: unknown[]) {
    streamed = true;
    return (write as (...rest: unknown[]) => boolean).apply(this, args);
  } as ServerResponse['write'];
  response.end = function (this: ServerResponse, chunk?: unknown, ...rest: unknown[]) {
    try {
      const page = streamed || this.headersSent ? undefined : htmlOf(this, chunk, rest[0]);
      if (page !== undefined) {
        const at = page.toLowerCase().lastIndexOf('</body>');
        if (at !== -1) {
          const tag = `<script type="module" src="${path}/assets/client/toolbar.js" data-apiprofiler-token="${token}" data-apiprofiler-base="${path}"></script>`;
          const injected = withCallsScript(
            `${page.slice(0, at)}${tag}${page.slice(at)}`,
            `<script src="${path}/assets/client/calls.js"></script>`,
          );
          if (this.getHeader('content-length') !== undefined)
            this.setHeader('content-length', Buffer.byteLength(injected));
          const encodingFirst = typeof rest[0] === 'string';
          return (end as (...args: unknown[]) => ServerResponse).call(
            this,
            injected,
            ...(encodingFirst ? ['utf8', ...rest.slice(1)] : rest),
          );
        }
      }
    } catch {
      // The page goes out as it was.
    }
    return (end as (...args: unknown[]) => ServerResponse).call(this, chunk, ...rest);
  } as ServerResponse['end'];
}

/**
 * The page with the script that watches its fetch and XHR calls first in its <head>, before the
 * page's own scripts, which may call the API as they start; the toolbar, a module, runs after
 * them. Without a <head>, before the page's first script.
 */
function withCallsScript(page: string, tag: string): string {
  const head = /<head(?:\s[^>]*)?>/i.exec(page);
  const at = head === null ? page.search(/<script\b/i) : head.index + head[0].length;
  return at === -1 ? page : `${page.slice(0, at)}${tag}${page.slice(at)}`;
}

function htmlOf(response: ServerResponse, chunk: unknown, encoding: unknown): string | undefined {
  const type = response.getHeader('content-type');
  if (typeof type !== 'string' || !/^text\/html\b/i.test(type)) return undefined;
  if (response.getHeader('content-encoding') !== undefined) return undefined;
  if (response.statusCode === 204 || response.statusCode === 304 || response.statusCode < 200)
    return undefined;
  if (typeof chunk === 'string')
    return typeof encoding === 'string' && encoding !== 'utf8' && encoding !== 'utf-8'
      ? undefined
      : chunk;
  if (chunk instanceof Uint8Array)
    return Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength).toString('utf8');
  return undefined;
}

/** The `Server-Timing` header of a profile, at the time the response's headers go. */
export function serverTimingOf(profile: ActiveProfile): string {
  const { totalMs, parts } = profile.timings();
  const entry = (name: string, durationMs: number, description?: string): string =>
    `${name};dur=${durationMs.toFixed(2)}${description === undefined ? '' : `;desc="${description}"`}`;
  return [
    ...parts.map((part) => entry(part.name, part.durationMs, part.description)),
    entry('total', totalMs, 'until the headers'),
  ].join(', ');
}

/** Adds the profile's `Server-Timing` to the response's, which the application may have set. */
function addServerTiming(response: ServerResponse, profile: ActiveProfile): void {
  const writeHead = response.writeHead;
  response.writeHead = function (this: ServerResponse, ...args: unknown[]) {
    try {
      if (!this.headersSent) {
        const headers = args.find(
          (arg) => typeof arg === 'object' && arg !== null && !Array.isArray(arg),
        ) as Record<string, unknown> | undefined;
        const key =
          headers === undefined
            ? undefined
            : Object.keys(headers).find((name) => name.toLowerCase() === 'server-timing');
        const current = key === undefined ? this.getHeader('server-timing') : headers?.[key];
        const ours = serverTimingOf(profile);
        const value =
          current === undefined || current === '' ? ours : `${String(current)}, ${ours}`;
        if (key !== undefined && headers !== undefined) headers[key] = value;
        else this.setHeader('Server-Timing', value);
      }
    } catch {
      // Never stand between the application and its response.
    }
    return (writeHead as (...rest: unknown[]) => ServerResponse).apply(this, args);
  } as ServerResponse['writeHead'];
}

/**
 * Puts the token headers back when the application removed them before answering: Koa's error
 * handler removes every header before it writes its 500.
 */
function keepTokenHeaders(response: ServerResponse, token: string, link: string): void {
  const writeHead = response.writeHead;
  response.writeHead = function (this: ServerResponse, ...args: unknown[]) {
    try {
      if (!this.headersSent && this.getHeader('x-debug-token') === undefined) {
        this.setHeader('X-Debug-Token', token);
        this.setHeader('X-Debug-Token-Link', link);
      }
    } catch {
      // Headers given to writeHead as an array: left as they are.
    }
    return (writeHead as (...rest: unknown[]) => ServerResponse).apply(this, args);
  } as ServerResponse['writeHead'];
}

/** Lets a page of another origin read the token headers of a CORS response. */
function exposeTokenHeaders(response: ServerResponse): void {
  const writeHead = response.writeHead;
  response.writeHead = function (this: ServerResponse, ...args: unknown[]) {
    try {
      const headers = args.find(
        (arg) => typeof arg === 'object' && arg !== null && !Array.isArray(arg),
      ) as Record<string, unknown> | undefined;
      const allowOrigin =
        this.getHeader('access-control-allow-origin') ??
        (headers === undefined ? undefined : findHeader(headers, 'access-control-allow-origin'));
      if (allowOrigin !== undefined && !this.headersSent) {
        const current =
          this.getHeader('access-control-expose-headers') ??
          (headers === undefined
            ? undefined
            : findHeader(headers, 'access-control-expose-headers'));
        const listed = String(current ?? '')
          .split(',')
          .map((name) => name.trim())
          .filter((name) => name !== '');
        if (!listed.includes('*')) {
          const missing = TOKEN_HEADERS.filter(
            (name) => !listed.some((item) => item.toLowerCase() === name.toLowerCase()),
          );
          if (missing.length > 0) {
            const value = [...listed, ...missing].join(', ');
            this.setHeader('Access-Control-Expose-Headers', value);
            if (headers !== undefined) {
              for (const key of Object.keys(headers)) {
                if (key.toLowerCase() === 'access-control-expose-headers') headers[key] = value;
              }
            }
          }
        }
      }
    } catch {
      // Never stand between the application and its response.
    }
    return (writeHead as (...rest: unknown[]) => ServerResponse).apply(this, args);
  } as ServerResponse['writeHead'];
}

function findHeader(headers: Record<string, unknown>, name: string): unknown {
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === name) return value;
  }
  return undefined;
}

interface BodyTap {
  result(contentType: string | undefined): BodyInput | undefined;
}

/**
 * Copies the chunks the parser pushes into the request stream. Reading the stream would change
 * its mode; replacing `push` on this one instance does not.
 */
function tapRequestBody(request: IncomingMessage, enabled: boolean, maxBytes: number): BodyTap {
  const keep = enabled && isTextContentType(request.headers['content-type']);
  const chunks: Uint8Array[] = [];
  let size = 0;
  let kept = 0;
  const push = request.push;
  request.push = function (this: IncomingMessage, chunk: unknown, encoding?: BufferEncoding) {
    try {
      if (chunk !== null && chunk !== undefined) {
        const bytes = toBytes(chunk, encoding);
        size += bytes.byteLength;
        if (keep && kept < maxBytes) {
          const part = bytes.subarray(0, maxBytes - kept);
          chunks.push(Uint8Array.from(part));
          kept += part.byteLength;
        }
      }
    } catch {
      // The body is only a copy: losing it must not lose the request.
    }
    return push.call(this, chunk, encoding);
  } as IncomingMessage['push'];
  return {
    result: (contentType) =>
      size === 0 && contentType === undefined ? undefined : { contentType, size, chunks },
  };
}

/** Copies what the application writes to the response. */
function tapResponseBody(response: ServerResponse, enabled: boolean, maxBytes: number): BodyTap {
  const chunks: Uint8Array[] = [];
  let size = 0;
  let kept = 0;
  let keep: boolean | undefined;
  const record = (chunk: unknown, encoding: unknown): void => {
    try {
      if (chunk === null || chunk === undefined || typeof chunk === 'function') return;
      const bytes = toBytes(
        chunk,
        typeof encoding === 'string' ? (encoding as BufferEncoding) : undefined,
      );
      size += bytes.byteLength;
      if (keep === undefined) {
        const type = response.getHeader('content-type');
        keep = enabled && isTextContentType(typeof type === 'string' ? type : undefined);
      }
      if (keep && kept < maxBytes) {
        const part = bytes.subarray(0, maxBytes - kept);
        chunks.push(Uint8Array.from(part));
        kept += part.byteLength;
      }
    } catch {
      // Same as the request: a copy, never in the way.
    }
  };
  const write = response.write;
  const end = response.end;
  response.write = function (this: ServerResponse, chunk: unknown, ...rest: unknown[]) {
    record(chunk, rest[0]);
    return (write as (...args: unknown[]) => boolean).call(this, chunk, ...rest);
  } as ServerResponse['write'];
  response.end = function (this: ServerResponse, chunk?: unknown, ...rest: unknown[]) {
    record(chunk, rest[0]);
    return (end as (...args: unknown[]) => ServerResponse).call(this, chunk, ...rest);
  } as ServerResponse['end'];
  return {
    result: (contentType) =>
      size === 0 && contentType === undefined ? undefined : { contentType, size, chunks },
  };
}

function toBytes(chunk: unknown, encoding: BufferEncoding | undefined): Uint8Array {
  if (typeof chunk === 'string') return Buffer.from(chunk, encoding ?? 'utf8');
  if (chunk instanceof Uint8Array) return chunk;
  if (ArrayBuffer.isView(chunk))
    return new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  return new Uint8Array(0);
}
