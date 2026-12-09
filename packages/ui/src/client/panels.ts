import type {
  CacheCollector,
  CapturedBody,
  CodeLocation,
  ConfigCollector,
  CpuCollector,
  CustomCollector,
  DbCollector,
  DumpCollector,
  EventsCollector,
  ExceptionCollector,
  ExceptionDetails,
  GraphqlCollector,
  Headers,
  HttpClientCollector,
  LlmCall,
  LlmCollector,
  LogEntry,
  LogsCollector,
  MailRecord,
  MailsCollector,
  MessagesCollector,
  MigrationsCollector,
  NotifierCollector,
  PanelColumn,
  PanelSection,
  PerformanceCollector,
  Profile,
  QueryRecord,
  RealtimeCollector,
  RequestCollector,
  RoutingCollector,
  SecurityCollector,
  SerializerCollector,
  SpanRecord,
  TranslationCollector,
  ValidationCollector,
  ViewsCollector,
  WorkflowCollector,
} from '@apiprofiler/core';
import { BASE, CAN_EXPLAIN, CAN_REPLAY, explainQuery, replayProfile } from './api.ts';
import type { Language } from './code.ts';
import { codeBlock } from './code.ts';
import { chip, copyButton } from './copy.ts';
import { cpuPanel } from './cpu.ts';
import type { Child } from './dom.ts';
import { h, replaceChildren } from './dom.ts';
import { editorLink, shortPath } from './editor.ts';
import { bytes, clock, duration, plural, statusClass } from './format.ts';
import {
  agentMarkdown,
  bodyText,
  curlOf,
  fetchOf,
  formatSql,
  httpieOf,
  logsText,
  plainValue,
  runnableSql,
  stackText,
} from './formats.ts';
import { icon } from './icons.ts';
import { renderTimeline } from './timeline.ts';
import { valueTree } from './tree.ts';

export interface Panel {
  readonly id: string;
  readonly title: string;
  readonly icon: string;
  readonly badge?: string;
  readonly badgeClass?: string;
  readonly empty: boolean;
  render(): Child;
}

// BUILT_IN_PANELS of the core (the client imports no code): another collector is a custom panel.
const BUILT_IN = new Set([
  'request',
  'performance',
  'cpu',
  'exception',
  'logs',
  'db',
  'httpClient',
  'dump',
  'config',
  'migrations',
  'routing',
  'security',
  'cache',
  'messages',
  'realtime',
  'mails',
  'notifier',
  'validation',
  'serializer',
  'translation',
  'workflow',
  'views',
  'graphql',
  'llm',
  'events',
]);

/** The panels of a profile, in the order of the Symfony profiler, then the custom ones. */
/**
 * The panels of a profile. One read from a file (`imported`) has no server behind it: it offers
 * neither Explain nor Replay.
 */
