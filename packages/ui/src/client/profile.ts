import type {
  ConfigCollector,
  PerformanceCollector,
  Profile,
  ProfileHeader,
  RequestCollector,
} from '@apiprofiler/core';
import { BASE, childProfiles, readProfile } from './api.ts';
import { chip, copyButton } from './copy.ts';
import type { Child } from './dom.ts';
import { h, replaceChildren } from './dom.ts';
import { bytes, clock, duration } from './format.ts';
import { icon } from './icons.ts';
import { emptyState, frame } from './layout.ts';
import type { Panel } from './panels.ts';
import { panelsOf } from './panels.ts';
import { installShortcuts } from './shortcuts.ts';

const PENDING_RETRIES = 20;

/** The page of one profile: the band with its figures, its alerts, then one panel at a time. */
export async function renderProfile(root: HTMLElement, token: string): Promise<void> {
  replaceChildren(
    root,
    frame({ title: h('h1', {}, token) }, h('p', { class: 'loading' }, 'Loading the profile…')),
  );
  for (let attempt = 0; ; attempt++) {
    const result = await readProfile(token);
    if (result.kind === 'found') {
      const children = await childProfiles(token);
      view(root, result.profile, children);
      return;
    }
    if (result.kind === 'missing' || attempt >= PENDING_RETRIES) {
      replaceChildren(
        root,
        frame(
          { title: h('h1', {}, token) },
          emptyState(
            result.kind === 'missing' ? result.message : 'This profile was never written.',
            h('a', { href: `${BASE}/` }, 'Back to the profiles'),
          ),
        ),
      );
      return;
    }
    replaceChildren(
      root,
      frame(
        { title: h('h1', {}, token) },
        emptyState('This profile is being written…', 'It appears in a moment.'),
      ),
    );
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

/**
 * A profile read from a file (`Download` on another machine, attached to a bug report): shown as
 * any other, without what needs the server it came from.
 */
export function renderProfileFile(root: HTMLElement, profile: Profile): void {
  view(root, profile, [], true);
}

let onHashChange: (() => void) | undefined;

function view(
  root: HTMLElement,
  profile: Profile,
  children: readonly ProfileHeader[],
  imported = false,
): void {
  const panels = panelsOf(profile, imported);
  const body = h('section', { class: 'panel', 'aria-live': 'off' });
  const nav = h('nav', { class: 'panel-nav', 'aria-label': 'Panels' });
  const select = (panel: Panel, focus = false): void => {
    for (const link of nav.querySelectorAll('a')) {
      link.setAttribute('aria-current', String(link.dataset['panel'] === panel.id));
    }
    replaceChildren(body, h('h2', {}, panel.title), panel.render());
    if (location.hash !== `#${panel.id}`) history.replaceState(null, '', `#${panel.id}`);
    if (focus) body.focus();
  };
  const byId = (id: string): Panel | undefined => panels.find((panel) => panel.id === id);
  const go = (id: string) => (event: Event) => {
    const panel = byId(id);
    if (panel === undefined) return;
    event.preventDefault();
    select(panel, true);
  };
  body.tabIndex = -1;

  replaceChildren(
    nav,
    panels.map((panel) =>
      h(
        'a',
        {
          href: `#${panel.id}`,
          'data-panel': panel.id,
          class: panel.empty ? 'is-empty' : undefined,
          onclick: go(panel.id),
        },
        icon(panel.icon, 16),
        h('span', { class: 'panel-name' }, panel.title),
        panel.badge === undefined
          ? null
          : h('span', { class: `count ${panel.badgeClass ?? ''}` }, panel.badge),
      ),
    ),
  );

  const { summary } = profile;
  const request = profile.collectors['request'] as RequestCollector | undefined;
  const host = request?.headers['host'];
  const fullUrl =
    request === undefined
      ? undefined
      : `${typeof host === 'string' ? `http://${host}` : ''}${request.url}`;
  const title: Child =
    profile.type === 'request'
      ? [h('span', { class: 'method' }, summary.method ?? ''), ' ', fullUrl ?? summary.url ?? '']
      : [h('span', { class: 'type-badge' }, profile.type), ' ', summary.name ?? ''];

  replaceChildren(
    root,
    frame(
      {
        title: [
          h('h1', {}, title),
          fullUrl === undefined
            ? null
            : copyButton(() => fullUrl, {
                label: 'Copy the URL',
                iconOnly: true,
                className: 'on-dark',
              }),
        ],
        aside: h(
          'span',
          { class: 'band-meta' },
          `Profiled ${clock(profile.startedAt)} · `,
          chip(profile.token, 'Copy the token'),
          imported
            ? h('span', { class: 'tag' }, 'from a file')
            : [
                h(
                  'a',
                  {
                    class: 'band-link',
                    href: `${BASE}/compare?head=${profile.token}`,
                    title: 'Compare this profile with an earlier one',
                  },
                  icon('compare', 14),
                  'Compare',
                ),
                h(
                  'a',
                  {
                    class: 'band-link',
                    href: `${BASE}/api/profiles/${profile.token}/export`,
                    download: `apiprofiler-${profile.token}.json`,
                    title: 'Download this profile, masked as written, to share it',
                  },
                  icon('download', 14),
                  'Download',
                ),
              ],
        ),
        blocks: blocks(profile, go),
      },
      relations(profile, children),
      profile.alerts.length === 0
        ? null
        : h(
            'ul',
            { class: 'alerts' },
            profile.alerts.map((alert) =>
              h(
                'li',
                { class: `alert alert-${alert.severity}` },
                h(
                  'span',
                  { class: `alert-badge alert-${alert.code.replace('+', 'plus')}` },
                  alert.code,
                ),
                h('span', {}, alert.message),
                panelOfAlert(alert.code) === undefined
                  ? null
                  : h(
                      'a',
                      {
                        href: `#${panelOfAlert(alert.code)}`,
                        onclick: go(panelOfAlert(alert.code) as string),
                      },
                      'Show →',
                    ),
              ),
            ),
          ),
      h('div', { class: 'profile-body' }, nav, body),
    ),
  );

  const requested = panels.find((panel) => `#${panel.id}` === location.hash);
  select(requested ?? panels.find((panel) => !panel.empty) ?? (panels[0] as Panel));
  // A panel's hash typed in the address bar, the page already open.
  if (onHashChange !== undefined) window.removeEventListener('hashchange', onHashChange);
  onHashChange = () => {
    const panel = byId(location.hash.slice(1));
    if (panel !== undefined) select(panel);
  };
  window.addEventListener('hashchange', onHashChange);
  installShortcuts({
    panel: (index) => {
      const panel = panels[index];
      if (panel !== undefined) select(panel, true);
    },
  });
}

/** The figures of the band, each a link to its panel, as the WebProfiler's toolbar shows them. */
function blocks(profile: Profile, go: (id: string) => (event: Event) => void): Child {
  const { summary } = profile;
  const { counts } = summary;
  const performance = profile.collectors['performance'] as PerformanceCollector | undefined;
  const config = profile.collectors['config'] as ConfigCollector | undefined;
  const alerts = new Set(summary.alerts);
  const status = summary.status;
  const statusTone =
    status === undefined
      ? ''
      : status >= 500
        ? 'tone-error'
        : status >= 400
          ? 'tone-warn'
          : status >= 300
            ? 'tone-muted'
            : 'tone-ok';
  const block = (id: string, tone: string, ...content: Child[]): HTMLElement =>
    h('a', { class: `block ${tone}`, href: `#${id}`, onclick: go(id) }, content);
  const dbTone =
    alerts.has('n+1') || alerts.has('duplicate-query') || alerts.has('slow-query')
      ? 'tone-warn'
      : '';
  return [
    summary.exitCode !== undefined
      ? block(
          'request',
          `block-status ${summary.exitCode === 0 ? 'tone-ok' : 'tone-error'}`,
          h('b', {}, `exit ${summary.exitCode}`),
        )
      : status === undefined && summary.name === undefined
        ? null
        : block(
            'request',
            `block-status ${statusTone}`,
            h('b', {}, status ?? profile.type),
            summary.handler === undefined ? null : ` @ ${summary.handler}`,
          ),
    block(
      'performance',
      alerts.has('event-loop-blocked') ? 'tone-warn' : '',
      icon('clock', 15),
      h('b', {}, duration(profile.durationMs)),
    ),
    block(
      'db',
      dbTone,
      icon('db', 15),
      h('b', {}, String(counts.queries)),
      counts.queries === 0 ? ' queries' : ` in ${duration(counts.queryTimeMs)}`,
      alerts.has('n+1') ? ' · N+1' : null,
    ),
    block(
      'logs',
      counts.logErrors > 0 ? 'tone-error' : counts.logWarnings > 0 ? 'tone-warn' : '',
      icon('logs', 15),
      logFigures(counts.logErrors, counts.logWarnings, logCount(profile)),
    ),
    counts.httpCalls === 0
      ? null
      : block(
          'http-client',
          '',
          icon('http', 15),
          h('b', {}, String(counts.httpCalls)),
          ` in ${duration(counts.httpCallTimeMs)}`,
        ),
    // Profiles written before these counters have none: `> 0` reads them as zero.
    counts.cacheCalls > 0
      ? block(
          'cache',
          '',
          icon('cache', 15),
          h('b', {}, String(counts.cacheCalls)),
          counts.cacheCalls === 1 ? ' cache call' : ' cache calls',
        )
      : null,
    counts.messages > 0
      ? block(
          'messages',
          '',
          icon('messages', 15),
          h('b', {}, String(counts.messages)),
          counts.messages === 1 ? ' message' : ' messages',
        )
      : null,
    counts.mails > 0
      ? block(
          'mails',
          '',
          icon('mail', 15),
          h('b', {}, String(counts.mails)),
          counts.mails === 1 ? ' e-mail' : ' e-mails',
        )
      : null,
    profile.collectors['validation'] === undefined
      ? null
      : block('validation', 'tone-warn', icon('validation', 15), h('b', {}, 'invalid input')),
    counts.exceptions === 0
      ? null
      : block(
          'exception',
          'tone-error',
          icon('exception', 15),
          h('b', {}, String(counts.exceptions)),
          counts.exceptions === 1 ? ' exception' : ' exceptions',
        ),
    summary.user === undefined
      ? null
      : block('security', '', icon('user', 15), h('b', {}, summary.user)),
    performance === undefined
      ? null
      : block(
          'performance',
          '',
          icon('memory', 15),
          h('b', {}, bytes(performance.memory.heapUsedEnd)),
        ),
    config === undefined
      ? null
      : block(
          'config',
          'block-env',
          `${config.framework === undefined ? 'node:http' : `${config.framework.name} ${config.framework.version}`} · Node ${config.runtime.node}`,
        ),
  ];
}

function logFigures(errors: number, warnings: number, total: number): Child {
  if (errors > 0 && warnings > 0)
    return [h('b', {}, String(errors)), ' err · ', h('b', {}, String(warnings)), ' warn'];
  if (errors > 0) return [h('b', {}, String(errors)), errors === 1 ? ' error' : ' errors'];
  if (warnings > 0)
    return [h('b', {}, String(warnings)), warnings === 1 ? ' warning' : ' warnings'];
  return [h('b', {}, String(total)), total === 1 ? ' log' : ' logs'];
}

function logCount(profile: Profile): number {
  return ((profile.collectors['logs'] as { entries?: unknown[] } | undefined)?.entries ?? [])
    .length;
}

function relations(profile: Profile, children: readonly ProfileHeader[]): Child {
  const redirectedFrom = profile.summary.redirectedFrom;
  if (profile.parentToken === null && children.length === 0 && redirectedFrom === undefined)
    return null;
  return h(
    'div',
    { class: 'relations' },
    redirectedFrom === undefined
      ? null
      : h(
          'a',
          { href: `${BASE}/${redirectedFrom}`, title: `Profile ${redirectedFrom}` },
          icon('redirect', 14),
          'Redirected from the previous request',
        ),
    profile.parentToken === null
      ? null
      : h('a', { href: `${BASE}/${profile.parentToken}` }, icon('up', 14), 'Parent profile'),
    children.length === 0
      ? null
      : h(
          'span',
          {},
          children.length === 1 ? 'Sub-profile: ' : `${children.length} sub-profiles: `,
          children.map((child) =>
            h(
              'a',
              { href: `${BASE}/${child.token}`, class: 'pill' },
              `${child.summary.method ?? child.type} ${child.summary.url ?? child.summary.name ?? child.token}`,
            ),
          ),
        ),
  );
}

function panelOfAlert(code: string): string | undefined {
  if (code === 'n+1' || code === 'duplicate-query' || code === 'slow-query') return 'db';
  if (code === 'resolver-loop') return 'graphql';
  if (code === 'http-loop' || code === 'duplicate-http-call') return 'http-client';
  if (code === 'cache-loop') return 'cache';
  if (code === 'large-response') return 'serializer';
  if (code === 'llm-duplicate' || code === 'llm-loop') return 'llm';
  if (code === 'missing-translation') return 'translation';
  if (code === 'pending-migrations') return 'migrations';
  // A custom collector's alert: its name, a slash, its code.
  if (code.includes('/')) return `custom-${code.split('/')[0]}`;
  if (code === 'error-log' || code === 'deprecation') return 'logs';
  if (code === 'unhandled-rejection') return 'exception';
  if (code === 'event-loop-blocked' || code === 'profiler-overhead') return 'performance';
  return undefined;
}
