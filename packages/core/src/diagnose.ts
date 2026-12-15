import type {
  CacheCallRecord,
  CacheCollector,
  DbCollector,
  ExceptionCollector,
  GraphqlCollector,
  GraphqlResolver,
  HttpCallRecord,
  HttpClientCollector,
  LlmCall,
  LlmCollector,
  LogsCollector,
  MigrationsCollector,
  PerformanceCollector,
  QueryRecord,
  SerializerCollector,
  TranslationCollector,
} from './collectors.ts';
import type { Alert, AlertCode, CodeLocation, CustomAlertCode } from './profile.ts';
import { ALERT_CODES } from './profile.ts';

/** Thresholds of the automatic detections. */
export interface Thresholds {
  /**
   * Executions of one normalized query that make an N+1. Fewer make one too when the query ran
   * once per row of an earlier query, from one line.
   */
  readonly nPlusOne: number;
  readonly slowQueryMs: number;
  readonly eventLoopBlockMs: number;
  /** Share of the profile's duration spent in the profiler, from 0 to 1. */
  readonly profilerOverhead: number;
  /** Profiler time below which the overhead is not reported, whatever its share. */
  readonly profilerOverheadMinMs: number;
  /**
   * Profiles of a process whose overhead is not reported: the first requests pay for the
   * compilation of the profiler's code, which says nothing about its cost afterwards.
   */
  readonly profilerWarmUpProfiles: number;
  /** Bytes of a serialized response above which it is too large. */
  readonly largeResponseBytes: number;
}

export const DEFAULT_THRESHOLDS: Thresholds = {
  nPlusOne: 5,
  slowQueryMs: 100,
  eventLoopBlockMs: 50,
  profilerOverhead: 0.1,
  profilerOverheadMinMs: 2,
  profilerWarmUpProfiles: 3,
  largeResponseBytes: 1_000_000,
};

export interface DiagnoseInput {
  readonly durationMs: number;
  readonly db?: DbCollector | undefined;
  readonly graphql?: GraphqlCollector | undefined;
  readonly llm?: LlmCollector | undefined;
  readonly httpClient?: HttpClientCollector | undefined;
  readonly cache?: CacheCollector | undefined;
  readonly serializer?: SerializerCollector | undefined;
  readonly translation?: TranslationCollector | undefined;
  readonly migrations?: MigrationsCollector | undefined;
  readonly logs?: LogsCollector | undefined;
  readonly exception?: ExceptionCollector | undefined;
  readonly performance?: PerformanceCollector | undefined;
  /** Collectors that dropped entries, with their counts. */
  readonly dropped?: Readonly<Record<string, number>> | undefined;
  /** The process is still warming up: the overhead is not reported. */
  readonly warmingUp?: boolean | undefined;
}

const MAX_EVIDENCE_ITEMS = 10;

/**
 * Runs the automatic detections on a closed profile. The result depends on the data only, in a
 * stable order: alerts follow `ALERT_CODES`, then the order of the data.
 */
