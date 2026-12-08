import type {
  Alert,
  AlertCode,
  ConfigCollector,
  LlmCollector,
  Profile,
  ProfileCounts,
  ProfileHeader,
  ProfileQuery,
  ProfileStorage,
  ProfileType,
  RequestCollector,
  SpanRecord,
} from '@apiprofiler/core';
import { isProfileToken, tokenTime } from '@apiprofiler/core';

/**
 * The answer of a tool: `message`, written by the profiler from numbers and tokens only, and
 * `data`, which holds what the application captured (URLs, bodies, logs, queries). The two are
 * returned in separate fields, so that text injected in a request is never read as the tool's
 * own words.
 */
export interface ToolAnswer {
  readonly message: string;
  readonly data: Readonly<Record<string, unknown>>;
  readonly isError?: boolean;
}

/** Characters of data one answer holds at most; beyond, lists are cut and the cut is said. */
export const MAX_DATA_CHARACTERS = 24_000;
/** How long `get_profile` waits for a recent profile that is not written yet. */
const WAIT_FOR_RECENT_MS = 2000;
const RECENT_MS = 10_000;

export const PANELS: readonly string[] = [
  'request',
  'performance',
  'exception',
  'logs',
  'db',
  'httpClient',
  'dump',
  'config',
  'routing',
  'security',
  'cache',
  'messages',
  'mails',
  'validation',
  'views',
  'graphql',
  'llm',
  'events',
];

export interface ListInput {
  readonly type?: ProfileType | undefined;
  readonly method?: string | undefined;
  readonly urlContains?: string | undefined;
  readonly minStatus?: number | undefined;
  readonly minDurationMs?: number | undefined;
  readonly hasAlert?: boolean | AlertCode | undefined;
  readonly since?: string | undefined;
  readonly before?: string | undefined;
  readonly limit?: number | undefined;
}

export async function listProfiles(storage: ProfileStorage, input: ListInput): Promise<ToolAnswer> {
  const limit = clamp(input.limit ?? 20, 1, 100);
  const since = input.since === undefined ? undefined : Date.parse(input.since);
  const query: Record<string, unknown> = {
    type: input.type,
    method: input.method,
    urlContains: input.urlContains,
    minStatus: input.minStatus,
    minDurationMs: input.minDurationMs,
    hasAlert: input.hasAlert,
    since: since !== undefined && Number.isFinite(since) ? since : undefined,
    before: input.before !== undefined && isProfileToken(input.before) ? input.before : undefined,
    limit: limit + 1,
  };
  const headers = await storage.list(withoutUndefined(query) as ProfileQuery);
  const page = headers.slice(0, limit);
  const next = headers.length > limit ? page[page.length - 1]?.token : undefined;
  const message =
    page.length === 0
      ? 'No profile matches. Send a request to the application, then list again.'
      : `${page.length} ${page.length === 1 ? 'profile' : 'profiles'}, newest first.${next === undefined ? '' : ` More with before=${next}.`}`;
  return { message, data: { profiles: page.map(line), ...(next === undefined ? {} : { next }) } };
}

export interface GetProfileInput {
  readonly token: string;
  readonly panels?: readonly string[] | undefined;
  readonly includeBodies?: boolean | undefined;
}

export async function getProfile(
  storage: ProfileStorage,
  input: GetProfileInput,
): Promise<ToolAnswer> {
  const found = await find(storage, input.token);
  if (typeof found === 'string') return notFound(found);
  const panels = (input.panels ?? []).filter(
    (panel) => PANELS.includes(panel) || panel in found.collectors,
  );
  const data: Record<string, unknown> = {
    profile: summaryOf(found),
    alerts: found.alerts.map(alertData),
    panels: panelIndex(found),
  };
  for (const panel of panels) data[panel] = panelData(found, panel, input.includeBodies === true);
  const { summary } = found;
  const message = [
    `Profile ${found.token}: ${found.type}${summary.status === undefined ? '' : ` answered ${summary.status}`} in ${ms(found.durationMs)}.`,
    `${summary.counts.queries} queries (${ms(summary.counts.queryTimeMs)}), ${summary.counts.httpCalls} outgoing calls, ${summary.counts.exceptions} exceptions, ${summary.counts.logErrors} error logs${otherCounts(summary.counts)}.`,
    found.alerts.length === 0
      ? 'No alert.'
      : `Alerts: ${summary.alerts.join(', ')}. Call diagnose for the evidence.`,
    panels.length === 0 ? 'Ask for panels (get_panel, or panels=[...]) to see their data.' : '',
  ]
    .filter((part) => part !== '')
    .join(' ');
  return bounded({ message, data });
}

