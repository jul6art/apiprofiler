import type { ProfileComparison, ProfileHeader } from '@apiprofiler/core';
import { BASE, compareProfiles, listProfiles, readHeader } from './api.ts';
import type { Child } from './dom.ts';
import { h, replaceChildren } from './dom.ts';
import { clock, duration, plural, statusClass } from './format.ts';
import { icon } from './icons.ts';
import { emptyState, frame } from './layout.ts';

/** The counts of the summaries worth comparing, with their labels; time is a duration. */
const COUNTS: readonly (readonly [string, string, boolean?])[] = [
  ['queries', 'Queries'],
  ['queryTimeMs', 'Query time', true],
  ['httpCalls', 'Outgoing calls'],
  ['httpCallTimeMs', 'Outgoing time', true],
  ['exceptions', 'Exceptions'],
  ['logErrors', 'Error logs'],
  ['logWarnings', 'Warnings'],
  ['cacheCalls', 'Cache calls'],
  ['messages', 'Messages sent'],
  ['mails', 'E-mails'],
  ['llmCalls', 'LLM calls'],
  ['llmTokens', 'LLM tokens'],
];

/**
 * Two profiles side by side, the head against the base: what a change of code did. Without a
 * base, the earlier profiles of the same route are offered.
 */
export async function renderCompare(root: HTMLElement, params: URLSearchParams): Promise<void> {
  const head = params.get('head') ?? '';
  const base = params.get('base') ?? '';
  const title = h('h1', {}, 'Compare');
  replaceChildren(root, frame({ title }, h('p', { class: 'loading' }, 'Loading…')));
  try {
    if (base === '') {
      replaceChildren(root, frame({ title }, await pickBase(head)));
      return;
    }
    replaceChildren(root, frame({ title }, view(await compareProfiles(base, head))));
  } catch (error) {
    replaceChildren(
      root,
      frame(
        { title },
        emptyState(
          error instanceof Error ? error.message : String(error),
          h('a', { href: `${BASE}/` }, 'Back to the profiles'),
        ),
      ),
    );
  }
}

/** The earlier profiles of the head's route, newest first, to compare it with. */
async function pickBase(head: string): Promise<Child> {
  const header = await readHeader(head);
  const { summary } = header;
  const query = new URLSearchParams({ limit: '30', before: head });
  if (summary.method !== undefined) query.set('method', summary.method);
  if (summary.url !== undefined) query.set('url', summary.url.split('?')[0] ?? summary.url);
  const candidates = (await listProfiles(query)).filter(
    (candidate) => candidate.summary.route === summary.route && candidate.type === header.type,
  );
  return [
    h('p', {}, 'Pick the profile to compare ', side(header, 'Head'), ' with:'),
    candidates.length === 0
      ? emptyState(
          'No earlier profile of this route.',
          'Call it again after a change of code, then compare the new profile with this one.',
        )
      : h(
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
                ['Status', 'Profiled', 'Duration', 'Queries', 'Token'].map((name) =>
                  h('th', {}, name),
                ),
              ),
            ),
            h(
              'tbody',
              {},
              candidates.map((candidate) => {
                const link = `${BASE}/compare?base=${candidate.token}&head=${head}`;
                return h(
                  'tr',
                  {
                    class: 'clickable',
                    onclick: () => {
                      location.href = link;
                    },
                  },
                  h(
                    'td',
                    {},
                    h(
                      'span',
                      { class: statusClass(candidate.summary.status) },
                      candidate.summary.status ?? '–',
                    ),
                  ),
                  h('td', {}, clock(candidate.startedAt)),
                  h('td', { class: 'num' }, duration(candidate.durationMs)),
                  h('td', { class: 'num' }, String(candidate.summary.counts.queries)),
                  h('td', {}, h('a', { href: link }, h('code', {}, candidate.token))),
                );
              }),
            ),
          ),
        ),
  ];
}

function side(header: ProfileHeader, label: string): HTMLElement {
  const { summary } = header;
  return h(
    'a',
    { class: 'compare-side', href: `${BASE}/${header.token}` },
    h('div', { class: 'side-label' }, label),
    h(
      'div',
      {},
      h('span', { class: statusClass(summary.status) }, summary.status ?? header.type),
      ' ',
      h('b', {}, summary.method ?? ''),
      ' ',
      summary.url ?? summary.name ?? '',
    ),
    h(
      'div',
      { class: 'muted' },
      `${clock(header.startedAt)} · ${duration(header.durationMs)} · `,
      h('code', {}, header.token),
    ),
  );
}

type Comparison = ProfileComparison & { base: ProfileHeader; head: ProfileHeader };

