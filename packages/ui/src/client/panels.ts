import type {
  CapturedBody,
  CodeLocation,
  ConfigCollector,
  DbCollector,
  DumpCollector,
  ExceptionCollector,
  ExceptionDetails,
  Headers,
  HttpClientCollector,
  LogsCollector,
  PerformanceCollector,
  Profile,
  RequestCollector,
} from '@apiprofiler/core';
import { BASE } from './api.ts';
import type { Child } from './dom.ts';
import { h } from './dom.ts';
import { editorLink, shortPath } from './editor.ts';
import { bytes, duration, plural, statusClass } from './format.ts';
import { renderTimeline } from './timeline.ts';
import { jsonTree, valueTree } from './tree.ts';

export interface Panel {
  readonly id: string;
  readonly title: string;
  readonly badge?: string;
  readonly badgeClass?: string;
  readonly empty: boolean;
  render(): Child;
}

const BUILT_IN = new Set([
  'request',
  'performance',
  'exception',
  'logs',
  'db',
  'httpClient',
  'dump',
  'config',
]);

/** The panels of a profile, in the order of the Symfony profiler, then the custom ones. */
export function panelsOf(profile: Profile): Panel[] {
  const collectors = profile.collectors;
  const request = collectors['request'] as RequestCollector | undefined;
  const performance = collectors['performance'] as PerformanceCollector | undefined;
  const exception = collectors['exception'] as ExceptionCollector | undefined;
  const logs = collectors['logs'] as LogsCollector | undefined;
  const db = collectors['db'] as DbCollector | undefined;
  const httpClient = collectors['httpClient'] as HttpClientCollector | undefined;
  const dump = collectors['dump'] as DumpCollector | undefined;
  const config = collectors['config'] as ConfigCollector | undefined;
  const counts = profile.summary.counts;
  const errors = exception?.errors ?? [];

  const panels: Panel[] = [
    {
      id: 'request',
      title: profile.type === 'request' ? 'Request / Response' : 'Details',
      empty: request === undefined,
      render: () =>
        request === undefined ? none('No request data in this profile.') : requestPanel(request),
    },
    {
      id: 'performance',
      title: 'Performance',
      badge: duration(profile.durationMs),
      empty: profile.spans.length === 0,
      render: () => renderTimeline(profile, performance),
    },
    {
      id: 'exception',
      title: 'Exception',
      ...(errors.length === 0 ? {} : { badge: String(errors.length), badgeClass: 'count-error' }),
      empty: errors.length === 0,
      render: () =>
        errors.length === 0
          ? none('No exception.')
          : errors.map((error) => exceptionBlock(error, error.source)),
    },
    {
      id: 'logs',
      title: 'Logs',
      ...(logs === undefined || logs.entries.length === 0
        ? {}
        : {
            badge: String(logs.entries.length),
            ...(counts.logErrors > 0
              ? { badgeClass: 'count-error' }
              : counts.logWarnings > 0
                ? { badgeClass: 'count-warn' }
                : {}),
          }),
      empty: logs === undefined || logs.entries.length === 0,
      render: () =>
        logs === undefined || logs.entries.length === 0 ? none('No log.') : logsPanel(logs),
    },
    {
      id: 'db',
      title: 'Database',
      ...(counts.queries === 0
        ? {}
        : {
            badge: String(counts.queries),
            ...(profile.alerts.some((alert) =>
              ['n+1', 'duplicate-query', 'slow-query'].includes(alert.code),
            )
              ? { badgeClass: 'count-warn' }
              : {}),
          }),
      empty: counts.queries === 0,
      render: () =>
        db === undefined || db.queries.length === 0 ? none('No query.') : dbPanel(profile, db),
    },
    {
      id: 'http-client',
      title: 'HTTP Client',
      ...(counts.httpCalls === 0 ? {} : { badge: String(counts.httpCalls) }),
      empty: counts.httpCalls === 0,
      render: () =>
        httpClient === undefined || httpClient.calls.length === 0
          ? none('No outgoing call.')
          : httpPanel(httpClient),
    },
    {
      id: 'debug',
      title: 'Debug',
      ...(counts.dumps === 0 ? {} : { badge: String(counts.dumps) }),
      empty: counts.dumps === 0,
      render: () =>
        dump === undefined || dump.dumps.length === 0
          ? none('No dump. Call dump(value) from @apiprofiler/node to see a value here.')
          : dump.dumps.map((entry) =>
              h(
                'div',
                { class: 'card' },
                h(
                  'div',
                  { class: 'card-head' },
                  h('b', {}, entry.label ?? 'dump'),
                  ' ',
                  at(entry.start),
                  ' ',
                  origin(entry.origin),
                ),
                valueTree(entry.value),
              ),
            ),
    },
    {
      id: 'config',
      title: 'Configuration',
      empty: config === undefined,
      render: () =>
        config === undefined
          ? none('The configuration was not collected yet when this profile was written.')
          : configPanel(profile, config),
    },
  ];

  for (const [name, value] of Object.entries(collectors)) {
    if (BUILT_IN.has(name)) continue;
    const entries = (value as { entries?: unknown[] }).entries ?? [];
    panels.push({
      id: `custom-${name}`,
      title: name,
      ...(entries.length === 0 ? {} : { badge: String(entries.length) }),
      empty: entries.length === 0,
      render: () => jsonTree(value),
    });
  }
  return panels;
}