export interface GetPanelInput {
  readonly token: string;
  readonly panel: string;
  readonly offset?: number | undefined;
  readonly limit?: number | undefined;
  readonly includeBodies?: boolean | undefined;
}

export async function getPanel(storage: ProfileStorage, input: GetPanelInput): Promise<ToolAnswer> {
  const found = await find(storage, input.token);
  if (typeof found === 'string') return notFound(found);
  if (!(input.panel in found.collectors)) {
    return {
      message: `Profile ${found.token} has no panel named so. Its panels are listed in data.panels.`,
      data: { panels: panelIndex(found) },
      isError: true,
    };
  }
  const offset = Math.max(0, Math.floor(input.offset ?? 0));
  const limit = clamp(input.limit ?? 50, 1, 200);
  const value = panelData(found, input.panel, input.includeBodies === true);
  const list = listOf(value);
  if (list === undefined)
    return bounded({
      message: `Panel ${input.panel} of profile ${found.token}.`,
      data: { panel: input.panel, value },
    });
  const items = list.items.slice(offset, offset + limit);
  const end = offset + items.length;
  const more = end < list.items.length;
  return bounded({
    message: `Panel ${input.panel} of profile ${found.token}: items ${items.length === 0 ? 0 : offset + 1} to ${end} of ${list.items.length}.${more ? ` More with offset=${end}.` : ''}`,
    data: {
      panel: input.panel,
      total: list.items.length,
      offset,
      [list.key]: items,
      ...(more ? { nextOffset: end } : {}),
    },
  });
}

export interface TimelineInput {
  readonly token: string;
  readonly minDurationMs?: number | undefined;
  readonly limit?: number | undefined;
}

interface SpanNode {
  readonly name: string;
  readonly category: string;
  readonly start: number;
  readonly duration: number;
  readonly status: string;
  readonly children?: SpanNode[];
}

export async function getTimeline(
  storage: ProfileStorage,
  input: TimelineInput,
): Promise<ToolAnswer> {
  const found = await find(storage, input.token);
  if (typeof found === 'string') return notFound(found);
  const minimum = Math.max(0, input.minDurationMs ?? 0);
  const limit = clamp(input.limit ?? 100, 1, 500);
  const kept = found.spans.filter((span) => span.duration >= minimum).slice(0, limit);
  const tree = spanTree(kept);
  const performance = found.collectors['performance'] as
    | { categories?: Record<string, number> }
    | undefined;
  return bounded({
    message: `Timeline of profile ${found.token}: ${kept.length} of ${found.spans.length} spans${minimum > 0 ? ` of ${ms(minimum)} or more` : ''}, longest first at each level.`,
    data: { durationMs: found.durationMs, categories: performance?.categories ?? {}, spans: tree },
  });
}

export interface SearchInput {
  readonly text: string;
  readonly in?: readonly ('exception' | 'log' | 'query' | 'url')[] | undefined;
  readonly limit?: number | undefined;
}

/** Profiles scanned by a search, newest first. */
const SEARCH_SCAN = 200;

export async function search(storage: ProfileStorage, input: SearchInput): Promise<ToolAnswer> {
  const needle = input.text.trim().toLowerCase();
  if (needle === '') return { message: 'Give a text to search for.', data: {}, isError: true };
  const scopes = new Set(
    input.in === undefined || input.in.length === 0
      ? ['exception', 'log', 'query', 'url']
      : input.in,
  );
  const limit = clamp(input.limit ?? 20, 1, 100);
  const matches: Record<string, unknown>[] = [];
  const headers = await storage.list({ limit: SEARCH_SCAN });
  for (const header of headers) {
    if (matches.length >= limit) break;
    const where: { in: string; excerpt: string }[] = [];
    if (scopes.has('url') && (header.summary.url ?? '').toLowerCase().includes(needle))
      where.push({ in: 'url', excerpt: header.summary.url ?? '' });
    if (scopes.has('exception') || scopes.has('log') || scopes.has('query')) {
      const profile = await storage.read(header.token);
      if (profile !== undefined) where.push(...contentMatches(profile, needle, scopes));
    }
    if (where.length > 0) matches.push({ ...line(header), matches: where.slice(0, 5) });
  }
  return bounded({
    message: `${matches.length} ${matches.length === 1 ? 'profile' : 'profiles'} found among the ${headers.length} most recent.`,
    data: { matches },
  });
}