export function diagnose(
  input: DiagnoseInput,
  thresholds: Thresholds = DEFAULT_THRESHOLDS,
): Alert[] {
  const alerts: Alert[] = [];
  const queries = input.db?.queries ?? [];

  // A transaction's BEGIN and COMMIT, a connection's SET: the same text each time, by design.
  const repeatable = queries.filter((query) => !isControlStatement(query.statement));
  alerts.push(...detectNPlusOne(repeatable, thresholds));
  alerts.push(...detectDuplicates(repeatable));
  alerts.push(...detectSlowQueries(queries, thresholds));
  alerts.push(...detectResolverLoops(input.graphql?.resolvers ?? [], thresholds));
  // A call to a language model has alerts of its own.
  const llmUrls = new Set((input.llm?.calls ?? []).map((call) => call.url));
  const calls = (input.httpClient?.calls ?? []).filter((call) => !llmUrls.has(call.url));
  alerts.push(...detectHttpLoops(calls, thresholds));
  alerts.push(...detectDuplicateCalls(calls));
  alerts.push(...detectCacheLoops(input.cache?.calls ?? [], thresholds));
  alerts.push(...detectLlmDuplicates(input.llm?.calls ?? []));
  alerts.push(...detectLlmLoops(input.llm?.calls ?? [], thresholds));
  const largest = [...(input.serializer?.serializations ?? [])].sort(
    (a, b) => (b.bytes ?? 0) - (a.bytes ?? 0),
  )[0];
  if (largest?.bytes !== undefined && largest.bytes > thresholds.largeResponseBytes) {
    alerts.push({
      code: 'large-response',
      severity: 'warning',
      message: `The response is ${megabytes(largest.bytes)} of serialized data${largest.shape === undefined ? '' : ` (${largest.shape})`}: a page of it, or fewer fields, would answer faster.`,
      evidence: {
        bytes: largest.bytes,
        serializer: largest.serializer,
        ...(largest.shape === undefined ? {} : { shape: largest.shape }),
      },
    });
  }
  for (const source of input.migrations?.sources ?? []) {
    if (source.pending.length === 0) continue;
    alerts.push({
      code: 'pending-migrations',
      severity: 'warning',
      message: `${plural(source.pending.length, 'migration', 'migrations')} of ${source.tool} in ${source.directory} not run on the database: the code may expect tables or columns it does not have yet.`,
      evidence: {
        tool: source.tool,
        directory: source.directory,
        pending: source.pending.slice(0, MAX_EVIDENCE_ITEMS),
      },
    });
  }
  const missing = (input.translation?.messages ?? []).filter(
    (message) => message.status === 'missing',
  );
  if (missing.length > 0) {
    const locales = [...new Set(missing.map((message) => message.locale ?? '?'))];
    alerts.push({
      code: 'missing-translation',
      severity: 'warning',
      message: `${plural(missing.length, 'translation key', 'translation keys')} missing in ${locales.join(', ')}: the reader sees the key instead of a text.`,
      evidence: {
        count: missing.length,
        locales,
        keys: missing.slice(0, MAX_EVIDENCE_ITEMS).map((message) => message.key),
      },
    });
  }

  for (const block of input.performance?.eventLoop.blocks ?? []) {
    if (block.durationMs < thresholds.eventLoopBlockMs) continue;
    alerts.push({
      code: 'event-loop-blocked',
      severity: 'warning',
      message: `The event loop was blocked for ${round(block.durationMs)} ms at ${round(block.start)} ms.`,
      evidence: { start: block.start, durationMs: block.durationMs, openSpans: block.openSpans },
    });
  }

  const profilerTimeMs = input.performance?.profilerTimeMs ?? 0;
  if (
    input.warmingUp !== true &&
    profilerTimeMs >= thresholds.profilerOverheadMinMs &&
    profilerTimeMs > input.durationMs * thresholds.profilerOverhead
  ) {
    alerts.push({
      code: 'profiler-overhead',
      severity: 'warning',
      message: `The profiler took ${round(profilerTimeMs)} ms of this ${round(input.durationMs)} ms profile.`,
      evidence: { profilerTimeMs, durationMs: input.durationMs },
    });
  }

  for (const error of input.exception?.errors ?? []) {
    if (error.source !== 'unhandled-rejection') continue;
    alerts.push({
      code: 'unhandled-rejection',
      severity: 'error',
      message: `Unhandled promise rejection: ${error.name}: ${firstLine(error.message)}`,
      evidence: { name: error.name, message: error.message },
      ...originOf(error.frames.find((frame) => frame.app)),
    });
  }

  const entries = input.logs?.entries ?? [];
  const errorLogs = entries.filter((entry) => entry.level === 'error');
  if (errorLogs.length > 0) {
    alerts.push({
      code: 'error-log',
      severity: 'error',
      message: `${plural(errorLogs.length, 'error was', 'errors were')} logged.`,
      evidence: {
        count: errorLogs.length,
        messages: errorLogs.slice(0, MAX_EVIDENCE_ITEMS).map((entry) => firstLine(entry.message)),
      },
    });
  }
  const deprecations = entries.filter((entry) => entry.level === 'deprecation');
  if (deprecations.length > 0) {
    alerts.push({
      code: 'deprecation',
      severity: 'warning',
      message: `${plural(deprecations.length, 'deprecation was', 'deprecations were')} reported.`,
      evidence: {
        count: deprecations.length,
        messages: deprecations
          .slice(0, MAX_EVIDENCE_ITEMS)
          .map(
            (entry) =>
              (entry.code === undefined ? '' : `${entry.code}: `) + firstLine(entry.message),
          ),
      },
    });
  }

  const dropped = Object.entries(input.dropped ?? {}).filter(([, count]) => count > 0);
  if (dropped.length > 0) {
    alerts.push({
      code: 'incomplete',
      severity: 'warning',
      message: `Entries were left out of this profile: ${dropped
        .map(([name, count]) => `${count} in ${name}`)
        .join(', ')}.`,
      evidence: Object.fromEntries(dropped),
    });
  }

  return alerts.sort((a, b) => rank(a.code) - rank(b.code));
}

