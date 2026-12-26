import type { DbCollector, ProfileStorage, RequestCollector } from '@apiprofiler/core';
import { DEFAULT_ALLOWED_HOSTS, hostName, isAllowedRequest, REDACTED } from '@apiprofiler/core';
import type { ToolAnswer } from './tools.ts';
import { find, notFound } from './tools.ts';

/** A query to explain, as the profile recorded it. */
export interface ExplainInput {
  readonly system: string;
  readonly statement: string;
  readonly params: readonly unknown[];
  /** The database the query ran on, as the profile names it: a SQLite file, say. */
  readonly database?: string;
}

/** Explains a query without running it; resolves with the plan, as text. */
export type Explainer = (query: ExplainInput) => Promise<string>;

/** The action tools, off unless the application turns them on (`mcp.actions`). */
export interface McpActions {
  /** `replay_request`: sends a recorded request again, to the application that received it. */
  readonly replay?: boolean;
  /** `explain_query`: the plan of a recorded query, from the application's own database pool. */
  readonly explain?: Explainer;
  /** Hosts a request may be replayed to: local ones by default. */
  readonly allowedHosts?: readonly string[];
}

/** Headers a replay leaves out: credentials, and what the connection sets for itself. */
const LEFT_OUT = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'host',
  'content-length',
  'connection',
  'keep-alive',
  'transfer-encoding',
  'upgrade',
  'te',
  'trailer',
  'expect',
]);

const CREDENTIALS = new Set(['authorization', 'proxy-authorization', 'cookie']);

export interface ReplayInput {
  readonly token: string;
  /** Samples the CPU while the application runs the replayed request: its cpu panel. */
  readonly cpu?: boolean;
}

/** The request header that asks the application for the CPU profile of a request. */
const CPU_HEADER = 'x-apiprofiler-cpu';

/**
 * Sends a recorded request again, without its cookies and its authorization, to the application
 * that received it, and answers with the token of the new profile. The port is the one of the
 * application's socket: the `Host` header is the client's word, and could name another service
 * of this machine. A request whose body was not captured in full is not replayed.
 */
export async function replayRequest(
  storage: ProfileStorage,
  actions: McpActions,
  input: ReplayInput,
): Promise<ToolAnswer> {
  const found = await find(storage, input.token);
  if (typeof found === 'string') return notFound(found);
  const request = found.collectors['request'] as RequestCollector | undefined;
  if (found.type !== 'request' || request === undefined)
    return notFound(`Profile ${found.token} is not the profile of an HTTP request.`);

  const host = headerValue(request.headers['host']);
  if (
    host === undefined ||
    !isAllowedRequest({ host }, actions.allowedHosts ?? DEFAULT_ALLOWED_HOSTS)
  )
    return notFound(
      `Profile ${found.token} was sent to a host that is not local: requests are only replayed to the application on this machine.`,
    );

  const target = targetOf(host, request);
  if (target === undefined)
    return notFound(
      `Profile ${found.token} does not say which port the application received it on (an older profile, an imported one, or a request that came through no socket): send the request again, then replay its new profile.`,
    );

  const body = bodyOf(request);
  if (body instanceof Error) return notFound(body.message);

  const headers = new Headers();
  const removed: string[] = [];
  for (const [name, value] of Object.entries(request.headers)) {
    const text = headerValue(value);
    if (text === undefined) continue;
    const lower = name.toLowerCase();
    if (LEFT_OUT.has(lower) || text === REDACTED) {
      // Credentials and redacted values are said; what the connection sets is not.
      if (CREDENTIALS.has(lower) || text === REDACTED) removed.push(name);
      continue;
    }
    // A recorded request that asked for its CPU profile is replayed with it only when asked.
    if (lower === CPU_HEADER) continue;
    headers.set(name, text);
  }
  if (input.cpu === true) headers.set(CPU_HEADER, '1');

  const started = performance.now();
  let response: Response;
  try {
    response = await fetch(target, {
      method: request.method,
      headers,
      redirect: 'manual',
      ...(body.text === undefined ? {} : { body: body.text }),
    });
    await response.arrayBuffer();
  } catch (error) {
    return notFound(
      `The request could not be sent: ${error instanceof Error ? error.message : String(error)}. Is the application running?`,
    );
  }
  const durationMs = Math.round((performance.now() - started) * 10) / 10;
  const token = response.headers.get('x-debug-token') ?? undefined;
  const notes = [
    removed.length === 0 ? '' : `Left out: ${removed.join(', ')}.`,
    body.redacted === 0
      ? ''
      : `${body.redacted} value${body.redacted === 1 ? ' was' : 's were'} redacted in the recorded body and sent as recorded.`,
  ].filter((note) => note !== '');
  return {
    message: [
      `Replayed ${request.method} ${request.path}${input.cpu === true ? ', its CPU sampled' : ''}: ${response.status} in ${durationMs} ms.`,
      token === undefined
        ? 'The response has no profile.'
        : `Its profile is ${token}: get_profile or compare_profiles against ${found.token}${input.cpu === true ? ', get_panel with panel "cpu" for its call tree' : ''}.`,
      ...notes,
    ].join(' '),
    data: {
      replayOf: found.token,
      status: response.status,
      durationMs,
      ...(token === undefined ? {} : { token }),
      leftOut: removed,
    },
  };
}