export function panelsOf(profile: Profile, imported = false): Panel[] {
  const canExplain = CAN_EXPLAIN && !imported;
  const canReplay = CAN_REPLAY && !imported;
  const collectors = profile.collectors;
  const request = collectors['request'] as RequestCollector | undefined;
  const performance = collectors['performance'] as PerformanceCollector | undefined;
  const exception = collectors['exception'] as ExceptionCollector | undefined;
  const logs = collectors['logs'] as LogsCollector | undefined;
  const db = collectors['db'] as DbCollector | undefined;
  const httpClient = collectors['httpClient'] as HttpClientCollector | undefined;
  const dump = collectors['dump'] as DumpCollector | undefined;
  const config = collectors['config'] as ConfigCollector | undefined;
  const routing = collectors['routing'] as RoutingCollector | undefined;
  const security = collectors['security'] as SecurityCollector | undefined;
  const cache = collectors['cache'] as CacheCollector | undefined;
  const messages = collectors['messages'] as MessagesCollector | undefined;
  const mails = collectors['mails'] as MailsCollector | undefined;
  const validation = collectors['validation'] as ValidationCollector | undefined;
  const views = collectors['views'] as ViewsCollector | undefined;
  const graphql = collectors['graphql'] as GraphqlCollector | undefined;
  const events = collectors['events'] as EventsCollector | undefined;
  const llm = collectors['llm'] as LlmCollector | undefined;
  const notifier = collectors['notifier'] as NotifierCollector | undefined;
  const realtime = collectors['realtime'] as RealtimeCollector | undefined;
  const serializer = collectors['serializer'] as SerializerCollector | undefined;
  const translation = collectors['translation'] as TranslationCollector | undefined;
  const workflow = collectors['workflow'] as WorkflowCollector | undefined;
  const migrations = collectors['migrations'] as MigrationsCollector | undefined;
  const cpu = collectors['cpu'] as CpuCollector | undefined;
  // The lifecycle of the request: the middlewares, hooks and guards of the framework, in order.
  const lifecycle = profile.spans
    .filter((span) => span.category === 'middleware')
    .sort((a, b) => a.start - b.start);
  const counts = profile.summary.counts;
  const errors = exception?.errors ?? [];
  const entries = logs?.entries ?? [];
  const dbAlert = profile.alerts.some((alert) =>
    ['n+1', 'duplicate-query', 'slow-query'].includes(alert.code),
  );

  const panels: Panel[] = [
    {
      id: 'request',
      title: profile.type === 'request' ? 'Request / Response' : 'Details',
      icon: 'request',
      empty: request === undefined,
      render: () =>
        request === undefined
          ? none('No request data in this profile.')
          : requestPanel(request, profile.token, canReplay),
    },
    {
      id: 'performance',
      title: 'Performance',
      icon: 'performance',
      badge: duration(profile.durationMs),
      empty: profile.spans.length === 0,
      render: () => renderTimeline(profile, performance),
    },
    // Only for the requests that asked for it (the X-Apiprofiler-Cpu header, a replay with it).
    ...(cpu === undefined
      ? []
      : [
          {
            id: 'cpu',
            title: 'CPU',
            icon: 'cpu',
            ...(cpu.unavailable === undefined
              ? { badge: duration(cpu.durationMs) }
              : { badge: '–', badgeClass: 'count-warn' }),
            empty: false,
            render: () => cpuPanel(cpu),
          },
        ]),
    {
      id: 'exception',
      title: 'Exception',
      icon: 'exception',
      ...(errors.length === 0 ? {} : { badge: String(errors.length), badgeClass: 'count-error' }),
      empty: errors.length === 0,
      render: () =>
        errors.length === 0
          ? none('No exception.')
          : errors.map((error) => exceptionCard(profile, error, error.source)),
    },
    {
      id: 'logs',
      title: 'Logs',
      icon: 'logs',
      ...(entries.length === 0
        ? {}
        : {
            badge: String(entries.length),
            ...(counts.logErrors > 0
              ? { badgeClass: 'count-error' }
              : counts.logWarnings > 0
                ? { badgeClass: 'count-warn' }
                : {}),
          }),
      empty: entries.length === 0,
      render: () =>
        logs === undefined || entries.length === 0 ? none('No log.') : logsPanel(logs),
    },
    {
      id: 'db',
      title: 'Database',
      icon: 'db',
      ...(counts.queries === 0
        ? {}
        : { badge: String(counts.queries), ...(dbAlert ? { badgeClass: 'count-warn' } : {}) }),
      empty: counts.queries === 0,
      render: () =>
        db === undefined || db.queries.length === 0
          ? none('No query.')
          : dbPanel(profile, db, canExplain),
    },
    {
      id: 'http-client',
      title: 'HTTP Client',
      icon: 'http',
      ...(counts.httpCalls === 0 ? {} : { badge: String(counts.httpCalls) }),
      empty: counts.httpCalls === 0,
      render: () =>
        httpClient === undefined || httpClient.calls.length === 0
          ? none('No outgoing call.')
          : httpPanel(httpClient),
    },
    // Written only when they have something: an application without a cache store, a broker,
    // e-mails or templates does not see their panels.
    ...(cache === undefined
      ? []
      : [
          {
            id: 'cache',
            title: 'Cache',
            icon: 'cache',
            badge: String(cache.calls.length + (cache.dropped ?? 0)),
            ...(cache.calls.some((call) => call.error !== undefined)
              ? { badgeClass: 'count-error' }
              : {}),
            empty: false,
            render: () => cachePanel(cache),
          },
        ]),
    ...(messages === undefined
      ? []
      : [
          {
            id: 'messages',
            title: 'Messages',
            icon: 'messages',
            badge: String(messages.messages.length + (messages.dropped ?? 0)),
            ...(messages.messages.some((message) => message.error !== undefined)
              ? { badgeClass: 'count-error' }
              : {}),
            empty: false,
            render: () => messagesPanel(messages),
          },
        ]),
    ...(mails === undefined
      ? []
      : [
          {
            id: 'mails',
            title: 'E-mails',
            icon: 'mail',
            badge: String(mails.mails.length + (mails.dropped ?? 0)),
            ...(mails.mails.some((mail) => mail.error !== undefined)
              ? { badgeClass: 'count-error' }
              : {}),
            empty: false,
            render: () => mailsPanel(profile, mails),
          },
        ]),
    ...(validation === undefined
      ? []
      : [
          {
            id: 'validation',
            title: 'Validation',
            icon: 'validation',
            badge: String(validation.failures.reduce((sum, item) => sum + item.errors.length, 0)),
            badgeClass: 'count-warn',
            empty: false,
            render: () => validationPanel(validation),
          },
        ]),
    ...(views === undefined
      ? []
      : [
          {
            id: 'views',
            title: 'Views',
            icon: 'views',
            badge: String(views.renders.length + (views.dropped ?? 0)),
            ...(views.renders.some((render) => render.error !== undefined)
              ? { badgeClass: 'count-error' }
              : {}),
            empty: false,
            render: () => viewsPanel(views),
          },
        ]),
    ...(graphql === undefined
      ? []
      : [
          {
            id: 'graphql',
            title: 'GraphQL',
            icon: 'graphql',
            badge: String(graphql.operations.length),
            ...(profile.alerts.some((alert) => alert.code === 'resolver-loop')
              ? { badgeClass: 'count-warn' }
              : graphql.operations.some((operation) => operation.errors.length > 0)
                ? { badgeClass: 'count-error' }
                : {}),
            empty: false,
            render: () => graphqlPanel(profile, graphql),
          },
        ]),
    ...(migrations === undefined
      ? []
      : [
          {
            id: 'migrations',
            title: 'Migrations',
            icon: 'migrations',
            ...(migrations.sources.some((source) => source.pending.length > 0)
              ? {
                  badge: String(
                    migrations.sources.reduce((sum, source) => sum + source.pending.length, 0),
                  ),
                  badgeClass: 'count-warn',
                }
              : {}),
            empty: false,
            render: () =>
              migrations.sources.map((source) =>
                section(
                  `${source.tool} · ${source.directory}`,
                  keyValues([
                    ['Applied', String(source.applied)],
                    [
                      'Last applied',
                      source.lastApplied === undefined ? '–' : h('code', {}, source.lastApplied),
                    ],
                    [
                      'Pending',
                      source.pending.length === 0
                        ? h('span', { class: 'tag tag-ok' }, 'none')
                        : h(
                            'span',
                            {},
                            source.pending.map((name) =>
                              h('span', { class: 'tag tag-error' }, name),
                            ),
                          ),
                    ],
                    ['Read', clock(source.checkedAt)],
                  ]),
                  source.error === undefined ? null : h('p', { class: 'error-text' }, source.error),
                ),
              ),
          },
        ]),
    ...(workflow === undefined
      ? []
      : [
          {
            id: 'workflow',
            title: 'Workflow',
            icon: 'workflow',
            badge: String(workflow.transitions.length + (workflow.dropped ?? 0)),
            empty: false,
            render: () => [
              dropped(workflow.dropped, 'transition'),
              dataTable(
                ['Time', 'Machine', 'Event', 'From', 'To'],
                workflow.transitions.map((transition) =>
                  h(
                    'tr',
                    {},
                    h('td', {}, at(transition.start)),
                    h('td', {}, h('b', {}, transition.machine)),
                    h('td', {}, chip(transition.event, 'Copy the event')),
                    h(
                      'td',
                      {},
                      transition.from === undefined
                        ? h('span', { class: 'tag' }, 'start')
                        : h('code', {}, transition.from),
                    ),
                    h('td', {}, h('code', {}, transition.to)),
                  ),
                ),
              ),
            ],
          },
        ]),
    ...(translation === undefined
      ? []
      : [
          {
            id: 'translation',
            title: 'Translation',
            icon: 'translation',
            badge: String(translation.messages.length),
            ...(translation.messages.some((message) => message.status === 'missing')
              ? { badgeClass: 'count-warn' }
              : {}),
            empty: false,
            render: () => translationPanel(translation),
          },
        ]),
    ...(serializer === undefined
      ? []
      : [
          {
            id: 'serializer',
            title: 'Serializer',
            icon: 'serializer',
            badge: bytes(
              serializer.serializations.reduce((sum, item) => sum + (item.bytes ?? 0), 0),
            ),
            empty: false,
            render: () =>
              dataTable(
                ['Time', 'Serializer', 'Schema', 'Value', 'Size', 'Duration'],
                serializer.serializations.map((item) =>
                  h(
                    'tr',
                    {},
                    h('td', {}, at(item.start)),
                    h('td', {}, h('code', {}, item.serializer)),
                    h('td', {}, item.schema ?? '–'),
                    h('td', {}, item.shape ?? '–'),
                    h('td', { class: 'num' }, item.bytes === undefined ? '–' : bytes(item.bytes)),
                    h('td', { class: 'num' }, duration(item.durationMs)),
                  ),
                ),
              ),
          },
        ]),
    ...(realtime === undefined
      ? []
      : [
          {
            id: 'realtime',
            title: 'Realtime',
            icon: 'realtime',
            badge: String(realtime.events.length + (realtime.dropped ?? 0)),
            ...(realtime.events.some((event) => event.error !== undefined)
              ? { badgeClass: 'count-error' }
              : {}),
            empty: false,
            render: () => realtimePanel(realtime),
          },
        ]),
    ...(notifier === undefined
      ? []
      : [
          {
            id: 'notifier',
            title: 'Notifications',
            icon: 'bell',
            badge: String(notifier.notifications.length),
            ...(notifier.notifications.some(
              (item) => item.error !== undefined || (item.status ?? 0) >= 400,
            )
              ? { badgeClass: 'count-error' }
              : {}),
            empty: false,
            render: () => notifierPanel(notifier),
          },
        ]),
    ...(llm === undefined
      ? []
      : [
          {
            id: 'llm',
            title: 'LLM calls',
            icon: 'llm',
            badge: String(llm.calls.length + (llm.dropped ?? 0)),
            ...(llm.calls.some((call) => call.error !== undefined)
              ? { badgeClass: 'count-error' }
              : profile.alerts.some((alert) => alert.code.startsWith('llm-'))
                ? { badgeClass: 'count-warn' }
                : {}),
            empty: false,
            render: () => llmPanel(profile, llm),
          },
        ]),
    ...(events === undefined && lifecycle.length === 0
      ? []
      : [
          {
            id: 'events',
            title: 'Events',
            icon: 'events',
            badge: String(lifecycle.length + (events?.events.length ?? 0)),
            empty: false,
            render: () => eventsPanel(lifecycle, events),
          },
        ]),
    {
      id: 'debug',
      title: 'Debug',
      icon: 'debug',
      ...(counts.dumps === 0 ? {} : { badge: String(counts.dumps) }),
      empty: counts.dumps === 0,
      render: () =>
        dump === undefined || dump.dumps.length === 0
          ? none('No dump. Call dump(value) from @apiprofiler/node to see a value here.')
          : dump.dumps.map((entry) =>
              h(
                'article',
                { class: 'card' },
                h(
                  'div',
                  { class: 'card-head' },
                  h('b', {}, entry.label ?? 'dump'),
                  at(entry.start),
                  origin(entry.origin),
                  h('span', { class: 'spacer' }),
                  copyButton(() => JSON.stringify(plainValue(entry.value), null, 2), {
                    label: 'Copy as JSON',
                  }),
                ),
                h('div', { class: 'card-body' }, valueTree(entry.value)),
              ),
            ),
    },
    {
      id: 'security',
      title: 'Security',
      icon: 'user',
      ...(security === undefined ? {} : securityBadge(security)),
      empty: security === undefined,
      render: () =>
        security === undefined
          ? none(
              'No user: the request was anonymous, or the user is not on request.user (see the getUser option).',
            )
          : securityPanel(security),
    },
    {
      id: 'routing',
      title: 'Routing',
      icon: 'routing',
      ...(routing === undefined ? {} : { badge: String(routing.routes.length) }),
      empty: routing === undefined,
      render: () =>
        routing === undefined
          ? none(
              'The adapter of this application does not read its route table (Hono), or there is none.',
            )
          : routingPanel(routing),
    },
    {
      id: 'config',
      title: 'Configuration',
      icon: 'config',
      empty: config === undefined,
      render: () =>
        config === undefined
          ? none('The configuration was not collected yet when this profile was written.')
          : configPanel(profile, config),
    },
  ];

  for (const [name, value] of Object.entries(collectors)) {
    if (BUILT_IN.has(name)) continue;
    const custom = value as CustomCollector;
    const items = custom.entries ?? [];
    const badge = custom.summary?.count ?? items.length;
    const raised = profile.alerts.some((alert) => alert.code.startsWith(`${name}/`));
    panels.push({
      id: `custom-${name}`,
      title: custom.title ?? name,
      icon: custom.icon ?? 'custom',
      ...(items.length === 0 ? {} : { badge: String(badge) }),
      ...(raised ? { badgeClass: 'count-warn' } : {}),
      empty: items.length === 0,
      render: () =>
        custom.panel === undefined || custom.panel.length === 0
          ? codeBlock({
              title: 'JSON',
              variants: [{ label: 'JSON', code: JSON.stringify(value, null, 2), language: 'json' }],
            })
          : [
              dropped(custom.dropped, 'entry', 'entries'),
              custom.panel.map((part) => customSection(part, items)),
            ],
    });
  }
  return panels;
}

