import type { IncomingMessage } from 'node:http';
import type {
  ProfileStorage,
  RedactOptions,
  Retention,
  StorageKind,
  Thresholds,
} from '@apiprofiler/core';
import { DEFAULT_ALLOWED_HOSTS } from '@apiprofiler/core';
import type { Collector, CollectorDefinition } from './collector.ts';

/** The panels that can be turned off; the request and the timeline cannot. */
export type CollectorName =
  | 'exception'
  | 'logs'
  | 'db'
  | 'httpClient'
  | 'dump'
  | 'config'
  | 'migrations'
  | 'routing'
  | 'security'
  | 'cache'
  | 'messages'
  | 'realtime'
  | 'mails'
  | 'notifier'
  | 'validation'
  | 'views'
  | 'translation'
  | 'workflow'
  | 'graphql'
  | 'llm'
  | 'events';

/** A request the profiler leaves alone: a path prefix, a pattern of the path, or a function. */
export type IgnoreRule = string | RegExp | ((request: IncomingMessage) => boolean);

export interface ProfilerOptions {
  /** Defaults to on unless `NODE_ENV` is `production`; see `resolveEnabled`. */
  readonly enabled?: boolean;
  /** Path of the UI and the MCP server. */
  readonly path?: string;
  /** A storage, or the folder and retention of the file storage. */
  readonly storage?:
    | ProfileStorage
    | {
        readonly directory?: string;
        readonly retention?: Partial<Retention>;
        /** `files` (two a profile, the default) or `sqlite` (one database); APIPROFILER_STORAGE. */
        readonly kind?: StorageKind;
      };
  /** Requests that are not profiled, added to the defaults (static files, health probes). */
  readonly ignore?: readonly IgnoreRule[];
  readonly capture?: {
    /** Capture request and response bodies. */
    readonly bodies?: boolean;
    /** Bytes kept of each body. */
    readonly maxBodyBytes?: number;
  };
  readonly redact?: RedactOptions;
  readonly thresholds?: Partial<Thresholds>;
  /** Host names accepted by the UI and the MCP server, added to the local ones. */
  readonly allowedHosts?: readonly string[];
  /** Port of the local server when no adapter mounts the UI. `0` picks a free one. */
  readonly port?: number;
  /** Editor scheme of the links to source files. */
  readonly ide?: string;
  /** Inject the toolbar in the HTML pages the application renders (with an adapter). */
  readonly toolbar?: boolean;
  /**
   * A `Server-Timing` header on each profiled response: the time spent in the database, outgoing
   * calls, the cache and language models, which the browser's network panel shows. On by default.
   */
  readonly serverTiming?: boolean;
  /** The user a request was made as; `request.user` by default (Passport and most others). */
  readonly getUser?: (request: IncomingMessage) => unknown;
  /** Name of the service, shown in profiles. Defaults to the `name` of the project's `package.json`. */
  readonly service?: string;
  /**
   * Token the UI and the MCP server require, as `Authorization: Bearer <token>` or in a cookie
   * set by `?access_token=<token>`. Defaults to APIPROFILER_TOKEN; required in production.
   */
  readonly accessToken?: string;
  /**
   * Panels to turn off, as in `{ graphql: false, cache: false }`: nothing is collected for them,
   * and the preload does not instrument their libraries. All are on by default. A collector of the
   * application's own is added under its name: `{ flags: defineCollector({ … }) }`.
   */
  readonly collectors?: Partial<Readonly<Record<CollectorName, boolean>>> & {
    readonly [name: string]: boolean | Collector | undefined;
  };
  readonly mcp?: {
    /**
     * Offer the MCP action tools, off by default: replay_request sends a recorded request again,
     * explain_query asks the database for a query's plan. APIPROFILER_MCP_ACTIONS=1 turns them on.
     */
    readonly actions?: boolean;
  };
}

export interface ResolvedOptions {
  readonly enabled: boolean;
  readonly path: string;
  readonly storage: ProfilerOptions['storage'];
  readonly ignore: readonly IgnoreRule[];
  readonly captureBodies: boolean;
  readonly maxBodyBytes: number;
  readonly redact: RedactOptions;
  readonly thresholds: Partial<Thresholds>;
  readonly allowedHosts: readonly string[];
  readonly port: number;
  readonly ide: string;
  readonly toolbar: boolean;
  readonly serverTiming: boolean;
  readonly getUser: (request: IncomingMessage) => unknown;
  readonly service: string | undefined;
  readonly accessToken: string | undefined;
  readonly mcpActions: boolean;
  /** The panels turned off. */
  readonly disabledCollectors: readonly CollectorName[];
  /** The collectors of the application's own, by name. */
  readonly customCollectors: ReadonlyMap<string, CollectorDefinition>;
}

