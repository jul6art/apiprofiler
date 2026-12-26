import type { IncomingMessage } from 'node:http';
import type { ActiveProfile } from '@apiprofiler/core';
import { CPU_HEADER, CpuSampler } from './cpu.ts';
import { serverTimingOf } from './http-server.ts';
import { isIgnored, pathOf } from './options.ts';
import type { Runtime } from './runtime.ts';

/** The profile of a request that exists only as a Fetch `Request`. */
export interface FetchProfile {
  readonly profile: ActiveProfile;
  /** Runs the rest of the request with the profile current: logs and spans join it. */
  run<T>(callback: () => T): T;
  /** Adds the token headers to the response, when they can be set, and closes the profile. */
  finish(response: Response | undefined): void;
}

/**
 * Opens the profile of a request that never goes through a `node:http` server, such as Hono's
 * `app.request()` in a test: there is no request start channel, so the adapter opens it. Returns
 * nothing for an ignored request. The port is the server's, when the runtime tells it: a `Request`
 * only has the one its client wrote.
 */
export function openFetchProfile(
  runtime: Runtime,
  request: Request,
  port?: number,
): FetchProfile | undefined {
  const url = new URL(request.url);
  const target = `${url.pathname}${url.search}`;
  const headers: Record<string, string> = {};
  request.headers.forEach((value, name) => {
    headers[name] = value;
  });
  // The ignore rules read a Node request: the parts they use.
  const shape = { method: request.method, url: target, headers } as unknown as IncomingMessage;
  if (isIgnored(shape, runtime.options.ignore)) return undefined;

  const recorder = runtime.recorder;
  const profile = recorder.open({ type: 'request' });
  profile.framework = runtime.framework;
  profile.setRequest({
    method: request.method,
    url: target,
    headers,
    ...(port === undefined ? {} : { port }),
  });
  runtime.cpu.requestStarted(profile, CpuSampler.asked(headers[CPU_HEADER]));

  let finished = false;
  return {
    profile,
    run: (callback) => runtime.context.run(profile, callback),
    finish(response) {
      if (finished) return;
      finished = true;
      try {
        runtime.cpu.requestEnded(profile);
        profile.stopTiming();
        profile.routes = runtime.routes?.();
        const endTime = recorder.now();
        if (response !== undefined) {
          try {
            response.headers.set('X-Debug-Token', profile.token);
            response.headers.set(
              'X-Debug-Token-Link',
              runtime.profileLink(profile.token, url.host, url.protocol === 'https:'),
            );
            if (runtime.options.serverTiming)
              response.headers.append('Server-Timing', serverTimingOf(profile));
          } catch {
            // A response with immutable headers (one from fetch) goes out without them.
          }
          const sent: Record<string, string> = {};
          response.headers.forEach((value, name) => {
            sent[name] = value;
          });
          profile.setResponse({ status: response.status, headers: sent });
        }
        if (!runtime.modes.has('opentelemetry')) {
          profile.addSpan({
            id: `${profile.token}-request`,
            parentId: null,
            name: `${request.method} ${profile.route ?? pathOf(target)}`,
            kind: 'server',
            category: 'request',
            startTime: profile.startTime,
            durationMs: endTime - profile.startTime,
            status: (response?.status ?? 500) >= 500 ? 'error' : 'unset',
          });
        }
        setTimeout(() => profile.end(endTime), 0);
      } catch (error) {
        runtime.reportError(error);
      }
    },
  };
}