/** Built-in codes in their order, then the custom ones. */
function rank(code: Alert['code']): number {
  const index = (ALERT_CODES as readonly string[]).indexOf(code);
  return index === -1 ? ALERT_CODES.length : index;
}

/** The codes of a list of alerts, each once, in report order: built-in, then custom. */
export function alertCodes(alerts: readonly Alert[]): (AlertCode | CustomAlertCode)[] {
  const builtIn = ALERT_CODES.filter((code) => alerts.some((alert) => alert.code === code));
  const custom = alerts
    .map((alert) => alert.code)
    .filter((code): code is CustomAlertCode => code.includes('/'));
  return [...builtIn, ...new Set(custom)];
}

/**
 * Statements that run the same each time and fetch nothing: transaction control (BEGIN, START
 * TRANSACTION, COMMIT, ROLLBACK, savepoints) and a session's settings (SET, RESET), which ORMs send
 * on each new connection. Two transactions are not a duplicate query.
 */
const CONTROL_STATEMENT =
  /^\s*(?:BEGIN|START\s+TRANSACTION|COMMIT|END|ROLLBACK|ABORT|SAVEPOINT|RELEASE|SET|RESET|DISCARD|DEALLOCATE)\b/i;

function isControlStatement(statement: string): boolean {
  return CONTROL_STATEMENT.test(statement);
}

function detectNPlusOne(queries: readonly QueryRecord[], thresholds: Thresholds): Alert[] {
  const groups = new Map<string, QueryRecord[]>();
  for (const query of queries) {
    const key = `${query.system}\u0000${query.normalized}`;
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [query]);
    else group.push(query);
  }

  const alerts: Alert[] = [];
  for (const group of groups.values()) {
    // The query whose rows the group loops over, if any: below the threshold, it is what shows
    // the loop (four orders, four lookups of their items); above, the alert names it.
    const parent = rowSource(queries, group);
    if (group.length < thresholds.nPlusOne && parent === undefined) continue;
    const first = group[0] as QueryRecord;
    const totalMs = group.reduce((sum, query) => sum + query.durationMs, 0);
    const perRow = parent === undefined ? '' : `, once per row of query ${parent.id}`;
    alerts.push({
      code: 'n+1',
      severity: 'warning',
      message: `The same query ran ${group.length} times${perRow} (${round(totalMs)} ms in all): ${first.normalized}`,
      evidence: {
        query: first.normalized,
        count: group.length,
        totalMs,
        queryIds: group.slice(0, MAX_EVIDENCE_ITEMS * 5).map((query) => query.id),
        ...(parent === undefined ? {} : { parentQueryId: parent.id }),
      },
      ...originOf(first.origin),
    });
  }
  return alerts;
}

