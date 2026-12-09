import type {
  Alert,
  CapturedBody,
  ExceptionDetails,
  LogEntry,
  Profile,
  QueryRecord,
  RequestCollector,
  SerializedValue,
} from '@apiprofiler/core';
import { duration } from './format.ts';

const CLAUSES =
  /\s+(?=\b(?:FROM|WHERE|AND|OR|ORDER BY|GROUP BY|HAVING|LIMIT|OFFSET|VALUES|SET|RETURNING|UNION(?: ALL)?|(?:LEFT |RIGHT |FULL |INNER |CROSS )?(?:OUTER )?JOIN|ON CONFLICT)\b)/gi;

/** Puts each clause of a query on its own line. */
export function formatSql(statement: string): string {
  return statement
    .replace(/\s+/g, ' ')
    .trim()
    .replace(CLAUSES, '\n')
    .split('\n')
    .map((line, index) =>
      index === 0 || /^(AND|OR)\b/i.test(line) ? (index === 0 ? line : `  ${line}`) : line,
    )
    .join('\n');
}

/**
 * The query with its parameters written in, ready for a SQL console. `$n` and `?` are replaced
 * in order; redacted values stay `'[redacted]'`.
 */
export function runnableSql(statement: string, params: readonly unknown[]): string {
  let question = 0;
  return statement.replace(/'(?:[^']|'')*'|\$(\d+)|\?/g, (match, number: string | undefined) => {
    if (match.startsWith("'")) return match;
    const index = number === undefined ? question++ : Number(number) - 1;
    return index < params.length ? sqlLiteral(params[index]) : match;
  });
}

function sqlLiteral(value: unknown): string {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'number' || typeof value === 'bigint') return String(value);
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return `'${text.replaceAll("'", "''")}'`;
}

/** A body as text: JSON pretty-printed, forms re-encoded, text as it was. */
export function bodyText(body: CapturedBody): string | undefined {
  if (body.value !== undefined) {
    if (
      (body.contentType ?? '').includes('x-www-form-urlencoded') &&
      typeof body.value === 'object' &&
      body.value !== null
    ) {
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries(body.value as Record<string, unknown>)) {
        for (const item of Array.isArray(value) ? value : [value]) params.append(key, String(item));
      }
      return params.toString();
    }
    return JSON.stringify(body.value, null, 2);
  }
  return body.text;
}

const SKIPPED_HEADERS = new Set([
  'host',
  'content-length',
  'connection',
  'accept-encoding',
  'traceparent',
  'tracestate',
]);

interface Replay {
  readonly method: string;
  readonly url: string;
  readonly headers: readonly (readonly [string, string])[];
  readonly body: string | undefined;
}

function replay(request: RequestCollector): Replay {
  const host = request.headers['host'];
  const origin = typeof host === 'string' ? `http://${host}` : 'http://localhost';
  const headers: [string, string][] = [];
  for (const [name, value] of Object.entries(request.headers)) {
    if (SKIPPED_HEADERS.has(name)) continue;
    for (const item of typeof value === 'string' ? [value] : value) headers.push([name, item]);
  }
  return {
    method: request.method,
    url: `${origin}${request.url}`,
    headers,
    body: request.body === undefined ? undefined : bodyText(request.body),
  };
}