export const DEFAULT_PATH = '/_profiler';
export const DEFAULT_PORT = 7357;

const STATIC_FILE =
  /\.(?:js|mjs|cjs|map|css|png|jpe?g|gif|svg|ico|webp|avif|bmp|woff2?|ttf|otf|eot|mp4|webm|mp3|wav|wasm)$/i;
const HEALTH_PROBE = /^\/(?:health|healthz|livez|readyz|ready|live|ping|status)\/?$/i;

/** Rules applied before the user's: the profiler's own path, static files, health probes. */
export function defaultIgnoreRules(path: string): IgnoreRule[] {
  return [
    (request) => {
      const pathname = pathOf(request.url);
      return pathname === path || pathname.startsWith(`${path}/`);
    },
    (request) => STATIC_FILE.test(pathOf(request.url)),
    (request) => HEALTH_PROBE.test(pathOf(request.url)),
    (request) =>
      request.method === 'OPTIONS' &&
      request.headers['access-control-request-method'] !== undefined,
  ];
}

export function isIgnored(request: IncomingMessage, rules: readonly IgnoreRule[]): boolean {
  const pathname = pathOf(request.url);
  return rules.some((rule) => {
    if (typeof rule === 'string') return pathname.startsWith(rule);
    if (rule instanceof RegExp) return rule.test(pathname);
    return rule(request);
  });
}

/**
 * Whether the profiler runs: never in production unless `APIPROFILER_ENABLED=1` and an access
 * token (`APIPROFILER_TOKEN`) are both set; otherwise on, unless `enabled: false` or
 * `APIPROFILER_ENABLED=0`.
 */
export function resolveEnabled(
  option: boolean | undefined,
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  const flag = env['APIPROFILER_ENABLED'];
  if (env['NODE_ENV'] === 'production') {
    if (flag !== '1' && option !== true) return false;
    if ((env['APIPROFILER_TOKEN'] ?? '') === '') {
      throw new Error(
        'apiprofiler: enabling the profiler in production requires an access token in APIPROFILER_TOKEN.',
      );
    }
    return true;
  }
  if (flag === '0' || flag === 'false') return false;
  return option ?? true;
}

export function resolveOptions(
  options: ProfilerOptions = {},
  env: Readonly<Record<string, string | undefined>> = process.env,
): ResolvedOptions {
  const path = normalizePath(options.path ?? DEFAULT_PATH);
  const port = options.port ?? Number(env['APIPROFILER_PORT'] ?? DEFAULT_PORT);
  return {
    enabled: resolveEnabled(options.enabled, env),
    path,
    storage: options.storage,
    ignore: [...defaultIgnoreRules(path), ...(options.ignore ?? [])],
    captureBodies: options.capture?.bodies ?? true,
    maxBodyBytes: options.capture?.maxBodyBytes ?? 64 * 1024,
    redact: options.redact ?? {},
    thresholds: options.thresholds ?? {},
    allowedHosts: [...DEFAULT_ALLOWED_HOSTS, ...(options.allowedHosts ?? [])],
    port: Number.isInteger(port) && port >= 0 && port < 65536 ? port : DEFAULT_PORT,
    ide: options.ide ?? 'vscode',
    toolbar: options.toolbar ?? true,
    serverTiming: options.serverTiming ?? true,
    getUser: options.getUser ?? ((request) => (request as { user?: unknown }).user),
    service: options.service,
    accessToken: options.accessToken ?? (env['APIPROFILER_TOKEN'] || undefined),
    disabledCollectors: Object.entries(options.collectors ?? {})
      .filter(([, on]) => on === false)
      .map(([name]) => name as CollectorName),
    customCollectors: new Map(
      Object.entries(options.collectors ?? {}).flatMap(([name, value]) =>
        typeof value === 'object' && value !== null ? [[name, value.definition] as const] : [],
      ),
    ),
    mcpActions:
      env['APIPROFILER_MCP_ACTIONS'] === undefined || env['APIPROFILER_MCP_ACTIONS'] === ''
        ? (options.mcp?.actions ?? false)
        : env['APIPROFILER_MCP_ACTIONS'] === '1',
  };
}

function normalizePath(path: string): string {
  const withSlash = path.startsWith('/') ? path : `/${path}`;
  return withSlash.length > 1 && withSlash.endsWith('/') ? withSlash.slice(0, -1) : withSlash;
}

/** The path of a request URL, without its query string. */
export function pathOf(url: string | undefined): string {
  if (url === undefined) return '/';
  const end = url.search(/[?#]/);
  return end === -1 ? url : url.slice(0, end);
}