const LANGUAGES = new Set<string>(['sql', 'json', 'shell', 'js', 'text']);

/** A section of a custom panel, drawn from its description and the collector's entries. */
function customSection(part: PanelSection, entries: readonly unknown[]): Child {
  const records = entries.map((entry) =>
    typeof entry === 'object' && entry !== null && !Array.isArray(entry)
      ? (entry as Record<string, unknown>)
      : { value: entry },
  );
  const titled = (content: Child): Child =>
    part.title === undefined ? content : section(part.title, content);
  switch (part.type) {
    case 'table':
      return titled(
        dataTable(
          part.columns.map((column) => column.label ?? column.key),
          records.map((record) =>
            h(
              'tr',
              {},
              part.columns.map((column) =>
                h(
                  'td',
                  column.format === 'number' ||
                    column.format === 'duration' ||
                    column.format === 'bytes'
                    ? { class: 'num' }
                    : {},
                  cell(record[column.key], column.format),
                ),
              ),
            ),
          ),
        ),
      );
    case 'keyValue': {
      const last = records.at(-1) ?? {};
      return titled(
        keyValues((part.keys ?? Object.keys(last)).map((key) => [key, cell(last[key], 'text')])),
      );
    }
    case 'code':
      return records.map((record) =>
        codeBlock({
          title: part.title ?? part.key,
          variants: [
            {
              label: part.language ?? 'Text',
              code:
                typeof record[part.key] === 'string'
                  ? (record[part.key] as string)
                  : JSON.stringify(record[part.key], null, 2),
              language: LANGUAGES.has(part.language ?? '') ? (part.language as Language) : 'text',
            },
          ],
        }),
      );
    case 'json':
      return codeBlock({
        title: part.title ?? 'JSON',
        variants: [{ label: 'JSON', code: JSON.stringify(entries, null, 2), language: 'json' }],
      });
    case 'timeline': {
      const startKey = part.start ?? 'start';
      const durationKey = part.duration ?? 'durationMs';
      const bars = records.map((record) => ({
        label: cell(record[part.label], 'text'),
        start: Number(record[startKey]) || 0,
        duration: Number(record[durationKey]) || 0,
      }));
      const end = Math.max(1, ...bars.map((bar) => bar.start + bar.duration));
      return titled(
        h(
          'div',
          { class: 'custom-timeline' },
          bars.map((bar) => {
            const fill = h('span', { class: 'custom-bar' });
            fill.style.setProperty('--left', `${(bar.start / end) * 100}%`);
            fill.style.setProperty('--width', `${Math.max(0.5, (bar.duration / end) * 100)}%`);
            return h(
              'div',
              { class: 'custom-row' },
              h('span', { class: 'custom-label' }, bar.label),
              h('span', { class: 'custom-track' }, fill),
              h('span', { class: 'num muted' }, duration(bar.duration)),
            );
          }),
        ),
      );
    }
    default:
      return null;
  }
}

function cell(value: unknown, format: PanelColumn['format']): Child {
  if (value === undefined || value === null) return '–';
  if (format === 'duration' && typeof value === 'number') return duration(value);
  if (format === 'bytes' && typeof value === 'number') return bytes(value);
  if (format === 'number' && typeof value === 'number') return value.toLocaleString('en');
  if (format === 'code')
    return h('code', {}, typeof value === 'string' ? value : JSON.stringify(value));
  if (format === 'json' || typeof value === 'object') return h('code', {}, JSON.stringify(value));
  return String(value);
}

/**
 * Sends the request again, then links to the new profile and to the comparison of the two; with
 * the CPU sampled, to the CPU panel of the new profile.
 */
function replayButtons(token: string): HTMLElement {
  const outcome = h('span', { class: 'replay-outcome' });
  const buttons: HTMLButtonElement[] = [];
  const replay = async (cpu: boolean): Promise<void> => {
    for (const button of buttons) button.disabled = true;
    replaceChildren(outcome, 'Sending…');
    try {
      const replayed = await replayProfile(token, cpu);
      replaceChildren(
        outcome,
        h('span', { class: statusClass(replayed.status) }, String(replayed.status)),
        ` in ${duration(replayed.durationMs)}`,
        replayed.leftOut.length === 0 ? '' : ` (sent without ${replayed.leftOut.join(', ')})`,
        replayed.token === undefined
          ? ''
          : [
              ' · ',
              h(
                'a',
                { href: `${BASE}/${replayed.token}${cpu ? '#cpu' : ''}` },
                cpu ? 'its CPU profile' : 'its profile',
              ),
              ' · ',
              h(
                'a',
                { href: `${BASE}/compare?base=${token}&head=${replayed.token}` },
                'compare with this one',
              ),
            ],
      );
    } catch (error) {
      replaceChildren(
        outcome,
        h('span', { class: 'error-text' }, error instanceof Error ? error.message : String(error)),
      );
    } finally {
      for (const button of buttons) button.disabled = false;
    }
  };
  buttons.push(
    h(
      'button',
      {
        type: 'button',
        class: 'ghost',
        title: 'Send this request again, without its cookies and authorization',
        onclick: () => replay(false),
      },
      icon('replay', 14),
      'Replay',
    ) as HTMLButtonElement,
    h(
      'button',
      {
        type: 'button',
        class: 'ghost',
        title: 'Send it again and sample the CPU while the application runs it',
        onclick: () => replay(true),
      },
      icon('cpu', 14),
      'Replay with CPU profile',
    ) as HTMLButtonElement,
  );
  return h('p', { class: 'replay' }, ...buttons, outcome);
}

function requestPanel(request: RequestCollector, token: string, canReplay: boolean): Child {
  const response = request.response;
  return [
    section(
      'Replay this request',
      canReplay ? replayButtons(token) : null,
      codeBlock({
        title: 'Shell',
        variants: [
          { label: 'cURL', code: curlOf(request), language: 'shell' },
          { label: 'fetch()', code: fetchOf(request), language: 'js' },
          { label: 'HTTPie', code: httpieOf(request), language: 'shell' },
        ],
      }),
      h(
        'p',
        { class: 'hint' },
        'Redacted values stay redacted: the copy never holds a secret the profile did not keep.',
      ),
    ),
    section(
      'Request',
      keyValues([
        ['Method', request.method],
        ['URL', chip(request.url, 'Copy the URL')],
        ['Route', request.route ?? '–'],
        ['Handler', request.handler ?? '–'],
        ['Client', request.ip ?? '–'],
        ['HTTP version', request.httpVersion ?? '–'],
      ]),
    ),
    request.params === undefined || Object.keys(request.params).length === 0
      ? null
      : section('Route parameters', keyValues(Object.entries(request.params), true)),
    Object.keys(request.query).length === 0
      ? null
      : section(
          'Query string',
          keyValues(
            Object.entries(request.query).map(([key, value]) => [
              key,
              typeof value === 'string' ? value : JSON.stringify(value),
            ]),
            true,
          ),
        ),
    section('Request headers', headerTable(request.headers)),
    request.cookies.length === 0
      ? null
      : section(
          'Cookies',
          h(
            'p',
            {},
            request.cookies.join(', '),
            h('span', { class: 'muted' }, ' (values are never stored)'),
          ),
        ),
    request.session === undefined
      ? null
      : section(
          'Session',
          request.session.keys.length === 0
            ? none('The session holds no value.')
            : h('div', { class: 'card-body' }, valueTree(request.session.data)),
          h('p', { class: 'muted' }, 'As the request left it; its id is never stored.'),
        ),
    request.body === undefined ? null : section('Request body', body(request.body)),
    response === undefined
      ? section('Response', none('The response was not seen.'))
      : [
          section(
            'Response',
            keyValues([
              [
                'Status',
                h(
                  'span',
                  { class: statusClass(response.status) },
                  `${response.status} ${response.statusMessage ?? ''}`.trim(),
                ),
              ],
              ...(response.aborted === true
                ? ([['Aborted', 'The client went away before the end of the response.']] as [
                    string,
                    Child,
                  ][])
                : []),
            ]),
          ),
          section('Response headers', headerTable(response.headers)),
          response.body === undefined ? null : section('Response body', body(response.body)),
        ],
  ];
}

