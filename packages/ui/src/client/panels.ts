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
  LogEntry,
  LogsCollector,
  PerformanceCollector,
  Profile,
  QueryRecord,
  RequestCollector,
  RoutingCollector,
  SecurityCollector,
} from '@apiprofiler/core';
import { BASE } from './api.ts';
import { codeBlock } from './code.ts';
import { chip, copyButton } from './copy.ts';
import type { Child } from './dom.ts';
import { h, replaceChildren } from './dom.ts';
import { editorLink, shortPath } from './editor.ts';
import { bytes, duration, plural, statusClass } from './format.ts';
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

const BUILT_IN = new Set([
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
  const routing = collectors['routing'] as RoutingCollector | undefined;
  const security = collectors['security'] as SecurityCollector | undefined;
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
        request === undefined ? none('No request data in this profile.') : requestPanel(request),
    },
    {
      id: 'performance',
      title: 'Performance',
      icon: 'performance',
      badge: duration(profile.durationMs),
      empty: profile.spans.length === 0,
      render: () => renderTimeline(profile, performance),
    },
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
        db === undefined || db.queries.length === 0 ? none('No query.') : dbPanel(profile, db),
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
      ...(security === undefined ? {} : { badge: security.label }),
      empty: security === undefined,
      render: () =>
        security === undefined
          ? none(
              'No user: the request was anonymous, or the user is not on request.user (see the getUser option).',
            )
          : [
              section(
                'User',
                keyValues([
                  ['User', security.label],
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
                ]),
              ),
              section('Object', h('div', { class: 'card-body' }, valueTree(security.user))),
            ],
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
    const items = (value as { entries?: unknown[] }).entries ?? [];
    panels.push({
      id: `custom-${name}`,
      title: name,
      icon: 'custom',
      ...(items.length === 0 ? {} : { badge: String(items.length) }),
      empty: items.length === 0,
      render: () =>
        codeBlock({
          title: 'JSON',
          variants: [{ label: 'JSON', code: JSON.stringify(value, null, 2), language: 'json' }],
        }),
    });
  }
  return panels;
}

function requestPanel(request: RequestCollector): Child {
  const response = request.response;
  return [
    section(
      'Replay this request',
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

function dbPanel(profile: Profile, db: DbCollector): Child {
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
        h('tbody', {}, rows.map(queryRow)),
      ),
    ),
    h(
      'p',
      { class: 'hint' },
      'Copy with values writes the parameters into the query, ready for a SQL console. Redacted values stay redacted.',
    ),
  ];
}

function queryRow(row: QueryRow): HTMLElement {
  const [first] = row.queries;
  if (first === undefined) return h('tr');
  const last = row.queries[row.queries.length - 1] ?? first;
  const group = row.queries.length > 1;
  const time = row.queries.reduce((sum, query) => sum + query.durationMs, 0);
  const actions: Node[] = [];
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

function httpPanel(httpClient: HttpClientCollector): Child {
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
          ['Time', 'Method', 'URL', 'Status', 'Duration', 'Profile'].map((column) =>
            h('th', {}, column),
          ),
        ),
      ),
      h(
        'tbody',
        {},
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
      ),
    ),
  );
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