export interface ExplainQueryInput {
  readonly token: string;
  readonly queryId: number;
}

/** The plan of a recorded query, from the application's database, without running the query. */
export async function explainQuery(
  storage: ProfileStorage,
  explainer: Explainer,
  input: ExplainQueryInput,
): Promise<ToolAnswer> {
  const found = await find(storage, input.token);
  if (typeof found === 'string') return notFound(found);
  const query = (found.collectors['db'] as DbCollector | undefined)?.queries.find(
    (candidate) => candidate.id === input.queryId,
  );
  if (query === undefined)
    return notFound(
      `Profile ${found.token} has no query ${input.queryId}: get_panel with panel "db" lists them with their ids.`,
    );
  try {
    const plan = await explainer({
      system: query.system,
      statement: query.statement,
      params: query.params ?? [],
      ...(query.database === undefined ? {} : { database: query.database }),
    });
    return {
      message: `The plan of query ${query.id} of profile ${found.token} (${query.system}), from EXPLAIN without running it, is in data.plan.`,
      data: { queryId: query.id, statement: query.statement, plan },
    };
  } catch (error) {
    return notFound(
      `The query could not be explained: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/**
 * Where a request is replayed: the name of its host, already checked, and the port of the
 * application. Undefined when the profile has no such port, or a URL that is not a path.
 */
function targetOf(host: string, request: RequestCollector): URL | undefined {
  const { port, url } = request;
  if (port === undefined || !Number.isInteger(port) || port < 1 || port > 65_535) return undefined;
  if (!url.startsWith('/')) return undefined;
  const name = hostName(host);
  try {
    return new URL(`http://${name.includes(':') ? `[${name}]` : name}:${port}${url}`);
  } catch {
    return undefined;
  }
}

function headerValue(value: unknown): string | undefined {
  if (Array.isArray(value)) return value.length === 0 ? undefined : value.map(String).join(', ');
  return typeof value === 'string' ? value : undefined;
}

/** The body to send again, or why there is none; with the count of redacted values in it. */
function bodyOf(request: RequestCollector): { text?: string; redacted: number } | Error {
  const body = request.body;
  if (body === undefined || body.size === 0) return { redacted: 0 };
  if (body.truncated || body.omitted !== undefined)
    return new Error(
      `The body of this request was not captured in full (${body.omitted ?? 'truncated'}): it cannot be replayed.`,
    );
  if (body.value !== undefined) {
    const json = JSON.stringify(body.value);
    const redacted = json.split(JSON.stringify(REDACTED)).length - 1;
    const form = /application\/x-www-form-urlencoded/i.test(body.contentType ?? '');
    const text = form
      ? new URLSearchParams(
          Object.entries(body.value as Record<string, unknown>).map(
            ([key, value]): [string, string] => [key, String(value)],
          ),
        ).toString()
      : json;
    return { text, redacted };
  }
  return { text: body.text ?? '', redacted: 0 };
}