function body(captured: CapturedBody): Child {
  const facts = `${captured.contentType ?? 'no content type'} · ${bytes(captured.size)}${captured.truncated ? ' · truncated' : ''}`;
  if (captured.omitted === 'binary')
    return [h('p', { class: 'muted' }, facts), none('Binary body: not kept.')];
  if (captured.omitted === 'disabled')
    return [h('p', { class: 'muted' }, facts), none('Body capture is off.')];
  if (captured.omitted === 'unparsable')
    return [
      h('p', { class: 'muted' }, facts),
      none('The body could not be parsed, so its sensitive keys could not be redacted: not kept.'),
    ];
  const text = bodyText(captured);
  if (text === undefined) return h('p', { class: 'muted' }, facts);
  const json =
    captured.value !== undefined && !(captured.contentType ?? '').includes('x-www-form-urlencoded');
  return codeBlock({
    title: json ? `JSON · ${bytes(captured.size)}` : facts,
    variants: [{ label: 'Body', code: text, language: json ? 'json' : 'text' }],
  });
}

function exceptionCard(profile: Profile, error: ExceptionDetails, source?: string): HTMLElement {
  const snippet = error.snippet;
  const frame = error.frames.find((candidate) => candidate.app);
  return h(
    'article',
    { class: 'card exception' },
    h(
      'div',
      { class: 'card-head' },
      h('span', {}, h('b', { class: 'error-text' }, error.name), ': ', error.message),
      source === undefined ? null : h('span', { class: 'tag' }, source),
      error.code === undefined ? null : h('span', { class: 'tag' }, error.code),
      h('span', { class: 'spacer' }),
      copyButton(() => stackText(error), { label: 'Copy stack' }),
      source === undefined
        ? null
        : copyButton(() => agentMarkdown(profile, error), {
            label: 'Copy for my agent',
            copiedLabel: 'Copied as Markdown',
            className: 'dark',
          }),
    ),
    h(
      'div',
      { class: 'card-body' },
      snippet === undefined
        ? null
        : codeBlock({
            title: languageOf(snippet.file),
            origin: origin({
              file: snippet.file,
              line: snippet.line,
              ...(frame?.column === undefined ? {} : { column: frame.column }),
            }),
            variants: [{ label: 'Code', code: snippet.lines.join('\n'), language: 'js' }],
            lines: { first: snippet.firstLine, current: snippet.line },
            wrappable: false,
          }),
      h(
        'ol',
        { class: 'frames' },
        error.frames.map((item) =>
          h(
            'li',
            { class: item.app ? 'frame app' : 'frame' },
            h('code', { class: 'fn' }, item.function ?? '<anonymous>'),
            ' ',
            origin(item),
          ),
        ),
      ),
      error.cause === undefined
        ? null
        : h(
            'div',
            { class: 'cause' },
            h('p', { class: 'muted' }, 'Caused by'),
            exceptionCard(profile, error.cause),
          ),
    ),
  );
}

function logsPanel(logs: LogsCollector): Child {
  const levels = [...new Set(logs.entries.map((entry) => entry.level))];
  const list = h('div', { class: 'log-list' });
  let level: string | undefined;
  const visible = (): LogEntry[] =>
    logs.entries.filter((entry) => level === undefined || entry.level === level);
  const draw = (): void => replaceChildren(list, visible().map(logLine));
  const buttons = [undefined, ...levels].map((value) => {
    const count = logs.entries.filter(
      (entry) => value === undefined || entry.level === value,
    ).length;
    const button = h(
      'button',
      { type: 'button', 'aria-pressed': String(value === undefined) },
      `${value === undefined ? 'All' : value} ${count}`,
    );
    button.addEventListener('click', () => {
      level = value;
      for (const other of buttons) other.setAttribute('aria-pressed', String(other === button));
      draw();
    });
    return button;
  });
  draw();
  return [
    h(
      'div',
      { class: 'toolbar' },
      h('div', { class: 'segmented', role: 'group', 'aria-label': 'Levels' }, buttons),
      h('span', { class: 'spacer' }),
      copyButton(() => logsText(visible()), {
        label: 'Copy logs',
        copiedLabel: 'Copied',
        announcement: 'The visible log lines were copied',
      }),
    ),
    logs.dropped === undefined
      ? null
      : h('p', { class: 'warn-text' }, `${plural(logs.dropped, 'entry', 'entries')} left out.`),
    list,
  ];
}

function logLine(entry: LogEntry): HTMLElement {
  const text = `${entry.code === undefined ? '' : `${entry.code}: `}${entry.message}`;
  return h(
    'div',
    { class: `log-line level-${entry.level}` },
    at(entry.start),
    h('span', { class: `level level-${entry.level}` }, entry.level),
    h('span', { class: 'log-source' }, entry.source),
    h(
      'div',
      { class: 'log-message' },
      h('pre', {}, h('code', {}, text)),
      entry.context?.map((value) => valueTree(value)),
    ),
    copyButton(() => text, { label: 'Copy this line', iconOnly: true, className: 'reveal' }),
  );
}

interface QueryRow {
  readonly queries: readonly QueryRecord[];
  readonly alerts: readonly string[];
}

function dbPanel(profile: Profile, db: DbCollector, canExplain: boolean): Child {
  // The queries of an N+1 fold into one row; the others keep theirs, in order.
  const grouped = new Map<number, number[]>();
  for (const alert of profile.alerts) {
    if (alert.code !== 'n+1') continue;
    const ids = (alert.evidence['queryIds'] as number[] | undefined) ?? [];
    const first = ids[0];
    if (first !== undefined) grouped.set(first, ids);
  }
  const inGroup = new Set([...grouped.values()].flat());
  const flagged = new Map<number, string[]>();
  for (const alert of profile.alerts) {
    const ids =
      (alert.evidence['queryIds'] as number[] | undefined) ??
      (typeof alert.evidence['queryId'] === 'number' ? [alert.evidence['queryId']] : []);
    for (const id of ids) flagged.set(id, [...(flagged.get(id) ?? []), alert.code]);
  }
  const rows: QueryRow[] = [];
  for (const query of db.queries) {
    const group = grouped.get(query.id);
    if (group !== undefined) {
      rows.push({
        queries: db.queries.filter((candidate) => group.includes(candidate.id)),
        alerts: ['n+1'],
      });
    } else if (!inGroup.has(query.id)) {
      rows.push({ queries: [query], alerts: flagged.get(query.id) ?? [] });
    }
  }
  const total = db.queries.reduce((sum, query) => sum + query.durationMs, 0);
  const duplicates = profile.alerts.filter((alert) => alert.code === 'duplicate-query').length;
  return [
    h(
      'div',
      { class: 'kpis' },
      kpi(String(profile.summary.counts.queries), 'Queries'),
      kpi(duration(total), 'Query time'),
      kpi(String(grouped.size), 'N+1 groups', grouped.size > 0 ? 'warn' : ''),
      kpi(String(duplicates), 'Duplicates', duplicates > 0 ? 'warn' : ''),
    ),
    db.dropped === undefined
      ? null
      : h('p', { class: 'warn-text' }, `${plural(db.dropped, 'query', 'queries')} left out.`),
    h(
      'div',
      { class: 'table-box' },
      h(
        'table',
        { class: 'data queries' },
        h(
          'thead',
          {},
          h(
            'tr',
            {},
            h('th', { class: 'col-id' }, '#'),
            h('th', { class: 'col-time' }, 'Time'),
            h('th', {}, 'Query'),
          ),
        ),
        h(
          'tbody',
          {},
          rows.map((row) => queryRow(profile.token, row, canExplain)),
        ),
      ),
    ),
    h(
      'p',
      { class: 'hint' },
      'Copy with values writes the parameters into the query, ready for a SQL console. Redacted values stay redacted.',
    ),
  ];
}

