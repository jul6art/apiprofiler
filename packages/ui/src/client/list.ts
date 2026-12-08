import type { ProfileHeader } from '@apiprofiler/core';
import { BASE, listProfiles } from './api.ts';
import type { Child } from './dom.ts';
import { h, replaceChildren } from './dom.ts';
import { ago, clock, duration, statusClass } from './format.ts';
import { emptyState, frame } from './layout.ts';

const REFRESH_MS = 2000;

interface Filter {
  readonly name: string;
  readonly label: string;
  readonly options: readonly (readonly [string, string])[];
}

// Segmented buttons rather than drop-down lists: every choice stays one click away.
const FILTERS: readonly Filter[] = [
  {
    name: 'type',
    label: 'Type',
    options: [
      ['', 'All'],
      ['request', 'Requests'],
      ['command', 'Commands'],
      ['job', 'Jobs'],
      ['schedule', 'Schedules'],
    ],
  },
  {
    name: 'method',
    label: 'Method',
    options: [
      ['', 'All'],
      ['GET', 'GET'],
      ['POST', 'POST'],
      ['PUT', 'PUT'],
      ['PATCH', 'PATCH'],
      ['DELETE', 'DELETE'],
    ],
  },
  {
    name: 'status',
    label: 'Status',
    options: [
      ['', 'All'],
      ['2xx', '2xx'],
      ['3xx', '3xx'],
      ['4xx', '4xx'],
      ['5xx', '5xx'],
    ],
  },
  {
    name: 'alert',
    label: 'Alerts',
    options: [
      ['', 'All'],
      ['any', 'With alerts'],
    ],
  },
];

/** The list of profiles, newest first, refreshed every two seconds while the tab is visible. */
export function renderList(root: HTMLElement): void {
  const params = new URLSearchParams(location.search);
  params.delete('before');
  const rows = h('tbody');
  const status = h('p', { class: 'list-status' });
  const urlInput = h('input', {
    type: 'search',
    placeholder: 'URL contains…',
    value: params.get('url') ?? '',
    'aria-label': 'URL contains',
  });
  const durationInput = h('input', {
    type: 'number',
    min: 0,
    placeholder: 'Min ms',
    value: params.get('minDurationMs') ?? '',
    'aria-label': 'Minimum duration in milliseconds',
  });

  let timer: number | undefined;
  let generation = 0;
  const refresh = async (): Promise<void> => {
    const current = ++generation;
    try {
      const profiles = await listProfiles(params);
      if (current !== generation) return;
      replaceChildren(rows, profiles.map(row));
      replaceChildren(
        status,
        profiles.length === 0
          ? emptyState(
              'No profile yet',
              'Send a request to the application: its profile appears here.',
            )
          : `${profiles.length} most recent profiles · updated ${clock(new Date().toISOString())}`,
      );
    } catch (error) {
      replaceChildren(
        status,
        h('span', { class: 'error-text' }, error instanceof Error ? error.message : String(error)),
      );
    }
  };
  const schedule = (): void => {
    window.clearTimeout(timer);
    timer = window.setTimeout(async () => {
      if (document.visibilityState === 'visible') await refresh();
      schedule();
    }, REFRESH_MS);
  };
  const apply = (): void => {
    history.replaceState(
      null,
      '',
      params.size === 0 ? `${BASE}/` : `${BASE}/?${params.toString()}`,
    );
    void refresh();
  };
  const setParam = (name: string, value: string): void => {
    if (value === '') params.delete(name);
    else params.set(name, value);
  };

  urlInput.addEventListener('input', () => {
    setParam('url', urlInput.value.trim());
    apply();
  });
  durationInput.addEventListener('input', () => {
    setParam('minDurationMs', durationInput.value.trim());
    apply();
  });

  const filters = FILTERS.map((filter) => {
    const group = h('div', { class: 'segmented', role: 'group', 'aria-label': filter.label });
    const buttons = filter.options.map(([value, label]) =>
      h(
        'button',
        { type: 'button', 'aria-pressed': String((params.get(filter.name) ?? '') === value) },
        label,
      ),
    );
    buttons.forEach((button, index) => {
      button.addEventListener('click', () => {
        setParam(filter.name, filter.options[index]?.[0] ?? '');
        for (const other of buttons) other.setAttribute('aria-pressed', String(other === button));
        apply();
      });
    });
    replaceChildren(group, buttons);
    return h('div', { class: 'filter' }, h('span', { class: 'filter-label' }, filter.label), group);
  });

  replaceChildren(
    root,
    frame(
      h(
        'div',
        { class: 'list-head' },
        h('h1', {}, 'Profiles'),
        h('div', { class: 'filters' }, filters, urlInput, durationInput),
      ),
      h(
        'table',
        { class: 'profiles' },
        h(
          'thead',
          {},
          h(
            'tr',
            {},
            [
              'Status',
              'Method',
              'URL',
              'Route',
              'Duration',
              'Queries',
              'Logs',
              'Alerts',
              'Time',
              'Token',
            ].map((title) => h('th', {}, title)),
          ),
        ),
        rows,
      ),
      status,
    ),
  );
  void refresh();
  schedule();
}

function row(profile: ProfileHeader): HTMLElement {
  const { summary } = profile;
  const link = `${BASE}/${profile.token}`;
  const counts = summary.counts;
  const label: Child =
    profile.type === 'request'
      ? (summary.url ?? '')
      : h('span', {}, h('span', { class: 'type-badge' }, profile.type), ' ', summary.name ?? '');
  const open = (): void => {
    location.href = link;
  };
  return h(
    'tr',
    { class: 'clickable', onclick: open },
    h('td', {}, h('span', { class: statusClass(summary.status) }, summary.status ?? '–')),
    h('td', { class: 'method' }, summary.method ?? ''),
    h(
      'td',
      { class: 'url' },
      h('a', { href: link }, label),
      profile.parentToken === null
        ? null
        : h('span', { class: 'sub', title: `Sub-profile of ${profile.parentToken}` }, '↳'),
    ),
    h('td', { class: 'route' }, summary.route ?? ''),
    h('td', { class: 'num' }, duration(profile.durationMs)),
    h(
      'td',
      { class: 'num' },
      counts.queries === 0 ? '' : `${counts.queries} · ${duration(counts.queryTimeMs)}`,
    ),
    h(
      'td',
      { class: 'num' },
      counts.logErrors > 0 ? h('span', { class: 'error-text' }, `${counts.logErrors} err`) : null,
      counts.logErrors > 0 && counts.logWarnings > 0 ? ' · ' : null,
      counts.logWarnings > 0
        ? h('span', { class: 'warn-text' }, `${counts.logWarnings} warn`)
        : null,
    ),
    h(
      'td',
      {},
      summary.alerts.map((code) =>
        h('span', { class: `alert-badge alert-${code.replace('+', 'plus')}` }, code),
      ),
    ),
    h('td', { class: 'time', title: profile.startedAt }, ago(profile.startedAt)),
    h('td', { class: 'token' }, h('a', { href: link }, profile.token)),
  );
}