export async function diagnose(
  storage: ProfileStorage,
  input: { readonly token: string },
): Promise<ToolAnswer> {
  const found = await find(storage, input.token);
  if (typeof found === 'string') return notFound(found);
  const alerts = found.alerts.map(alertData);
  const errors = found.alerts.filter((alert) => alert.severity === 'error').length;
  const status = found.summary.status;
  const message =
    alerts.length === 0
      ? `Profile ${found.token}: no alert${status !== undefined && status >= 500 ? `, but it answered ${status}: read the exception panel` : ''}.`
      : `Profile ${found.token}: ${alerts.length} ${alerts.length === 1 ? 'alert' : 'alerts'} (${errors} errors): ${found.summary.alerts.join(', ')}. Each has its evidence and, when known, the line of code.`;
  return bounded({ message, data: { profile: summaryOf(found), alerts } });
}

export async function getConfig(storage: ProfileStorage): Promise<ToolAnswer> {
  for (const header of await storage.list({ limit: 20 })) {
    const profile = await storage.read(header.token);
    const config = profile?.collectors['config'] as ConfigCollector | undefined;
    if (config !== undefined) {
      return bounded({
        message: `Configuration of ${profile?.app.pid === undefined ? 'the application' : `process ${profile.app.pid}`}, from profile ${header.token}. Environment variables are names only.`,
        data: { app: profile?.app, ...config },
      });
    }
  }
  return {
    message:
      'No profile holds the configuration yet. Send a request to the application, then try again.',
    data: {},
    isError: true,
  };
}

export interface WaitInput {
  readonly urlContains?: string | undefined;
  readonly method?: string | undefined;
  readonly type?: ProfileType | undefined;
  readonly timeoutMs?: number | undefined;
}

/**
 * The next profile that matches, for an agent that has just sent a request: profiles created
 * from the call on, waited for until the timeout.
 */