/** The databases the explain route reads: the node package's EXPLAINED_SYSTEMS. */
const EXPLAINED = new Set(['postgresql', 'mysql', 'sqlite']);

function queryRow(token: string, row: QueryRow, canExplain: boolean): HTMLElement {
  const [first] = row.queries;
  if (first === undefined) return h('tr');
  const last = row.queries[row.queries.length - 1] ?? first;
  const group = row.queries.length > 1;
  const time = row.queries.reduce((sum, query) => sum + query.durationMs, 0);
  const actions: Node[] = [];
  const plan = h('div', { class: 'plan' });
  if (canExplain && EXPLAINED.has(first.system)) {
    actions.push(
      h(
        'button',
        {
          type: 'button',
          class: 'ghost',
          title: 'EXPLAIN, without running the query',
          onclick: async (event: Event) => {
            const button = event.currentTarget as HTMLButtonElement;
            button.disabled = true;
            try {
              const text = await explainQuery(token, first.id);
              replaceChildren(
                plan,
                codeBlock({
                  title: 'Plan · EXPLAIN',
                  variants: [{ label: 'Plan', code: text, language: 'text' }],
                  copyLabel: 'Copy plan',
                }),
              );
            } catch (error) {
              replaceChildren(
                plan,
                h(
                  'p',
                  { class: 'error-text' },
                  error instanceof Error ? error.message : String(error),
                ),
              );
            } finally {
              button.disabled = false;
            }
          },
        },
        'Explain',
      ),
    );
  }
  if (first.params !== undefined && first.params.length > 0) {
    actions.push(
      copyButton(
        () =>
          group
            ? row.queries
                .map((query) => `${runnableSql(query.statement, query.params ?? [])};`)
                .join('\n')
            : runnableSql(first.statement, first.params ?? []),
        {
          label: group ? `Copy with values (${row.queries.length})` : 'Copy with values',
        },
      ),
    );
  }
  return h(
    'tr',
    { class: row.alerts.includes('n+1') ? 'is-flagged' : undefined },
    h('td', { class: 'col-id' }, group ? `${first.id}–${last.id}` : String(first.id)),
    h(
      'td',
      { class: 'col-time' },
      duration(time),
      group
        ? h('div', { class: 'muted small' }, `${row.queries.length} runs`)
        : h('div', { class: 'muted small' }, `+${duration(first.start)}`),
    ),
    h(
      'td',
      {},
      row.alerts.includes('n+1')
        ? h(
            'div',
            { class: 'group-title' },
            h('span', { class: 'alert-badge alert-nplus1' }, 'N+1'),
            `Same query, ${row.queries.length} times`,
            first.origin === undefined ? null : [' from ', origin(first.origin)],
          )
        : null,
      codeBlock({
        title: `SQL · ${first.system}`,
        origin: group ? undefined : origin(first.origin),
        variants: [
          { label: 'Raw', code: first.statement, language: 'sql' },
          { label: 'Formatted', code: formatSql(first.statement), language: 'sql' },
        ],
        actions,
        copyLabel: 'Copy query',
      }),
      h(
        'div',
        { class: 'query-meta' },
        row.alerts
          .filter((code) => code !== 'n+1')
          .map((code) => h('span', { class: `alert-badge alert-${code}` }, code)),
        group ? null : paramsOf(first),
        first.rows === undefined || group
          ? null
          : h('span', { class: 'muted' }, plural(first.rows, 'row')),
        first.error === undefined ? null : h('span', { class: 'error-text' }, first.error),
      ),
      plan,
      group
        ? h(
            'details',
            { class: 'runs' },
            h('summary', {}, `Show the ${row.queries.length} runs`),
            h(
              'table',
              { class: 'runs-table' },
              h(
                'tbody',
                {},
                row.queries.map((query) =>
                  h(
                    'tr',
                    {},
                    h('td', { class: 'muted' }, `#${query.id}`),
                    h('td', {}, at(query.start)),
                    h('td', {}, duration(query.durationMs)),
                    h('td', {}, paramsOf(query)),
                    h(
                      'td',
                      {},
                      query.error === undefined
                        ? null
                        : h('span', { class: 'error-text' }, query.error),
                    ),
                  ),
                ),
              ),
            ),
          )
        : null,
    ),
  );
}

function paramsOf(query: QueryRecord): Child {
  if (query.params === undefined || query.params.length === 0) return null;
  return h(
    'span',
    { class: 'params' },
    query.params.map((value, index) => h('code', {}, `$${index + 1} = ${JSON.stringify(value)}`)),
  );
}

function kpi(value: string, label: string, tone = ''): HTMLElement {
  return h(
    'div',
    { class: `kpi ${tone}` },
    h('div', { class: 'kpi-value' }, value),
    h('div', { class: 'kpi-label' }, label),
  );
}

function dataTable(columns: readonly string[], rows: readonly HTMLElement[]): HTMLElement {
  return h(
    'div',
    { class: 'table-box' },
    h(
      'table',
      { class: 'data' },
      h(
        'thead',
        {},
        h(
          'tr',
          {},
          columns.map((column) => h('th', {}, column)),
        ),
      ),
      h('tbody', {}, rows),
    ),
  );
}

function dropped(count: number | undefined, one: string, many?: string): Child {
  return count === undefined
    ? null
    : h('p', { class: 'warn-text' }, `${plural(count, one, many)} left out.`);
}

function httpPanel(httpClient: HttpClientCollector): Child {
  return dataTable(
    ['Time', 'Method', 'URL', 'Status', 'Duration', 'Profile'],
    httpClient.calls.map((call) =>
      h(
        'tr',
        {},
        h('td', {}, at(call.start)),
        h('td', { class: 'method' }, call.method),
        h('td', {}, chip(call.url, 'Copy the URL')),
        h(
          'td',
          {},
          call.error === undefined
            ? h('span', { class: statusClass(call.status) }, call.status ?? '–')
            : h('span', { class: 'error-text' }, call.error),
        ),
        h('td', { class: 'num' }, duration(call.durationMs)),
        h(
          'td',
          {},
          call.profileToken === undefined
            ? ''
            : h('a', { href: `${BASE}/${call.profileToken}` }, call.profileToken),
        ),
      ),
    ),
  );
}

function cachePanel(cache: CacheCollector): Child {
  const total = cache.calls.reduce((sum, call) => sum + call.durationMs, 0);
  const errors = cache.calls.filter((call) => call.error !== undefined).length;
  const reads = cache.calls.filter((call) => call.hit !== undefined);
  const hits = reads.filter((call) => call.hit === true).length;
  return [
    h(
      'div',
      { class: 'kpis' },
      kpi(String(cache.calls.length), 'Calls'),
      kpi(reads.length === 0 ? '–' : `${hits} / ${reads.length}`, 'Hits / reads'),
      kpi(duration(total), 'Time'),
      kpi(String(errors), 'Errors', errors > 0 ? 'warn' : ''),
    ),
    dropped(cache.dropped, 'call'),
    dataTable(
      ['Time', 'Store', 'Command', 'Result', 'Duration'],
      cache.calls.map((call) =>
        h(
          'tr',
          {},
          h('td', {}, at(call.start)),
          h('td', {}, h('span', { class: 'tag' }, call.system)),
          h(
            'td',
            {},
            chip(call.statement ?? call.operation, 'Copy the command'),
            ' ',
            origin(call.origin),
            call.error === undefined ? null : h('div', { class: 'error-text' }, call.error),
          ),
          h(
            'td',
            {},
            call.hit === undefined
              ? '–'
              : h('span', { class: call.hit ? 'tag tag-ok' : 'tag' }, call.hit ? 'hit' : 'miss'),
          ),
          h('td', { class: 'num' }, duration(call.durationMs)),
        ),
      ),
    ),
    h('p', { class: 'hint' }, 'The values a command writes are not kept, only its keys.'),
  ];
}

