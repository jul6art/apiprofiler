import type { Server } from 'node:http';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolveOptions } from './options.ts';
import { Runtime } from './runtime.ts';
import { handleNodeRequest } from './server.ts';

export interface ServeOptions {
  /** The folder of the profiles; `.apiprofiler/` of the project by default. */
  readonly directory?: string;
  /** The port; the profiler's own (7357) by default, another one when it is taken. */
  readonly port?: number;
}

export interface ServedProfiles {
  /** The profiler's page: `http://127.0.0.1:<port>/_profiler`. */
  readonly url: string;
  close(): Promise<void>;
}

/**
 * Serves the profiles of a folder, the UI and the MCP server over HTTP, on 127.0.0.1, without
 * profiling anything: `apiprofiler open`, for profiles whose application is stopped or serves no
 * UI. Nothing runs that would act on an application: no replay, no EXPLAIN.
 */
export async function serveProfiles(options: ServeOptions = {}): Promise<ServedProfiles> {
  const resolved = resolveOptions({
    enabled: true,
    mcp: { actions: false },
    ...(options.directory === undefined ? {} : { storage: { directory: options.directory } }),
  });
  // A runtime that watches nothing: it answers the profiler's routes from the folder.
  const runtime = new Runtime(resolved);
  runtime.mounted = true;
  const server = createServer((request, response) => {
    handleNodeRequest(runtime, request, response)
      .then((handled) => {
        if (handled) return;
        response.statusCode = 302;
        response.setHeader('location', resolved.path);
        response.end();
      })
      .catch(() => {
        if (!response.headersSent) response.statusCode = 500;
        response.end();
      });
  });
  const port = await listen(server, options.port ?? resolved.port, options.port === undefined);
  return {
    url: `http://127.0.0.1:${port}${resolved.path}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/** Listens on a port, or on any free one when it is taken and another will do. */
function listen(server: Server, port: number, anyOther: boolean): Promise<number> {
  return new Promise((resolve, reject) => {
    const onError = (error: NodeJS.ErrnoException): void => {
      if (error.code === 'EADDRINUSE' && anyOther && port !== 0) {
        server.listen(0, '127.0.0.1');
        return;
      }
      reject(error);
    };
    server.on('error', onError);
    server.on('listening', () => {
      server.off('error', onError);
      resolve((server.address() as AddressInfo).port);
    });
    server.listen(port, '127.0.0.1');
  });
}
