import type { RouteEntry } from '@apiprofiler/core';

/** The parts of an Express router layer the walk reads, in Express 4 and 5. */
interface Layer {
  readonly route?: {
    readonly path?: unknown;
    readonly methods?: Record<string, boolean>;
    readonly stack?: readonly { readonly handle?: unknown; readonly method?: string }[];
  };
  readonly name?: string;
  readonly handle?: { readonly stack?: readonly Layer[] };
  /** Express 5: the path the layer was mounted on. */
  readonly rawPath?: unknown;
  /** Express 4: the pattern of the mount path. */
  readonly regexp?: RegExp & { fast_slash?: boolean };
  readonly keys?: readonly { readonly name: string | number }[];
}

/**
 * The route table of an Express application (4 or 5, NestJS on Express too), from the stack of
 * its router, mounted routers included. Patterns that are not plain paths are written as they
 * are.
 */
export function expressRoutes(
  stack: readonly unknown[] | undefined,
  prefix = '',
  depth = 0,
): RouteEntry[] {
  const routes: RouteEntry[] = [];
  if (stack === undefined || depth > 8) return routes;
  for (const item of stack as readonly Layer[]) {
    if (item.route !== undefined) {
      const path = joinPath(prefix, pathText(item.route.path));
      const handlers = item.route.stack ?? [];
      const methods = Object.keys(item.route.methods ?? {}).filter(
        (method) => item.route?.methods?.[method] === true,
      );
      // app.all() marks every method: one ALL line says it better.
      const all = methods.includes('_all') || methods.length >= 10;
      for (const method of all || methods.length === 0 ? ['all'] : methods) {
        const own = [...handlers]
          .reverse()
          .find((layer) => all || layer.method === undefined || layer.method === method);
        const handle = own?.handle;
        const handler =
          typeof handle === 'function' && handle.name !== '' ? handle.name : 'anonymous';
        routes.push({ method: method.toUpperCase(), path, handler });
      }
    } else if (item.name === 'router' && item.handle?.stack !== undefined) {
      routes.push(
        ...expressRoutes(item.handle.stack, joinPath(prefix, mountPath(item)), depth + 1),
      );
    }
  }
  return routes;
}

function mountPath(layer: Layer): string {
  if (typeof layer.rawPath === 'string') return layer.rawPath;
  const regexp = layer.regexp;
  if (regexp === undefined || regexp.fast_slash === true) return '';
  // Express 4: ^\/api\/?(?=\/|$) for /api, with (?:\/([^\/]+?)) for each parameter.
  let index = 0;
  return regexp.source
    .replace(/^\^/, '')
    .replace(/\\\/\?\(\?=\\\/\|\$\)$/, '')
    .replace(
      /\(\?:\\\/\(\[\^\\?\/\]\+\?\)\)/g,
      () => `/:${String(layer.keys?.[index++]?.name ?? 'param')}`,
    )
    .replace(/\\\//g, '/');
}

function pathText(path: unknown): string {
  if (typeof path === 'string') return path;
  if (Array.isArray(path)) return path.map(pathText).join(' | ');
  return String(path);
}

function joinPath(prefix: string, path: string): string {
  if (prefix === '' || prefix === '/') return path === '' ? '/' : path;
  if (path === '/' || path === '') return prefix;
  return `${prefix.replace(/\/$/, '')}${path.startsWith('/') ? path : `/${path}`}`;
}