function messagesPanel(messages: MessagesCollector): Child {
  return [
    dropped(messages.dropped, 'message'),
    dataTable(
      ['Time', 'Broker', 'Operation', 'Destination', 'Duration'],
      messages.messages.map((message) =>
        h(
          'tr',
          {},
          h('td', {}, at(message.start)),
          h('td', {}, h('span', { class: 'tag' }, message.system)),
          h('td', {}, message.operation),
          h(
            'td',
            {},
            message.destination === undefined
              ? '–'
              : chip(message.destination, 'Copy the destination'),
            message.error === undefined ? null : h('div', { class: 'error-text' }, message.error),
          ),
          h('td', { class: 'num' }, duration(message.durationMs)),
        ),
      ),
    ),
  ];
}

function mailsPanel(profile: Profile, mails: MailsCollector): Child {
  return [
    dropped(mails.dropped, 'e-mail'),
    mails.mails.map((mail, index) => mailCard(profile, mail, index)),
  ];
}

function mailCard(profile: Profile, mail: MailRecord, index: number): HTMLElement {
  const subject = mail.subject ?? '(no subject)';
  const addresses = (list: readonly string[]): string =>
    list.length === 0 ? '–' : list.join(', ');
  const variants = [
    ...(mail.html === undefined
      ? []
      : [{ label: 'HTML', code: mail.html, language: 'text' as const }]),
    ...(mail.text === undefined
      ? []
      : [{ label: 'Text', code: mail.text, language: 'text' as const }]),
  ];
  return h(
    'article',
    { class: 'card mail' },
    h(
      'div',
      { class: 'card-head' },
      h('b', {}, subject),
      at(mail.start),
      h('span', { class: 'muted' }, duration(mail.durationMs)),
      mail.error === undefined ? null : h('span', { class: 'error-text' }, mail.error),
    ),
    h(
      'div',
      { class: 'card-body' },
      keyValues(
        [
          ['From', mail.from ?? '–'],
          ['To', addresses(mail.to)],
          ...(mail.cc.length === 0 ? [] : [['Cc', addresses(mail.cc)] as const]),
          ...(mail.bcc.length === 0 ? [] : [['Bcc', addresses(mail.bcc)] as const]),
          ...(mail.messageId === undefined ? [] : [['Message-ID', mail.messageId] as const]),
        ],
        true,
      ),
      mail.attachments.length === 0
        ? null
        : h(
            'div',
            { class: 'attachments' },
            mail.attachments.map((attachment) =>
              h(
                'span',
                { class: 'tag' },
                attachment.contentType === undefined
                  ? attachment.filename
                  : `${attachment.filename} · ${attachment.contentType}`,
              ),
            ),
          ),
      // The HTML comes from its own address, under a CSP without scripts and a sandbox.
      mail.html === undefined
        ? null
        : h('iframe', {
            class: 'mail-frame',
            src: `${BASE}/api/profiles/${profile.token}/mails/${index}`,
            sandbox: '',
            referrerpolicy: 'no-referrer',
            loading: 'lazy',
            title: `Preview of ${subject}`,
          }),
      variants.length === 0
        ? null
        : codeBlock({ title: 'Message', variants, copyLabel: 'Copy the body' }),
    ),
  );
}

function validationPanel(validation: ValidationCollector): Child {
  return validation.failures.map((failure) =>
    h(
      'article',
      { class: 'card' },
      h(
        'div',
        { class: 'card-head' },
        h('b', {}, `Refused by ${failure.source}`),
        failure.location === undefined ? null : h('span', { class: 'tag' }, failure.location),
        at(failure.start),
      ),
      dataTable(
        ['Path', 'Message', 'Rule'],
        failure.errors.map((error) =>
          h(
            'tr',
            {},
            h('td', {}, error.path === undefined ? '–' : h('code', {}, error.path)),
            h('td', {}, error.message),
            h('td', {}, error.keyword ?? '–'),
          ),
        ),
      ),
    ),
  );
}

function eventsPanel(lifecycle: readonly SpanRecord[], events: EventsCollector | undefined): Child {
  return [
    lifecycle.length === 0
      ? null
      : section(
          'Lifecycle',
          dataTable(
            ['Time', 'Step', 'Duration'],
            lifecycle.map((span) =>
              h(
                'tr',
                {},
                h('td', {}, at(span.start)),
                h(
                  'td',
                  {},
                  h('code', {}, span.name),
                  span.status === 'error' ? h('div', { class: 'error-text' }, 'failed') : null,
                ),
                h('td', { class: 'num' }, duration(span.duration)),
              ),
            ),
          ),
        ),
    events === undefined
      ? section(
          'Application events',
          none(
            'Call watchEvents(emitter) from @apiprofiler/node where an emitter is created to see its events here.',
          ),
        )
      : section(
          'Application events',
          dropped(events.dropped, 'event'),
          dataTable(
            ['Time', 'Emitter', 'Event', 'Listeners', 'Duration'],
            events.events.map((event) =>
              h(
                'tr',
                {},
                h('td', {}, at(event.start)),
                h('td', {}, h('span', { class: 'tag' }, event.emitter)),
                h('td', {}, h('code', {}, event.event), ' ', origin(event.origin)),
                h(
                  'td',
                  { class: 'num' },
                  event.listeners === 0
                    ? h('span', { class: 'warn-text', title: 'Nobody listens to this event' }, '0')
                    : String(event.listeners),
                ),
                h('td', { class: 'num' }, duration(event.durationMs)),
              ),
            ),
          ),
        ),
  ];
}

function graphqlPanel(profile: Profile, graphql: GraphqlCollector): Child {
  const loops = new Set(
    profile.alerts
      .filter((alert) => alert.code === 'resolver-loop')
      .map((alert) => String(alert.evidence['field'])),
  );
  const fields = new Map<
    string,
    { calls: number; totalMs: number; maxMs: number; returnType?: string; errors: number }
  >();
  for (const resolver of graphql.resolvers) {
    const entry = fields.get(resolver.field) ?? { calls: 0, totalMs: 0, maxMs: 0, errors: 0 };
    entry.calls++;
    entry.totalMs += resolver.durationMs;
    entry.maxMs = Math.max(entry.maxMs, resolver.durationMs);
    if (resolver.returnType !== undefined) entry.returnType = resolver.returnType;
    if (resolver.error !== undefined) entry.errors++;
    fields.set(resolver.field, entry);
  }
  const rows = [...fields].sort(([, a], [, b]) => b.totalMs - a.totalMs);
  return [
    h(
      'div',
      { class: 'kpis' },
      kpi(String(graphql.operations.length), 'Operations'),
      kpi(String(graphql.resolvers.length), 'Resolver runs'),
      kpi(String(loops.size), 'Loops', loops.size > 0 ? 'warn' : ''),
    ),
    dropped(graphql.dropped, 'entry', 'entries'),
    graphql.operations.map((operation) =>
      h(
        'article',
        { class: 'card' },
        h(
          'div',
          { class: 'card-head' },
          h('span', { class: 'tag' }, operation.type),
          h('b', {}, operation.name ?? '(anonymous)'),
          at(operation.start),
          h('span', { class: 'muted' }, duration(operation.durationMs)),
        ),
        h(
          'div',
          { class: 'card-body' },
          operation.errors.map((message) => h('div', { class: 'error-text' }, message)),
          operation.document === undefined
            ? null
            : codeBlock({
                title: 'GraphQL',
                variants: [{ label: 'GraphQL', code: operation.document, language: 'text' }],
              }),
        ),
      ),
    ),
    rows.length === 0
      ? null
      : section(
          'Resolvers',
          dataTable(
            ['Field', 'Returns', 'Runs', 'Total', 'Slowest'],
            rows.map(([field, entry]) =>
              h(
                'tr',
                {},
                h(
                  'td',
                  {},
                  h('code', {}, field),
                  loops.has(field)
                    ? h('span', { class: 'alert-badge alert-resolver-loop' }, 'loop')
                    : null,
                  entry.errors === 0
                    ? null
                    : h('div', { class: 'error-text' }, plural(entry.errors, 'error')),
                ),
                h('td', {}, entry.returnType ?? '–'),
                h('td', { class: 'num' }, String(entry.calls)),
                h('td', { class: 'num' }, duration(entry.totalMs)),
                h('td', { class: 'num' }, duration(entry.maxMs)),
              ),
            ),
          ),
        ),
    h(
      'p',
      { class: 'hint' },
      'Default resolvers, which read a property, are left out; string values of the documents are masked.',
    ),
  ];
}