/**
 * The query whose rows a repeated one loops over: the latest query started before the first
 * repetition that returned as many rows as there are repetitions, all of them sent from one line
 * (or none saying where). Two repetitions at least: one lookup after a one-row result is no loop.
 *
 * Starts, not ends: a query's start is taken once the profiler has handled the span's opening, its
 * duration is the span's own, so a start plus a duration can overrun the next query's start when
 * that handling is slow (a busy machine), while the order of the starts holds.
 */
function rowSource(
  queries: readonly QueryRecord[],
  group: readonly QueryRecord[],
): QueryRecord | undefined {
  const first = group[0];
  if (first === undefined || group.length < 2) return undefined;
  const lines = new Set(group.map(({ origin }) => origin && `${origin.file}:${origin.line}`));
  if (lines.size > 1) return undefined;
  const firstStart = group.reduce((start, query) => Math.min(start, query.start), first.start);
  let source: QueryRecord | undefined;
  for (const query of queries) {
    if (query.rows !== group.length || query.normalized === first.normalized) continue;
    if (query.start >= firstStart) continue;
    if (source === undefined || query.start > source.start) source = query;
  }
  return source;
}

/** A resolver run once per item of a list: each run may hide a query, the GraphQL N+1. */
function detectResolverLoops(
  resolvers: readonly GraphqlResolver[],
  thresholds: Thresholds,
): Alert[] {
  const groups = new Map<string, GraphqlResolver[]>();
  for (const resolver of resolvers) {
    const group = groups.get(resolver.field);
    if (group === undefined) groups.set(resolver.field, [resolver]);
    else group.push(resolver);
  }
  const alerts: Alert[] = [];
  for (const [field, group] of groups) {
    if (group.length < thresholds.nPlusOne) continue;
    const totalMs = group.reduce((sum, resolver) => sum + resolver.durationMs, 0);
    alerts.push({
      code: 'resolver-loop',
      severity: 'warning',
      message: `The resolver ${field} ran ${group.length} times (${round(totalMs)} ms in all): a loop over a list, where a batching loader (DataLoader) would make one call.`,
      evidence: {
        field,
        count: group.length,
        totalMs,
        paths: group.slice(0, MAX_EVIDENCE_ITEMS).map((resolver) => resolver.path),
      },
    });
  }
  return alerts;
}

/** A segment of a path that names one item: a number, a UUID, a long hash or token. */
const ID_SEGMENT =
  /^(?:\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|(?=[^/]*\d)[A-Za-z0-9_-]{16,})$/i;