export async function waitForProfile(
  storage: ProfileStorage,
  input: WaitInput,
  now: () => number = Date.now,
): Promise<ToolAnswer> {
  // Tokens carry the time their request started: a profile of a request sent before this call
  // is never taken for the one the agent is about to send.
  const since = now();
  const timeout = clamp(input.timeoutMs ?? 10_000, 0, 60_000);
  const deadline = since + timeout;
  const query = withoutUndefined({
    since,
    urlContains: input.urlContains,
    method: input.method,
    type: input.type,
    limit: 50,
  }) as ProfileQuery;
  for (;;) {
    const headers = await storage.list(query);
    const oldest = headers[headers.length - 1];
    if (oldest !== undefined) {
      const found = await storage.read(oldest.token);
      if (found !== undefined) {
        const answer = await getProfile(storage, { token: found.token });
        return { ...answer, message: `Got it. ${answer.message}` };
      }
    }
    if (now() >= deadline) {
      return {
        message: `No matching profile within ${timeout} ms. Send the request, then call again.`,
        data: {},
        isError: true,
      };
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
}

export interface CompareInput {
  readonly base: string;
  readonly head: string;
}

/**
 * What changed between two profiles, usually the same request before and after a change of
 * code: duration, status, queries added and removed, new logs and exceptions, alerts.
 */
export async function compareProfiles(
  storage: ProfileStorage,
  input: CompareInput,
): Promise<ToolAnswer> {
  const base = await find(storage, input.base);
  if (typeof base === 'string') return notFound(`Base: ${base}`);
  const head = await find(storage, input.head);
  if (typeof head === 'string') return notFound(`Head: ${head}`);

  const queries = (profile: Profile): Map<string, number> => {
    const counts = new Map<string, number>();
    for (const query of (
      profile.collectors['db'] as { queries?: { normalized: string }[] } | undefined
    )?.queries ?? []) {
      counts.set(query.normalized, (counts.get(query.normalized) ?? 0) + 1);
    }
    return counts;
  };
  const baseQueries = queries(base);
  const headQueries = queries(head);
  const added: { query: string; count: number }[] = [];
  const removed: { query: string; count: number }[] = [];
  for (const query of new Set([...baseQueries.keys(), ...headQueries.keys()])) {
    const difference = (headQueries.get(query) ?? 0) - (baseQueries.get(query) ?? 0);
    if (difference > 0) added.push({ query, count: difference });
    if (difference < 0) removed.push({ query, count: -difference });
  }

  const messages = (profile: Profile): Set<string> =>
    new Set(
      (
        (
          profile.collectors['logs'] as
            | { entries?: { level: string; message: string }[] }
            | undefined
        )?.entries ?? []
      )
        .filter(
          (entry) => entry.level !== 'debug' && entry.level !== 'info' && entry.level !== 'log',
        )
        .map((entry) => `${entry.level}: ${entry.message}`),
    );
  const errors = (profile: Profile): Set<string> =>
    new Set(
      (
        (
          profile.collectors['exception'] as
            | { errors?: { name: string; message: string }[] }
            | undefined
        )?.errors ?? []
      ).map((error) => `${error.name}: ${error.message}`),
    );
  const baseLogs = messages(base);
  const baseErrors = errors(base);
  const baseAlerts = new Set(base.summary.alerts);
  const headAlerts = new Set(head.summary.alerts);

  const data = {
    base: summaryOf(base),
    head: summaryOf(head),
    durationMs: {
      base: base.durationMs,
      head: head.durationMs,
      change: round(head.durationMs - base.durationMs),
    },
    status: { base: base.summary.status, head: head.summary.status },
    counts: Object.fromEntries(
      Object.entries(head.summary.counts).map(([name, value]) => [
        name,
        { base: base.summary.counts[name as keyof typeof base.summary.counts], head: value },
      ]),
    ),
    queriesAdded: added,
    queriesRemoved: removed,
    newLogs: [...messages(head)].filter((message) => !baseLogs.has(message)),
    newExceptions: [...errors(head)].filter((error) => !baseErrors.has(error)),
    alertsAdded: [...headAlerts].filter((code) => !baseAlerts.has(code)),
    alertsRemoved: [...baseAlerts].filter((code) => !headAlerts.has(code)),
  };
  const change =
    base.durationMs === 0 ? 0 : ((head.durationMs - base.durationMs) / base.durationMs) * 100;
  const parts = [
    `${head.token} against ${base.token}: ${ms(base.durationMs)} → ${ms(head.durationMs)} (${change >= 0 ? '+' : ''}${Math.round(change)} %)`,
    `queries ${base.summary.counts.queries} → ${head.summary.counts.queries}`,
    base.summary.status === head.summary.status
      ? ''
      : `status ${base.summary.status ?? '–'} → ${head.summary.status ?? '–'}`,
    data.alertsRemoved.length === 0 ? '' : `alerts gone: ${data.alertsRemoved.join(', ')}`,
    data.alertsAdded.length === 0 ? '' : `new alerts: ${data.alertsAdded.join(', ')}`,
    data.newExceptions.length === 0 ? '' : `${data.newExceptions.length} new exceptions`,
    data.newLogs.length === 0 ? '' : `${data.newLogs.length} new warning or error logs`,
  ].filter((part) => part !== '');
  return bounded({ message: `${parts.join('; ')}.`, data });
}

/** The application's route table, from the latest profile that holds it. */
export async function getRoutes(
  storage: ProfileStorage,
  input: { readonly filter?: string | undefined },
): Promise<ToolAnswer> {
  for (const header of await storage.list({ limit: 20 })) {
    const profile = await storage.read(header.token);
    const routing = profile?.collectors['routing'] as
      | { routes?: { method: string; path: string; handler: string }[] }
      | undefined;
    if (routing?.routes === undefined) continue;
    const text = input.filter?.trim().toLowerCase() ?? '';
    const routes = routing.routes.filter(
      (route) =>
        text === '' ||
        `${route.method} ${route.path} ${route.handler}`.toLowerCase().includes(text),
    );
    return bounded({
      message: `${routes.length} of the ${routing.routes.length} routes of the application, from profile ${header.token}.`,
      data: { routes },
    });
  }
  return {
    message:
      "No profile holds the route table: send a request to the application (its adapter reads the table; Hono's cannot).",
    data: {},
    isError: true,
  };
}

/** A profile by token or `latest`, waiting a little for a token that is being written. */
/** The profile of a token, or `latest`; a message when there is none. */
export async function find(storage: ProfileStorage, token: string): Promise<Profile | string> {
  if (token === 'latest') {
    const [latest] = await storage.list({ limit: 1 });
    if (latest === undefined)
      return 'There is no profile yet. Send a request to the application first.';
    return (await storage.read(latest.token)) ?? 'The latest profile could not be read.';
  }
  if (!isProfileToken(token))
    return 'Not a profile token: tokens are 14 lowercase letters and digits, as in the X-Debug-Token header.';
  const deadline =
    Date.now() + (Date.now() - tokenTime(token) < RECENT_MS ? WAIT_FOR_RECENT_MS : 0);
  for (;;) {
    const profile = await storage.read(token);
    if (profile !== undefined) return profile;
    if (Date.now() >= deadline)
      return `Profile ${token} was not found: it may have been pruned, or belong to another project.`;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

export function notFound(message: string): ToolAnswer {
  return { message, data: {}, isError: true };
}

function line(header: ProfileHeader): Record<string, unknown> {
  const { summary } = header;
  return withoutUndefined({
    token: header.token,
    type: header.type,
    method: summary.method,
    url: summary.url,
    status: summary.status,
    route: summary.route,
    durationMs: header.durationMs,
    startedAt: header.startedAt,
    queries: summary.counts.queries,
    errors: summary.counts.exceptions + summary.counts.logErrors,
    alerts: summary.alerts,
    parentToken: header.parentToken ?? undefined,
  });
}

function summaryOf(profile: Profile): Record<string, unknown> {
  return withoutUndefined({
    token: profile.token,
    type: profile.type,
    startedAt: profile.startedAt,
    durationMs: profile.durationMs,
    traceId: profile.traceId ?? undefined,
    parentToken: profile.parentToken ?? undefined,
    ...profile.summary,
    app: profile.app,
  });
}

function alertData(alert: Alert): Record<string, unknown> {
  return withoutUndefined({
    code: alert.code,
    severity: alert.severity,
    message: alert.message,
    evidence: alert.evidence,
    origin: alert.origin,
  });
}

function plural(count: number, one: string): string {
  return `${count} ${one}${count === 1 ? '' : 's'}`;
}

/** The counters of the optional panels, when they count something; older profiles have none. */
function otherCounts(counts: ProfileCounts): string {
  const parts = [
    counts.cacheCalls > 0 ? plural(counts.cacheCalls, 'cache call') : '',
    counts.messages > 0 ? `${plural(counts.messages, 'message')} sent` : '',
    counts.mails > 0 ? plural(counts.mails, 'e-mail') : '',
    (counts.llmCalls ?? 0) > 0
      ? `${plural(counts.llmCalls ?? 0, 'LLM call')} (${plural(counts.llmTokens ?? 0, 'token')})`
      : '',
  ].filter((part) => part !== '');
  return parts.length === 0 ? '' : `, ${parts.join(', ')}`;
}

function panelIndex(profile: Profile): Record<string, number> {
  const index: Record<string, number> = {};
  for (const [name, value] of Object.entries(profile.collectors))
    index[name] = listOf(value)?.items.length ?? 1;
  return index;
}

const LEFT_OUT = 'Left out: ask again with includeBodies=true.';

/**
 * A panel's data; request and response bodies only on demand, as the spec asks, and so are the
 * prompts and answers of language models: text from outside, which may hold instructions.
 */
function panelData(profile: Profile, panel: string, includeBodies: boolean): unknown {
  const value = profile.collectors[panel];
  if (includeBodies || value === undefined) return value;
  if (panel === 'llm') {
    const { calls, ...rest } = value as LlmCollector;
    return {
      ...rest,
      calls: calls.map(({ request, answer, ...call }) => ({
        ...call,
        ...(request === undefined ? {} : { request: LEFT_OUT }),
        ...(answer === undefined ? {} : { answer: LEFT_OUT }),
      })),
    };
  }
  if (panel !== 'request') return value;
  const request = value as RequestCollector;
  const { body, response, ...rest } = request;
  const withoutBody = <T extends { body?: unknown }>(
    item: T,
  ): Omit<T, 'body'> & { body?: string } => {
    const { body: captured, ...others } = item;
    return captured === undefined ? others : { ...others, body: LEFT_OUT };
  };
  return {
    ...rest,
    ...(body === undefined ? {} : { body: LEFT_OUT }),
    ...(response === undefined ? {} : { response: withoutBody(response) }),
  };
}

const LIST_KEYS = [
  'queries',
  'entries',
  'calls',
  'errors',
  'dumps',
  'messages',
  'mails',
  'failures',
  'renders',
  'routes',
  'resolvers',
  'events',
];

function listOf(value: unknown): { key: string; items: unknown[] } | undefined {
  if (value === null || typeof value !== 'object') return undefined;
  for (const key of LIST_KEYS) {
    const items = (value as Record<string, unknown>)[key];
    if (Array.isArray(items)) return { key, items };
  }
  return undefined;
}

function spanTree(spans: readonly SpanRecord[]): SpanNode[] {
  const ids = new Set(spans.map((span) => span.id));
  const children = new Map<string | null, SpanRecord[]>();
  for (const span of spans) {
    const parent = span.parentId !== null && ids.has(span.parentId) ? span.parentId : null;
    children.set(parent, [...(children.get(parent) ?? []), span]);
  }
  const build = (parent: string | null, depth: number): SpanNode[] =>
    [...(children.get(parent) ?? [])]
      .sort((a, b) => b.duration - a.duration || a.start - b.start)
      .map((span) => {
        const nested = depth < 30 ? build(span.id, depth + 1) : [];
        return {
          name: span.name,
          category: span.category,
          start: round(span.start),
          duration: round(span.duration),
          status: span.status,
          ...(nested.length === 0 ? {} : { children: nested }),
        };
      });
  return build(null, 0);
}

function contentMatches(
  profile: Profile,
  needle: string,
  scopes: ReadonlySet<string>,
): { in: string; excerpt: string }[] {
  const found: { in: string; excerpt: string }[] = [];
  const check = (scope: string, text: string | undefined): void => {
    if (text?.toLowerCase().includes(needle))
      found.push({ in: scope, excerpt: excerpt(text, needle) });
  };
  if (scopes.has('exception')) {
    for (const error of (
      profile.collectors['exception'] as
        | { errors?: { name: string; message: string }[] }
        | undefined
    )?.errors ?? []) {
      check('exception', `${error.name}: ${error.message}`);
    }
  }
  if (scopes.has('log')) {
    for (const entry of (
      profile.collectors['logs'] as { entries?: { message: string }[] } | undefined
    )?.entries ?? [])
      check('log', entry.message);
  }
  if (scopes.has('query')) {
    for (const query of (
      profile.collectors['db'] as { queries?: { statement: string }[] } | undefined
    )?.queries ?? [])
      check('query', query.statement);
  }
  return found;
}

function excerpt(text: string, needle: string): string {
  const index = text.toLowerCase().indexOf(needle);
  const start = Math.max(0, index - 60);
  const end = Math.min(text.length, index + needle.length + 60);
  return `${start > 0 ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`;
}

/** Cuts the lists of an answer until its data fits, and says so. */
function bounded(answer: ToolAnswer): ToolAnswer {
  let data: Record<string, unknown> = { ...answer.data };
  if (JSON.stringify(data).length <= MAX_DATA_CHARACTERS) return answer;
  for (let round = 0; round < 12 && JSON.stringify(data).length > MAX_DATA_CHARACTERS; round++) {
    data = shrink(data) as Record<string, unknown>;
  }
  let text = JSON.stringify(data);
  if (text.length > MAX_DATA_CHARACTERS) {
    text = text.slice(0, MAX_DATA_CHARACTERS);
    data = { truncatedJson: text };
  }
  return {
    ...answer,
    message: `${answer.message} The answer was cut to stay readable: page with get_panel (offset, limit) or narrow the request.`,
    data: { ...data, truncated: true },
  };
}

function shrink(value: unknown): unknown {
  if (Array.isArray(value))
    return value.length > 1
      ? value.slice(0, Math.ceil(value.length / 2)).map(shrink)
      : value.map(shrink);
  if (typeof value === 'string') return value.length > 2000 ? `${value.slice(0, 2000)}…` : value;
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, shrink(item)]));
}

function withoutUndefined(object: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined));
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Number.isFinite(value) ? Math.min(maximum, Math.max(minimum, Math.floor(value))) : minimum;
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function ms(value: number): string {
  return `${Math.round(value * 10) / 10} ms`;
}