function llmPanel(profile: Profile, llm: LlmCollector): Child {
  const calls = llm.calls;
  const total = (pick: (call: LlmCall) => number | undefined): number =>
    calls.reduce((sum, call) => sum + (pick(call) ?? 0), 0);
  const cached = total((call) => call.cacheReadTokens);
  const tokens = (value: number | undefined): string =>
    value === undefined ? '–' : value.toLocaleString('en');
  return [
    h(
      'div',
      { class: 'kpis' },
      kpi(String(calls.length), 'Calls'),
      kpi(tokens(total((call) => call.inputTokens)), 'Input tokens'),
      kpi(tokens(total((call) => call.outputTokens)), 'Output tokens'),
      cached === 0 ? null : kpi(tokens(cached), 'Read from cache'),
      kpi(duration(total((call) => call.durationMs)), 'Time'),
    ),
    dropped(llm.dropped, 'call'),
    dataTable(
      ['Time', 'Model', 'Operation', 'Tokens in', 'Tokens out', 'First chunk', 'Duration', 'Stop'],
      calls.map((call) =>
        h(
          'tr',
          {},
          h('td', {}, at(call.start)),
          h(
            'td',
            {},
            chip(call.model ?? call.responseModel ?? call.provider, 'Copy the model'),
            h('span', { class: 'tag' }, call.provider),
            call.responseModel === undefined
              ? null
              : h('div', { class: 'muted' }, `answered by ${call.responseModel}`),
            call.error === undefined ? null : h('div', { class: 'error-text' }, call.error),
          ),
          h(
            'td',
            {},
            call.operation,
            call.stream ? h('span', { class: 'tag' }, 'stream') : null,
            (call.toolCalls ?? []).map((name) => h('span', { class: 'tag' }, `tool ${name}`)),
          ),
          h(
            'td',
            { class: 'num' },
            tokens(call.inputTokens),
            call.cacheReadTokens === undefined
              ? null
              : h('div', { class: 'muted' }, `${tokens(call.cacheReadTokens)} cached`),
          ),
          h(
            'td',
            { class: 'num' },
            tokens(call.outputTokens),
            call.reasoningTokens === undefined
              ? null
              : h('div', { class: 'muted' }, `${tokens(call.reasoningTokens)} reasoning`),
          ),
          h(
            'td',
            { class: 'num' },
            call.firstChunkMs === undefined ? '–' : duration(call.firstChunkMs),
          ),
          h('td', { class: 'num' }, duration(call.durationMs)),
          h(
            'td',
            {},
            call.finishReason ?? (call.status === undefined ? '–' : `HTTP ${call.status}`),
          ),
        ),
      ),
    ),
    calls
      .filter((call) => call.request !== undefined || call.answer !== undefined)
      .map((call) =>
        h(
          'details',
          { class: 'card' },
          h(
            'summary',
            { class: 'card-head' },
            h('b', {}, call.model ?? call.provider),
            h('span', { class: 'muted' }, call.operation),
            at(call.start),
            h('span', { class: 'spacer' }),
            call.request === undefined
              ? null
              : copyButton(() => JSON.stringify(plainValue(call.request as never), null, 2), {
                  label: 'Copy the request',
                }),
          ),
          h(
            'div',
            { class: 'card-body' },
            call.request === undefined
              ? null
              : section('Request', h('div', {}, valueTree(call.request))),
            call.answer === undefined
              ? null
              : codeBlock({
                  title: call.truncated === true ? 'Answer (cut)' : 'Answer',
                  variants: [{ label: 'Text', code: call.answer, language: 'text' }],
                }),
          ),
        ),
      ),
    h(
      'p',
      { class: 'hint' },
      'Calls seen through fetch, whatever the SDK; a stream counts its tokens only when the provider sends them (OpenAI: stream_options.include_usage). Prompts and answers are kept like bodies, masked.',
    ),
  ];
}

function translationPanel(translation: TranslationCollector): Child {
  const count = (status: string): number =>
    translation.messages.filter((message) => message.status === status).length;
  return [
    h(
      'div',
      { class: 'kpis' },
      kpi(translation.locale ?? '–', 'Locale'),
      kpi(String(count('found')), 'Found'),
      kpi(String(count('fallback')), 'Fallback'),
      kpi(String(count('missing')), 'Missing', count('missing') > 0 ? 'warn' : ''),
    ),
    dropped(translation.dropped, 'key'),
    dataTable(
      ['Status', 'Locale', 'Namespace', 'Key', 'Used'],
      translation.messages.map((message) =>
        h(
          'tr',
          {},
          h(
            'td',
            {},
            h(
              'span',
              {
                class:
                  message.status === 'missing'
                    ? 'tag tag-error'
                    : message.status === 'found'
                      ? 'tag tag-ok'
                      : 'tag',
              },
              message.status === 'fallback'
                ? `fallback to ${message.usedLocale ?? '?'}`
                : message.status,
            ),
          ),
          h('td', {}, message.locale ?? '–'),
          h('td', {}, message.namespace ?? '–'),
          h('td', {}, chip(message.key, 'Copy the key')),
          h('td', { class: 'num' }, `${message.count}×`),
        ),
      ),
    ),
  ];
}

function realtimePanel(realtime: RealtimeCollector): Child {
  const received = realtime.events.filter((event) => event.direction === 'in').length;
  return [
    h(
      'div',
      { class: 'kpis' },
      kpi(String(received), 'Received'),
      kpi(String(realtime.events.length - received), 'Sent'),
    ),
    dropped(realtime.dropped, 'message'),
    dataTable(
      ['Time', 'Direction', 'Event', 'Namespace', 'Rooms', 'Duration'],
      realtime.events.map((event) =>
        h(
          'tr',
          {},
          h('td', {}, at(event.start)),
          h(
            'td',
            {},
            h(
              'span',
              { class: event.direction === 'in' ? 'tag tag-ok' : 'tag' },
              event.direction === 'in' ? 'received' : 'sent',
            ),
          ),
          h(
            'td',
            {},
            chip(event.event, 'Copy the event name'),
            event.error === undefined ? null : h('div', { class: 'error-text' }, event.error),
          ),
          h('td', {}, event.namespace ?? '–'),
          h(
            'td',
            {},
            (event.rooms ?? []).length === 0
              ? '–'
              : (event.rooms ?? []).map((room) => h('span', { class: 'tag' }, room)),
          ),
          h('td', { class: 'num' }, duration(event.durationMs)),
        ),
      ),
    ),
    h(
      'p',
      { class: 'hint' },
      'Socket.IO: an event received opens a profile of its own, with what its handler did; the messages it sends are listed here.',
    ),
  ];
}

function notifierPanel(notifier: NotifierCollector): Child {
  return [
    dataTable(
      ['Time', 'Channel', 'Provider', 'Call', 'Status', 'Duration'],
      notifier.notifications.map((item) =>
        h(
          'tr',
          {},
          h('td', {}, at(item.start)),
          h('td', {}, h('span', { class: 'tag' }, item.channel)),
          h('td', {}, item.provider),
          h(
            'td',
            {},
            h('code', {}, `${item.method} ${item.url}`),
            item.error === undefined ? null : h('div', { class: 'error-text' }, item.error),
          ),
          h(
            'td',
            {},
            item.status === undefined
              ? '–'
              : h('span', { class: statusClass(item.status) }, String(item.status)),
          ),
          h('td', { class: 'num' }, duration(item.durationMs)),
        ),
      ),
    ),
    h(
      'p',
      { class: 'hint' },
      'Outgoing calls to the API of a provider of SMS, chat, push or e-mail (Twilio, Slack, Discord, Telegram, Firebase, Resend, SendGrid…); each is in the HTTP client panel too.',
    ),
  ];
}

function viewsPanel(views: ViewsCollector): Child {
  const total = views.renders.reduce((sum, render) => sum + (render.durationMs ?? 0), 0);
  return [
    h(
      'div',
      { class: 'kpis' },
      kpi(String(views.renders.length), 'Templates'),
      kpi(duration(total), 'Rendering time'),
    ),
    dropped(views.dropped, 'template'),
    dataTable(
      ['Time', 'Template', 'Data', 'Duration'],
      views.renders.map((render) =>
        h(
          'tr',
          {},
          h('td', {}, at(render.start)),
          h(
            'td',
            {},
            chip(render.template, 'Copy the template name'),
            render.error === undefined ? null : h('div', { class: 'error-text' }, render.error),
          ),
          h(
            'td',
            {},
            render.keys.length === 0
              ? '–'
              : render.keys.map((key) => h('span', { class: 'tag' }, key)),
          ),
          h(
            'td',
            { class: 'num' },
            render.durationMs === undefined ? '–' : duration(render.durationMs),
          ),
        ),
      ),
    ),
    h(
      'p',
      { class: 'hint' },
      'The names of the data given to each template; the values are not kept.',
    ),
  ];
}