const quote = (text: string): string => `'${text.replaceAll("'", `'\\''`)}'`;

/** The request as a cURL command; redacted values stay redacted. */
export function curlOf(request: RequestCollector): string {
  const { method, url, headers, body } = replay(request);
  const lines = [`curl -i${method === 'GET' ? '' : ` -X ${method}`} ${quote(url)}`];
  for (const [name, value] of headers) lines.push(`  -H ${quote(`${name}: ${value}`)}`);
  if (body !== undefined) lines.push(`  --data ${quote(body)}`);
  return lines.join(' \\\n');
}

/** The request as a `fetch()` call. */
export function fetchOf(request: RequestCollector): string {
  const { method, url, headers, body } = replay(request);
  const init: string[] = [`  method: ${JSON.stringify(method)},`];
  if (headers.length > 0) {
    init.push('  headers: {');
    for (const [name, value] of headers)
      init.push(`    ${JSON.stringify(name)}: ${JSON.stringify(value)},`);
    init.push('  },');
  }
  if (body !== undefined) init.push(`  body: ${JSON.stringify(body)},`);
  return `await fetch(${JSON.stringify(url)}, {\n${init.join('\n')}\n});`;
}

/** The request as an HTTPie command. */
export function httpieOf(request: RequestCollector): string {
  const { method, url, headers, body } = replay(request);
  const parts = [`http ${method} ${quote(url)}`];
  for (const [name, value] of headers) parts.push(`  ${quote(`${name}:${value}`)}`);
  const command = parts.join(' \\\n');
  return body === undefined ? command : `printf %s ${quote(body)} | ${command}`;
}

/** Log lines as plain text, one per line, with their time and level. */
export function logsText(entries: readonly LogEntry[]): string {
  return entries
    .map(
      (entry) =>
        `+${duration(entry.start)} ${entry.level.toUpperCase()} [${entry.source}] ${entry.code === undefined ? '' : `${entry.code}: `}${entry.message}`,
    )
    .join('\n');
}

/** An error, its stack, then each cause. */
export function stackText(error: ExceptionDetails): string {
  const parts: string[] = [];
  for (
    let current: ExceptionDetails | undefined = error, depth = 0;
    current !== undefined;
    current = current.cause, depth++
  ) {
    parts.push(
      `${depth === 0 ? '' : 'Caused by: '}${current.stack !== '' ? current.stack : `${current.name}: ${current.message}`}`,
    );
  }
  return parts.join('\n\n');
}

/**
 * An error in Markdown for a coding agent: what failed, where, the code around the line, and
 * how to read the rest of the profile.
 */
export function agentMarkdown(profile: Profile, error: ExceptionDetails): string {
  const { summary } = profile;
  const lines = [
    `## ${error.name}: ${error.message}`,
    '',
    `- Request: ${summary.method ?? profile.type} ${summary.url ?? summary.name ?? ''} → ${summary.status ?? 'no status'}`,
  ];
  if (summary.route !== undefined)
    lines.push(
      `- Route: ${summary.route}${summary.handler === undefined ? '' : ` (${summary.handler})`}`,
    );
  lines.push(
    `- Profile: ${profile.token} (read it with the apiprofiler MCP server: get_profile, diagnose)`,
  );
  const frame = error.frames.find((candidate) => candidate.app);
  if (frame !== undefined)
    lines.push(
      `- Thrown at: ${frame.file}:${frame.line}${frame.function === undefined ? '' : ` in ${frame.function}`}`,
    );
  if (error.snippet !== undefined) {
    lines.push('', '```');
    error.snippet.lines.forEach((line, index) => {
      const number = error.snippet === undefined ? 0 : error.snippet.firstLine + index;
      lines.push(
        `${number === error.snippet?.line ? '>' : ' '} ${String(number).padStart(4)} | ${line}`,
      );
    });
    lines.push('```');
  }
  for (let cause = error.cause; cause !== undefined; cause = cause.cause)
    lines.push('', `Caused by ${cause.name}: ${cause.message}`);
  lines.push('', '```', stackText(error), '```');
  return lines.join('\n');
}

/** A serialized value as plain JSON, for a copy. */
export function plainValue(value: SerializedValue): unknown {
  if (value === null || typeof value !== 'object') return value;
  switch (value.t) {
    case 'array':
    case 'set':
      return value.items.map(plainValue);
    case 'map':
      return Object.fromEntries(
        value.entries.map(([key, item]) => [
          typeof key === 'string' ? key : JSON.stringify(key),
          plainValue(item),
        ]),
      );
    case 'object':
      return Object.fromEntries(
        Object.entries(value.props).map(([key, item]) => [key, plainValue(item)]),
      );
    case 'redacted':
      return '[redacted]';
    case 'undefined':
      return null;
    case 'string':
      return value.value;
    case 'error':
      return `${value.name}: ${value.message}`;
    case 'function':
      return `[function ${value.name}]`;
    case 'circular':
      return '[circular]';
    case 'getter':
      return '[Getter]';
    case 'depth':
      return `[${value.class ?? 'Object'}]`;
    case 'buffer':
      return `[Buffer ${value.length}]`;
    default:
      return value.value;
  }
}

/** A line of the database panel: one query, or the runs of an N+1 folded into one. */
export interface QueryRow {
  readonly queries: readonly QueryRecord[];
  readonly alerts: readonly string[];
}

/**
 * The lines of the database panel, in order: the queries of each N+1 fold into one line, at the
 * place of the first. Its runs are all the queries of its statement and system, not the ids the
 * alert gives as evidence, which stop at 50.
 */
export function queryRows(alerts: readonly Alert[], queries: readonly QueryRecord[]): QueryRow[] {
  const byId = new Map(queries.map((query) => [query.id, query]));
  const groupOf = new Map<number, number>();
  const groups = new Map<number, QueryRecord[]>();
  for (const alert of alerts) {
    if (alert.code !== 'n+1') continue;
    const ids = (alert.evidence['queryIds'] as number[] | undefined) ?? [];
    const sample = ids.map((id) => byId.get(id)).find((query) => query !== undefined);
    if (sample === undefined) continue;
    const runs = queries.filter(
      (query) =>
        query.system === sample.system &&
        query.normalized === sample.normalized &&
        !groupOf.has(query.id),
    );
    const first = runs[0];
    if (first === undefined) continue;
    for (const run of runs) groupOf.set(run.id, first.id);
    groups.set(first.id, runs);
  }
  const flagged = new Map<number, string[]>();
  for (const alert of alerts) {
    const ids =
      (alert.evidence['queryIds'] as number[] | undefined) ??
      (typeof alert.evidence['queryId'] === 'number' ? [alert.evidence['queryId']] : []);
    for (const id of ids) flagged.set(id, [...(flagged.get(id) ?? []), alert.code]);
  }
  const rows: QueryRow[] = [];
  for (const query of queries) {
    const group = groups.get(query.id);
    if (group !== undefined) rows.push({ queries: group, alerts: ['n+1'] });
    else if (!groupOf.has(query.id))
      rows.push({ queries: [query], alerts: flagged.get(query.id) ?? [] });
  }
  return rows;
}
