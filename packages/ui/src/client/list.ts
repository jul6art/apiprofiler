import type { Profile, ProfileHeader } from '@apiprofiler/core';
import { BASE, listProfiles } from './api.ts';
import { copyButton } from './copy.ts';
import type { Child } from './dom.ts';
import { h, replaceChildren } from './dom.ts';
import { ago, clock, duration, statusClass } from './format.ts';
import { icon } from './icons.ts';
import { emptyState, frame } from './layout.ts';
import { renderProfileFile } from './profile.ts';
import { installShortcuts } from './shortcuts.ts';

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
    name: 'period',
    label: 'Since',
    options: [
      ['', 'Any time'],
      ['5m', '5 min'],
      ['1h', '1 hour'],
      ['today', 'Today'],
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
/** Opens a profile file (one a profiler's Download gave): it is read here, sent nowhere. */
function openFile(root: HTMLElement): HTMLElement {
  const input = h('input', {
    type: 'file',
    accept: 'application/json,.json',
    class: 'visually-hidden',
    'aria-label': 'Open a profile file',
    onchange: async () => {
      const file = input.files?.[0];
      if (file === undefined) return;
      try {
        const profile = JSON.parse(await file.text()) as Profile;
        if (
          typeof profile !== 'object' ||
          profile === null ||
          typeof profile.token !== 'string' ||
          typeof profile.collectors !== 'object' ||
          !Array.isArray(profile.spans)
        )
          throw new Error('This file is not a profile of apiprofiler.');
        renderProfileFile(root, profile);
      } catch (error) {
        replaceChildren(
          root,
          frame(
            { title: h('h1', {}, file.name) },
            emptyState(
              error instanceof SyntaxError
                ? 'This file is not JSON: is it a profile of apiprofiler?'
                : error instanceof Error
                  ? error.message
                  : String(error),
              h('a', { href: `${BASE}/` }, 'Back to the profiles'),
            ),
          ),
        );
      }
    },
  }) as HTMLInputElement;
  return h(
    'label',
    { class: 'band-link open-file', title: 'Open a profile file, downloaded from a profiler' },
    icon('upload', 14),
    'Open a file',
    input,
  );
}

export function renderList(root: HTMLElement): void {
  const params = new URLSearchParams(location.search);
  params.delete('before');
  const rows = h('tbody');
  const status = h('p', { class: 'list-status' });
  const live = h(
    'span',
    { class: 'live' },
    h('span', { class: 'live-dot', 'aria-hidden': 'true' }),
    'Live',
  );
  const search = h('input', {
    type: 'search',
    placeholder: 'URL or token…',
    value: params.get('q') ?? params.get('url') ?? '',
    'aria-label': 'URL or token',
  });
  const ip = h('input', {
    type: 'search',
    placeholder: 'Client IP',
    value: params.get('ip') ?? '',
    'aria-label': 'Client IP',
    class: 'ip',
  });
  const tokenHint = h('p', { class: 'token-hint', hidden: true });
  const minimum = h('input', {
    type: 'number',
    min: 0,
    placeholder: 'Min ms',
    value: params.get('minDurationMs') ?? '',
    'aria-label': 'Minimum duration in milliseconds',
  });
  let selected = -1;
  let tokens: string[] = [];

  const select = (index: number): void => {
    const items = [...rows.querySelectorAll('tr')];
    if (items.length === 0) return;
    selected = Math.max(0, Math.min(items.length - 1, index));
    for (const [position, row] of items.entries())
      row.classList.toggle('is-selected', position === selected);
    items[selected]?.scrollIntoView({ block: 'nearest' });
  };

  let timer: number | undefined;
  let generation = 0;
  const refresh = async (): Promise<void> => {
    const current = ++generation;
    try {
      const profiles = await listProfiles(queryOf(params));
      if (current !== generation) return;
      const selectedToken = tokens[selected];
      tokens = profiles.map((profile) => profile.token);
      replaceChildren(rows, profiles.map(row));
      if (selectedToken !== undefined && tokens.includes(selectedToken))
        select(tokens.indexOf(selectedToken));
      else selected = -1;
      replaceChildren(
        status,
        profiles.length === 0
          ? params.size > 0
            ? emptyState('No profile matches these filters')
            : emptyState(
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
  // A token typed in the search field opens its profile: Enter, or the link that appears.
  const tokenOf = (value: string): string | undefined =>
    /^[0-9a-z]{14}$/.test(value.trim()) ? value.trim() : undefined;
  search.addEventListener('input', () => {
    const token = tokenOf(search.value);
    tokenHint.hidden = token === undefined;
    if (token !== undefined) {
      replaceChildren(
        tokenHint,
        'Press Enter to open ',
        h('a', { href: `${BASE}/${token}` }, `profile ${token}`),
        '.',
      );
    }
    setParam('q', search.value.trim());
    apply();
  });
  search.addEventListener('keydown', (event) => {
    const token = tokenOf(search.value);
    if (event.key === 'Enter' && token !== undefined) location.href = `${BASE}/${token}`;
  });
  ip.addEventListener('input', () => {
    setParam('ip', ip.value.trim());
    apply();
  });
  minimum.addEventListener('input', () => {
    setParam('minDurationMs', minimum.value.trim());
    apply();
  });

  const filters = FILTERS.map((filter) => {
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
    return h(
      'div',
      { class: 'filter' },
      h('span', { class: 'filter-label' }, filter.label),
      h('div', { class: 'segmented', role: 'group', 'aria-label': filter.label }, buttons),
    );
  });

  replaceChildren(
    root,
    frame(
      { title: h('h1', {}, 'Profiles'), aside: [openFile(root), live] },
      h(
        'div',
        { class: 'filters' },
        filters,
        h('label', { class: 'search' }, icon('search', 14), search, h('kbd', {}, '/')),
        ip,
        minimum,
      ),
      tokenHint,
      h(
        'div',
        { class: 'table-box' },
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
      ),
      status,
    ),
  );
  installShortcuts({
    search: () => search.focus(),
    move: (step) => select(selected === -1 ? 0 : selected + step),
    open: () => {
      const token = tokens[selected];
      if (token !== undefined) location.href = `${BASE}/${token}`;
    },
  });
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
  return h(
    'tr',
    {
      class: 'clickable',
      onclick: () => {
        if (window.getSelection()?.toString() === '') location.href = link;
      },
    },
    h(
      'td',
      {},
      summary.exitCode === undefined
        ? h('span', { class: statusClass(summary.status) }, summary.status ?? '–')
        : h(
            'span',
            { class: summary.exitCode === 0 ? 'status status-2xx' : 'status status-5xx' },
            `exit ${summary.exitCode}`,
          ),
    ),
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
    h(
      'td',
      { class: 'token' },
      h('a', { href: link }, profile.token),
      copyButton(() => profile.token, { label: `Copy the token ${profile.token}`, iconOnly: true }),
    ),
  );
}

const PERIODS: Readonly<Record<string, () => number>> = {
  '5m': () => Date.now() - 5 * 60 * 1000,
  '1h': () => Date.now() - 60 * 60 * 1000,
  today: () => new Date().setHours(0, 0, 0, 0),
};

/** The API's query for the page's filters: the period becomes a start time, now. */
function queryOf(params: URLSearchParams): URLSearchParams {
  const query = new URLSearchParams(params);
  const period = query.get('period');
  query.delete('period');
  const since = period === null ? undefined : PERIODS[period]?.();
  if (since !== undefined) query.set('since', String(since));
  return query;
}