/** The user's name, or the guard that refused an anonymous request. */
function securityBadge(security: SecurityCollector): { badge?: string; badgeClass?: string } {
  const refused = security.guards?.find((guard) => guard.decision !== 'granted');
  return {
    ...(security.label === undefined
      ? refused === undefined
        ? {}
        : { badge: refused.decision === 'denied' ? 'denied' : 'refused' }
      : { badge: security.label }),
    ...(refused === undefined ? {} : { badgeClass: 'count-error' }),
  };
}

function securityPanel(security: SecurityCollector): Child {
  const guards = security.guards ?? [];
  return [
    section(
      'User',
      keyValues([
        ['User', security.label ?? 'anonymous'],
        [
          'Roles',
          security.roles.length === 0
            ? '–'
            : h(
                'span',
                {},
                security.roles.map((role) => h('span', { class: 'tag' }, role)),
              ),
        ],
        ...(security.strategies === undefined
          ? []
          : ([
              [
                'Authentication',
                h(
                  'span',
                  {},
                  security.strategies.map((name) => h('span', { class: 'tag' }, name)),
                ),
              ],
            ] as const)),
      ]),
    ),
    guards.length === 0
      ? null
      : section(
          'Guards',
          dropped(security.dropped, 'guard'),
          dataTable(
            ['Time', 'Guard', 'Decision', 'Duration'],
            guards.map((guard) =>
              h(
                'tr',
                {},
                h('td', {}, at(guard.start)),
                h(
                  'td',
                  {},
                  chip(guard.name, 'Copy the guard name'),
                  guard.error === undefined ? null : h('div', { class: 'error-text' }, guard.error),
                ),
                h(
                  'td',
                  {},
                  h(
                    'span',
                    { class: guard.decision === 'granted' ? 'tag tag-ok' : 'tag tag-error' },
                    guard.decision === 'error' ? 'threw' : guard.decision,
                  ),
                ),
                h('td', { class: 'num' }, duration(guard.durationMs)),
              ),
            ),
          ),
          h(
            'p',
            { class: 'hint' },
            'In the order they ran: a guard that denies or throws stops the request, and the guards after it do not run.',
          ),
        ),
    security.user === undefined
      ? null
      : section('Object', h('div', { class: 'card-body' }, valueTree(security.user))),
  ];
}

function routingPanel(routing: RoutingCollector): Child {
  const rows = h('tbody');
  const filter = h('input', {
    type: 'search',
    placeholder: 'Filter routes…',
    'aria-label': 'Filter routes',
    class: 'filter-input',
  });
  const draw = (): void => {
    const text = filter.value.trim().toLowerCase();
    const matching = routing.routes.filter(
      (route) =>
        text === '' ||
        `${route.method} ${route.path} ${route.handler}`.toLowerCase().includes(text),
    );
    replaceChildren(
      rows,
      matching.map((route) =>
        h(
          'tr',
          { class: route.path === routing.route ? 'is-matched' : undefined },
          h('td', { class: 'method' }, route.method),
          h('td', {}, h('code', {}, route.path)),
          h('td', {}, h('code', {}, route.handler)),
          h(
            'td',
            { class: 'kv-copy' },
            copyButton(() => route.path, {
              label: `Copy ${route.path}`,
              iconOnly: true,
              className: 'reveal',
            }),
          ),
        ),
      ),
    );
  };
  filter.addEventListener('input', draw);
  draw();
  return [
    routing.route === undefined
      ? null
      : section(
          'Matched route',
          keyValues(
            [
              ['Route', routing.route],
              ['Handler', routing.handler ?? '–'],
              ...Object.entries(routing.params ?? {}).map(
                ([name, value]) => [`:${name}`, value] as [string, Child],
              ),
            ],
            true,
          ),
        ),
    section(
      `Route table (${routing.routes.length})`,
      h(
        'div',
        { class: 'toolbar' },
        filter,
        h('span', { class: 'spacer' }),
        copyButton(
          () =>
            routing.routes
              .map((route) => `${route.method} ${route.path} ${route.handler}`)
              .join('\n'),
          { label: 'Copy the table' },
        ),
      ),
      h(
        'div',
        { class: 'table-box' },
        h(
          'table',
          { class: 'data routes' },
          h(
            'thead',
            {},
            h(
              'tr',
              {},
              ['Method', 'Path', 'Handler', ''].map((column) => h('th', {}, column)),
            ),
          ),
          rows,
        ),
      ),
    ),
  ];
}

function configPanel(profile: Profile, config: ConfigCollector): Child {
  const dependencies = Object.entries(config.dependencies);
  return [
    section(
      'Runtime',
      keyValues(
        [
          ['Application', profile.app.name],
          ['Process', String(profile.app.pid)],
          ['Node.js', config.runtime.node],
          ['V8', config.runtime.v8],
          ['Platform', `${config.runtime.platform} ${config.runtime.arch}`],
          [
            'Framework',
            config.framework === undefined
              ? '–'
              : `${config.framework.name} ${config.framework.version}`,
          ],
          ['Collection', config.mode.join(', ')],
          ['Working directory', config.cwd],
        ],
        true,
      ),
    ),
    section(
      'Launch',
      codeBlock({
        title: 'Command',
        variants: [
          {
            label: 'Command',
            code: ['node', ...config.execArgv, ...config.argv.slice(1)].join(' '),
            language: 'shell',
          },
        ],
      }),
    ),
    section(
      `Dependencies (${dependencies.length})`,
      h(
        'div',
        { class: 'toolbar' },
        h('span', { class: 'spacer' }),
        copyButton(() => dependencies.map(([name, version]) => `${name}@${version}`).join('\n'), {
          label: 'Copy the list',
        }),
      ),
      keyValues(dependencies),
    ),
    section(
      `Environment variables (${config.env.length})`,
      h(
        'div',
        { class: 'toolbar' },
        h('p', { class: 'hint' }, 'Names only: values are never stored.'),
        h('span', { class: 'spacer' }),
        copyButton(() => config.env.join('\n'), { label: 'Copy the names' }),
      ),
      h(
        'ul',
        { class: 'names' },
        config.env.map((name) => h('li', {}, name)),
      ),
    ),
  ];
}

function section(title: string, ...content: Child[]): HTMLElement {
  return h('section', { class: 'subsection' }, h('h3', {}, title), content);
}

/** A table of names and values; with `copyable`, each value copies from its row. */
function keyValues(entries: readonly (readonly [string, Child])[], copyable = false): HTMLElement {
  return h(
    'table',
    { class: 'kv' },
    h(
      'tbody',
      {},
      entries.map(([name, value]) =>
        h(
          'tr',
          {},
          h('th', {}, name),
          h('td', {}, value),
          h(
            'td',
            { class: 'kv-copy' },
            copyable && typeof value === 'string' && value !== '–'
              ? copyButton(() => value, {
                  label: `Copy ${name}`,
                  iconOnly: true,
                  className: 'reveal',
                })
              : null,
          ),
        ),
      ),
    ),
  );
}

function headerTable(headers: Headers): HTMLElement {
  return keyValues(
    Object.entries(headers).map(([name, value]) => [
      name,
      typeof value === 'string' ? value : value.join('\n'),
    ]),
    true,
  );
}

function languageOf(file: string): string {
  if (/\.m?tsx?$|\.cts$/.test(file)) return 'TypeScript';
  if (/\.m?jsx?$|\.cjs$/.test(file)) return 'JavaScript';
  return file.split('.').pop()?.toUpperCase() ?? 'Code';
}

function none(message: string): HTMLElement {
  return h('p', { class: 'none' }, message);
}

function at(start: number): HTMLElement {
  return h('span', { class: 'at' }, `+${duration(start)}`);
}

function origin(location: CodeLocation | undefined): Child {
  if (location === undefined) return null;
  const label = `${shortPath(location.file)}:${location.line}`;
  const link = editorLink(location.file, location.line, location.column);
  return link === undefined
    ? h('code', { class: 'origin', title: location.file }, label)
    : h('a', { href: link, class: 'origin', title: `Open ${location.file} in the editor` }, label);
}
