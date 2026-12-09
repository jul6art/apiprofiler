import { readFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, join, normalize, sep } from 'node:path';
import { UI_FILES } from '@apiprofiler/ui';
import type { Plugin } from 'vite';

/** Where the plugin serves the toolbar's files in the Vite dev server. */
export const BASE = '/@apiprofiler';

const TYPES: Readonly<Record<string, string>> = {
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
};

export interface ApiprofilerPluginOptions {
  /** Turn the toolbar off without removing the plugin. */
  readonly enabled?: boolean;
}

/**
 * The Vite plugin: in the dev server, the page gets the apiprofiler toolbar, which lists the
 * fetch and XHR calls the page makes to a profiled API, each linked to its profile through the
 * X-Debug-Token-Link header of its response.
 */
export function apiprofiler(options: ApiprofilerPluginOptions = {}): Plugin {
  return {
    name: 'apiprofiler',
    apply: 'serve',
    configureServer(server) {
      if (options.enabled === false) return;
      server.middlewares.use((request, response, next) => {
        serveToolbarFile(request, response).then(
          (served) => {
            if (!served) next();
          },
          () => next(),
        );
      });
    },
    transformIndexHtml() {
      if (options.enabled === false) return [];
      return [
        // First in <head>, a classic script: it sees the calls the page's scripts make as they
        // start, before the toolbar, a module, runs.
        {
          tag: 'script',
          attrs: { src: `${BASE}/assets/client/calls.js` },
          injectTo: 'head-prepend',
        },
        {
          tag: 'script',
          attrs: {
            type: 'module',
            src: `${BASE}/assets/client/toolbar.js`,
            'data-apiprofiler-base': BASE,
          },
          injectTo: 'body',
        },
      ];
    },
  };
}

/** Serves the toolbar's script and stylesheet; returns false for any other path. */
export async function serveToolbarFile(
  request: IncomingMessage,
  response: ServerResponse,
): Promise<boolean> {
  const path = (request.url ?? '').split('?')[0] ?? '';
  if (!path.startsWith(`${BASE}/assets/`)) return false;
  const relative = path.slice(`${BASE}/assets/`.length);
  const [root, file] = relative.startsWith('client/')
    ? [UI_FILES.client, relative.slice('client/'.length)]
    : [UI_FILES.assets, relative];
  const full = normalize(join(root, file));
  const type = TYPES[extname(full)];
  if (type === undefined || !full.startsWith(root + sep)) return false;
  try {
    const content = await readFile(full);
    response.setHeader('content-type', type);
    response.setHeader('cache-control', 'no-store');
    response.end(content);
    return true;
  } catch {
    return false;
  }
}

export default apiprofiler;