function view(comparison: Comparison): Child {
  const { durationMs } = comparison;
  const percent = durationMs.base === 0 ? 0 : (durationMs.change / durationMs.base) * 100;
  const rows = COUNTS.flatMap(([name, label, isTime]) => {
    const pair = comparison.counts[name];
    const before = pair?.base ?? 0;
    const after = pair?.head ?? 0;
    if (before === 0 && after === 0) return [];
    const show = (value: number): string =>
      isTime === true ? duration(value) : value.toLocaleString('en');
    return [
      h(
        'tr',
        {},
        h('td', {}, label),
        h('td', { class: 'num' }, show(before)),
        h('td', { class: 'num' }, show(after)),
        h('td', { class: 'num' }, change(after - before, show)),
      ),
    ];
  });
  return [
    h(
      'div',
      { class: 'compare-sides' },
      side(comparison.base, 'Base'),
      h('span', { class: 'compare-arrow' }, icon('compare', 20)),
      side(comparison.head, 'Head'),
    ),
    h(
      'div',
      { class: 'kpis' },
      h(
        'div',
        { class: 'kpi' },
        h(
          'div',
          { class: 'kpi-value' },
          `${duration(durationMs.base)} → ${duration(durationMs.head)}`,
        ),
        h(
          'div',
          { class: 'kpi-label' },
          'Duration ',
          change(
            durationMs.change,
            (value) => `${duration(value)}, ${Math.round(Math.abs(percent))} %`,
          ),
        ),
      ),
      comparison.status.base === comparison.status.head
        ? null
        : h(
            'div',
            { class: 'kpi' },
            h(
              'div',
              { class: 'kpi-value' },
              `${comparison.status.base ?? '–'} → ${comparison.status.head ?? '–'}`,
            ),
            h('div', { class: 'kpi-label' }, 'Status'),
          ),
    ),
    alerts(comparison),
    rows.length === 0
      ? null
      : section(
          'Figures',
          h(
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
                  ['', 'Base', 'Head', 'Change'].map((name) => h('th', {}, name)),
                ),
              ),
              h('tbody', {}, rows),
            ),
          ),
        ),
    list(
      'Queries added',
      comparison.queriesAdded.map((entry) => [entry.query, entry.count]),
    ),
    list(
      'Queries gone',
      comparison.queriesRemoved.map((entry) => [entry.query, entry.count]),
    ),
    list(
      'Outgoing calls added',
      comparison.callsAdded.map((entry) => [entry.call, entry.count]),
    ),
    list(
      'Outgoing calls gone',
      comparison.callsRemoved.map((entry) => [entry.call, entry.count]),
    ),
    list(
      'New exceptions',
      comparison.newExceptions.map((text) => [text, 1]),
    ),
    list(
      'New warnings and errors in the logs',
      comparison.newLogs.map((text) => [text, 1]),
    ),
    rows.length === 0 &&
    comparison.queriesAdded.length + comparison.queriesRemoved.length === 0 &&
    comparison.newExceptions.length + comparison.newLogs.length === 0
      ? h('p', { class: 'hint' }, 'Nothing else changed.')
      : null,
  ];
}

/** A change, green when it goes down (less time, fewer queries), red when it goes up. */
function change(value: number, show: (value: number) => string): HTMLElement {
  if (value === 0) return h('span', { class: 'muted' }, 'same');
  return h(
    'span',
    { class: value < 0 ? 'change-better' : 'change-worse' },
    `${value < 0 ? '−' : '+'}${show(Math.abs(value))}`,
  );
}

function alerts(comparison: Comparison): Child {
  if (comparison.alertsAdded.length + comparison.alertsRemoved.length === 0) return null;
  const badge = (code: string): HTMLElement =>
    h('span', { class: `alert-badge alert-${code.replace('+', 'plus')}` }, code);
  return h(
    'ul',
    { class: 'alerts' },
    comparison.alertsRemoved.length === 0
      ? null
      : h(
          'li',
          { class: 'alert' },
          h('span', { class: 'change-better' }, 'Gone: '),
          comparison.alertsRemoved.map(badge),
        ),
    comparison.alertsAdded.length === 0
      ? null
      : h(
          'li',
          { class: 'alert alert-warning' },
          h('span', { class: 'change-worse' }, 'New: '),
          comparison.alertsAdded.map(badge),
        ),
  );
}

function list(title: string, entries: readonly (readonly [string, number])[]): Child {
  if (entries.length === 0) return null;
  return section(
    title,
    h(
      'ul',
      { class: 'compare-list' },
      entries.map(([text, count]) =>
        h(
          'li',
          {},
          h('code', {}, text),
          count > 1 ? h('span', { class: 'tag' }, plural(count, 'time')) : null,
        ),
      ),
    ),
  );
}

function section(title: string, ...content: Child[]): HTMLElement {
  return h('section', { class: 'subsection' }, h('h3', {}, title), content);
}