/** A call's method and URL, its query left out and the ids of its path as `{id}`. */
export function callPattern(method: string, url: string): string {
  const [base = url] = url.split(/[?#]/);
  const match = /^([a-z][a-z0-9+.-]*:\/\/[^/]+)?(.*)$/i.exec(base);
  const origin = match?.[1] ?? '';
  const path = (match?.[2] ?? base)
    .split('/')
    .map((segment) => (ID_SEGMENT.test(segment) ? '{id}' : segment))
    .join('/');
  return `${method.toUpperCase()} ${origin}${path}`;
}

/** The same endpoint called once per item of a list: the N+1 of outgoing calls. */
function detectHttpLoops(calls: readonly HttpCallRecord[], thresholds: Thresholds): Alert[] {
  const groups = new Map<string, HttpCallRecord[]>();
  for (const call of calls) {
    const pattern = callPattern(call.method, call.url);
    const group = groups.get(pattern);
    if (group === undefined) groups.set(pattern, [call]);
    else group.push(call);
  }
  const alerts: Alert[] = [];
  for (const [pattern, group] of groups) {
    // The same URL each time is a duplicate, not a loop over items.
    if (group.length < thresholds.nPlusOne || new Set(group.map((call) => call.url)).size < 2)
      continue;
    const totalMs = group.reduce((sum, call) => sum + call.durationMs, 0);
    alerts.push({
      code: 'http-loop',
      severity: 'warning',
      message: `${group.length} calls to ${pattern} (${round(totalMs)} ms in all): a loop over a list, where one call for the whole list would do.`,
      evidence: {
        pattern,
        count: group.length,
        totalMs: round(totalMs),
        urls: group.slice(0, MAX_EVIDENCE_ITEMS).map((call) => call.url),
      },
    });
  }
  return alerts;
}

/** A cache command's pattern: its key with the ids as `{id}`, `GET user:{id}`. */
export function cachePattern(call: Pick<CacheCallRecord, 'operation' | 'statement'>): string {
  const [, key = ''] = (call.statement ?? '').split(/\s+/);
  const normalized = key
    .split(/([:/._-])/)
    .map((part) => (ID_SEGMENT.test(part) ? '{id}' : part))
    .join('');
  return `${call.operation.toUpperCase()} ${normalized}`.trim();
}

/** The same cache command on keys that differ by an id, once per item: one MGET would do. */
function detectCacheLoops(calls: readonly CacheCallRecord[], thresholds: Thresholds): Alert[] {
  const groups = new Map<string, CacheCallRecord[]>();
  for (const call of calls) {
    if (call.statement === undefined) continue;
    const pattern = cachePattern(call);
    if (!pattern.includes('{id}')) continue;
    const group = groups.get(pattern);
    if (group === undefined) groups.set(pattern, [call]);
    else group.push(call);
  }
  const alerts: Alert[] = [];
  for (const [pattern, group] of groups) {
    if (group.length < thresholds.nPlusOne) continue;
    const totalMs = group.reduce((sum, call) => sum + call.durationMs, 0);
    alerts.push({
      code: 'cache-loop',
      severity: 'warning',
      message: `${group.length} cache commands ${pattern} (${round(totalMs)} ms in all): one batched command (MGET, getMany) would read them at once.`,
      evidence: { pattern, count: group.length, totalMs: round(totalMs) },
      ...originOf(group[0]?.origin),
    });
  }
  return alerts;
}

function megabytes(bytes: number): string {
  return bytes >= 1_000_000
    ? `${Math.round((bytes / 1_000_000) * 10) / 10} MB`
    : `${Math.round((bytes / 1000) * 10) / 10} kB`;
}

/** The same GET sent more than once: its first answer could be reused. */
function detectDuplicateCalls(calls: readonly HttpCallRecord[]): Alert[] {
  const counts = new Map<string, HttpCallRecord[]>();
  for (const call of calls) {
    if (call.method.toUpperCase() !== 'GET' && call.method.toUpperCase() !== 'HEAD') continue;
    const key = `${call.method.toUpperCase()} ${call.url}`;
    const group = counts.get(key);
    if (group === undefined) counts.set(key, [call]);
    else group.push(call);
  }
  const alerts: Alert[] = [];
  for (const [call, group] of counts) {
    if (group.length < 2) continue;
    const totalMs = group.reduce((sum, item) => sum + item.durationMs, 0);
    alerts.push({
      code: 'duplicate-http-call',
      severity: 'warning',
      message: `${call} was called ${group.length} times (${round(totalMs)} ms in all): the first answer could be reused.`,
      evidence: { call, count: group.length, totalMs: round(totalMs) },
    });
  }
  return alerts;
}

/** The same request sent twice to a model: its answer was already there, and paid for. */
function detectLlmDuplicates(calls: readonly LlmCall[]): Alert[] {
  const groups = new Map<string, LlmCall[]>();
  for (const call of calls) {
    if (call.error !== undefined) continue;
    const group = groups.get(call.fingerprint);
    if (group === undefined) groups.set(call.fingerprint, [call]);
    else group.push(call);
  }
  const alerts: Alert[] = [];
  for (const group of groups.values()) {
    const [first] = group;
    if (first === undefined || group.length < 2) continue;
    const tokens = group.reduce(
      (sum, call) => sum + (call.inputTokens ?? 0) + (call.outputTokens ?? 0),
      0,
    );
    alerts.push({
      code: 'llm-duplicate',
      severity: 'warning',
      message: `The same request was sent ${group.length} times to ${llmName(first)}${tokens > 0 ? ` (${tokens} tokens in all)` : ''}: the first answer could be reused.`,
      evidence: {
        provider: first.provider,
        ...(first.model === undefined ? {} : { model: first.model }),
        count: group.length,
        tokens,
        starts: group.slice(0, MAX_EVIDENCE_ITEMS).map((call) => round(call.start)),
      },
    });
  }
  return alerts;
}

/** Many calls to one model in one profile: a loop over a list, each item a round trip. */
function detectLlmLoops(calls: readonly LlmCall[], thresholds: Thresholds): Alert[] {
  const groups = new Map<string, LlmCall[]>();
  for (const call of calls) {
    const key = `${call.provider} ${call.operation} ${call.model ?? ''}`;
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [call]);
    else group.push(call);
  }
  const alerts: Alert[] = [];
  for (const group of groups.values()) {
    const [first] = group;
    if (first === undefined || group.length < thresholds.nPlusOne) continue;
    const totalMs = group.reduce((sum, call) => sum + call.durationMs, 0);
    alerts.push({
      code: 'llm-loop',
      severity: 'warning',
      message: `${group.length} calls to ${llmName(first)} (${first.operation}) in one profile, ${round(totalMs)} ms in all: a loop over a list, where one call with the whole list, or a batch, would do.`,
      evidence: {
        provider: first.provider,
        operation: first.operation,
        ...(first.model === undefined ? {} : { model: first.model }),
        count: group.length,
        totalMs: round(totalMs),
      },
    });
  }
  return alerts;
}

function llmName(call: LlmCall): string {
  return call.model === undefined ? call.provider : `${call.model} (${call.provider})`;
}

function detectDuplicates(queries: readonly QueryRecord[]): Alert[] {
  const groups = new Map<string, QueryRecord[]>();
  for (const query of queries) {
    const key = `${query.system}\u0000${query.statement}\u0000${stableJson(query.params)}`;
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [query]);
    else group.push(query);
  }

  const alerts: Alert[] = [];
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const first = group[0] as QueryRecord;
    alerts.push({
      code: 'duplicate-query',
      severity: 'warning',
      message: `The same query ran ${group.length} times with the same parameters: ${first.normalized}`,
      evidence: {
        query: first.statement,
        count: group.length,
        queryIds: group.slice(0, MAX_EVIDENCE_ITEMS * 5).map((query) => query.id),
      },
      ...originOf(first.origin),
    });
  }
  return alerts;
}

function detectSlowQueries(queries: readonly QueryRecord[], thresholds: Thresholds): Alert[] {
  return queries
    .filter((query) => query.durationMs > thresholds.slowQueryMs)
    .map((query) => ({
      code: 'slow-query' as const,
      severity: 'warning' as const,
      message: `Query #${query.id} took ${round(query.durationMs)} ms: ${query.normalized}`,
      evidence: { queryId: query.id, durationMs: query.durationMs, query: query.normalized },
      ...originOf(query.origin),
    }));
}

function originOf(location: CodeLocation | undefined): { origin?: CodeLocation } {
  if (location === undefined) return {};
  const { file, line } = location;
  return {
    origin: {
      file,
      line,
      ...(location.column === undefined ? {} : { column: location.column }),
      ...(location.function === undefined ? {} : { function: location.function }),
    },
  };
}

function stableJson(value: unknown): string {
  try {
    return JSON.stringify(value) ?? '';
  } catch {
    return '';
  }
}

function firstLine(text: string): string {
  const line = text.split('\n', 1)[0] ?? '';
  return line.length > 200 ? `${line.slice(0, 199)}…` : line;
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

function round(value: number): number {
  return Math.round(value * 10) / 10;
}