function requestPanel(request: RequestCollector): Child {
  const response = request.response;
  return [
    section(
      'Request',
      keyValues([
        ['Method', request.method],
        ['URL', request.url],
        ['Route', request.route ?? '–'],
        ['Handler', request.handler ?? '–'],
        ['Client', request.ip ?? '–'],
        ['HTTP version', request.httpVersion ?? '–'],
      ]),
    ),
    request.params === undefined || Object.keys(request.params).length === 0
      ? null
      : section('Route parameters', keyValues(Object.entries(request.params))),
    Object.keys(request.query).length === 0
      ? null
      : section('Query string', jsonTree(request.query)),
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
                  `${response.status} ${response.statusMessage ?? ''}`,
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
  const facts = h(
    'p',
    { class: 'muted' },
    captured.contentType ?? 'no content type',
    ' · ',
    bytes(captured.size),
    captured.truncated ? ' · truncated' : '',
  );
  if (captured.omitted === 'binary') return [facts, none('Binary body: not kept.')];
  if (captured.omitted === 'disabled') return [facts, none('Body capture is off.')];
  if (captured.omitted === 'unparsable')
    return [
      facts,
      none('The body could not be parsed, so its sensitive keys could not be redacted: not kept.'),
    ];
  if (captured.value !== undefined) return [facts, jsonTree(captured.value)];
  if (captured.text !== undefined) return [facts, h('pre', { class: 'code' }, captured.text)];
  return facts;
}

function exceptionBlock(error: ExceptionDetails, source?: string): HTMLElement {
  const snippet = error.snippet;
  return h(
    'div',
    { class: 'card exception' },
    h(
      'div',
      { class: 'card-head' },
      h('b', { class: 'error-text' }, error.name),
      ': ',
      error.message,
      source === undefined ? null : h('span', { class: 'tag' }, source),
      error.code === undefined ? null : h('span', { class: 'tag' }, error.code),
    ),
    snippet === undefined
      ? null
      : h(
          'div',
          { class: 'snippet' },
          h('div', { class: 'snippet-file' }, origin({ file: snippet.file, line: snippet.line })),
          h(
            'pre',
            { class: 'code' },
            snippet.lines.map((line, index) => {
              const number = snippet.firstLine + index;
              return h(
                'span',
                { class: number === snippet.line ? 'line current' : 'line' },
                h('span', { class: 'line-number' }, String(number)),
                line,
                '\n',
              );
            }),
          ),
        ),
    h(
      'ol',
      { class: 'frames' },
      error.frames.map((frame) =>
        h(
          'li',
          { class: frame.app ? 'frame app' : 'frame' },
          h('span', { class: 'fn' }, frame.function ?? '<anonymous>'),
          ' ',
          origin(frame),
        ),
      ),
    ),
    error.cause === undefined
      ? null
      : h(
          'div',
          { class: 'cause' },
          h('p', { class: 'muted' }, 'Caused by'),
          exceptionBlock(error.cause),
        ),
  );
}

function logsPanel(logs: LogsCollector): Child {
  return [
    logs.dropped === undefined
      ? null
      : h('p', { class: 'warn-text' }, `${plural(logs.dropped, 'entry')} left out.`),
    table(
      ['Time', 'Level', 'Source', 'Message'],
      logs.entries.map((entry) => [
        at(entry.start),
        h('span', { class: `level level-${entry.level}` }, entry.level),
        entry.source,
        h(
          'div',
          {},
          h(
            'pre',
            { class: 'message' },
            entry.code === undefined ? entry.message : `${entry.code}: ${entry.message}`,
          ),
          entry.context?.map((value) => valueTree(value)),
        ),
      ]),
    ),
  ];
}

function dbPanel(profile: Profile, db: DbCollector): Child {
  const flagged = new Map<number, string[]>();
  for (const alert of profile.alerts) {
    const ids =
      (alert.evidence['queryIds'] as number[] | undefined) ??
      (typeof alert.evidence['queryId'] === 'number' ? [alert.evidence['queryId']] : []);
    for (const id of ids) flagged.set(id, [...(flagged.get(id) ?? []), alert.code]);
  }
  const total = db.queries.reduce((sum, query) => sum + query.durationMs, 0);
  return [
    h(
      'p',
      { class: 'muted' },
      `${plural(db.queries.length, 'query', 'queries')} in ${duration(total)}`,
      db.dropped === undefined ? '' : `, ${db.dropped} more left out`,
    ),
    table(
      ['#', 'Time', 'Duration', 'Query', 'Origin'],
      db.queries.map((query) => [
        String(query.id),
        at(query.start),
        h(
          'span',
          { class: query.durationMs > 100 ? 'warn-text' : undefined },
          duration(query.durationMs),
        ),
        h(
          'div',
          {},
          h('pre', { class: 'sql' }, query.statement),
          query.params === undefined || query.params.length === 0
            ? null
            : h('div', { class: 'params' }, 'Parameters: ', compact(query.params)),
          query.error === undefined ? null : h('p', { class: 'error-text' }, query.error),
          (flagged.get(query.id) ?? []).map((code) =>
            h('span', { class: `alert-badge alert-${code.replace('+', 'plus')}` }, code),
          ),
          h('span', { class: 'tag' }, query.system),
        ),
        origin(query.origin),
      ]),
    ),
  ];
}

function httpPanel(httpClient: HttpClientCollector): Child {
  return table(
    ['Time', 'Method', 'URL', 'Status', 'Duration', 'Profile'],
    httpClient.calls.map((call) => [
      at(call.start),
      call.method,
      h('span', { class: 'url' }, call.url),
      call.error === undefined
        ? h('span', { class: statusClass(call.status) }, call.status ?? '–')
        : h('span', { class: 'error-text' }, call.error),
      duration(call.durationMs),
      call.profileToken === undefined
        ? ''
        : h('a', { href: `${BASE}/${call.profileToken}` }, call.profileToken),
    ]),
  );
}

function configPanel(profile: Profile, config: ConfigCollector): Child {
  return [
    section(
      'Runtime',
      keyValues([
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
      ]),
    ),
    section(
      'Launch',
      keyValues([
        ['Node options', config.execArgv.join(' ') || '–'],
        ['Command', config.argv.join(' ')],
      ]),
    ),
    section(
      `Dependencies (${Object.keys(config.dependencies).length})`,
      keyValues(Object.entries(config.dependencies)),
    ),
    section(
      `Environment variables (${config.env.length})`,
      h('p', { class: 'muted' }, 'Names only: values are never stored.'),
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

function keyValues(entries: readonly (readonly [string, Child])[]): HTMLElement {
  return h(
    'table',
    { class: 'kv' },
    h(
      'tbody',
      {},
      entries.map(([name, value]) => h('tr', {}, h('th', {}, name), h('td', {}, value))),
    ),
  );
}

function headerTable(headers: Headers): HTMLElement {
  return keyValues(
    Object.entries(headers).map(([name, value]) => [
      name,
      typeof value === 'string' ? value : value.join('\n'),
    ]),
  );
}

function table(columns: readonly string[], rows: readonly (readonly Child[])[]): HTMLElement {
  return h(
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
    h(
      'tbody',
      {},
      rows.map((cells) =>
        h(
          'tr',
          {},
          cells.map((cell) => h('td', {}, cell)),
        ),
      ),
    ),
  );
}

/** Short values inline, as JSON; long ones as a tree. */
function compact(value: unknown): Child {
  const text = JSON.stringify(value);
  return text !== undefined && text.length <= 160 ? h('code', {}, text) : jsonTree(value);
}

function none(message: string): HTMLElement {
  return h('p', { class: 'none' }, message);
}

function at(start: number): HTMLElement {
  return h('span', { class: 'at' }, `+${duration(start)}`);
}

function origin(location: CodeLocation | undefined): Child {
  if (location === undefined) return '';
  const label = `${shortPath(location.file)}:${location.line}`;
  const link = editorLink(location.file, location.line, location.column);
  return link === undefined
    ? h('code', { title: location.file }, label)
    : h('a', { href: link, class: 'origin', title: location.file }, label);
}
