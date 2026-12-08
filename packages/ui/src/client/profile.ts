import type { Profile, ProfileHeader } from '@apiprofiler/core';
import { BASE, childProfiles, readProfile } from './api.ts';
import type { Child } from './dom.ts';
import { h, replaceChildren } from './dom.ts';
import { clock, duration, statusClass } from './format.ts';
import { emptyState, frame } from './layout.ts';
import type { Panel } from './panels.ts';
import { panelsOf } from './panels.ts';

const PENDING_RETRIES = 20;

/** The page of one profile: its summary, its alerts, then one panel at a time. */
export async function renderProfile(root: HTMLElement, token: string): Promise<void> {
  replaceChildren(root, frame(h('p', { class: 'loading' }, 'Loading the profile…')));
  for (let attempt = 0; ; attempt++) {
    const result = await readProfile(token);
    if (result.kind === 'found') {
      const children = await childProfiles(token);
      replaceChildren(root, frame(view(result.profile, children)));
      return;
    }
    if (result.kind === 'missing' || attempt >= PENDING_RETRIES) {
      replaceChildren(
        root,
        frame(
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
      frame(emptyState('This profile is being written…', 'It appears in a moment.')),
    );
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

function view(profile: Profile, children: readonly ProfileHeader[]): HTMLElement {
  const panels = panelsOf(profile);
  const body = h('section', { class: 'panel' });
  const nav = h('nav', { class: 'panel-nav' });
  const select = (panel: Panel): void => {
    for (const link of nav.querySelectorAll('a'))
      link.setAttribute('aria-current', String(link.dataset['panel'] === panel.id));
    replaceChildren(body, h('h2', {}, panel.title), panel.render());
    if (location.hash !== `#${panel.id}`) history.replaceState(null, '', `#${panel.id}`);
  };
  replaceChildren(
    nav,
    panels.map((panel) => {
      const link = h(
        'a',
        {
          href: `#${panel.id}`,
          'data-panel': panel.id,
          class: panel.empty ? 'is-empty' : undefined,
        },
        h('span', {}, panel.title),
        panel.badge === undefined
          ? null
          : h('span', { class: `count ${panel.badgeClass ?? ''}` }, panel.badge),
      );
      link.addEventListener('click', (event) => {
        event.preventDefault();
        select(panel);
      });
      return link;
    }),
  );
  const requested = panels.find((panel) => `#${panel.id}` === location.hash);
  select(requested ?? panels.find((panel) => !panel.empty) ?? (panels[0] as Panel));
  return h(
    'div',
    { class: 'profile' },
    summary(profile, children),
    h('div', { class: 'profile-body' }, nav, body),
  );
}

function summary(profile: Profile, children: readonly ProfileHeader[]): HTMLElement {
  const { summary: data } = profile;
  const title: Child =
    profile.type === 'request'
      ? [
          h('span', { class: 'method' }, data.method ?? ''),
          ' ',
          h('span', { class: 'url' }, data.url ?? ''),
        ]
      : [h('span', { class: 'type-badge' }, profile.type), ' ', data.name ?? ''];
  const facts: [string, Child][] = [
    ['Duration', duration(profile.durationMs)],
    [
      'Queries',
      data.counts.queries === 0
        ? '0'
        : `${data.counts.queries} in ${duration(data.counts.queryTimeMs)}`,
    ],
    ['HTTP calls', String(data.counts.httpCalls)],
    ['Started', clock(profile.startedAt)],
    ['Token', profile.token],
  ];
  if (data.route !== undefined) facts.unshift(['Route', data.route]);
  if (data.handler !== undefined) facts.unshift(['Handler', data.handler]);
  return h(
    'header',
    { class: 'profile-head' },
    h(
      'div',
      { class: 'profile-title' },
      data.status === undefined
        ? null
        : h('span', { class: statusClass(data.status) }, data.status),
      h('h1', {}, title),
    ),
    h(
      'dl',
      { class: 'facts' },
      facts.map(([name, value]) => h('div', {}, h('dt', {}, name), h('dd', {}, value))),
    ),
    h(
      'div',
      { class: 'relations' },
      profile.parentToken === null
        ? null
        : h('a', { href: `${BASE}/${profile.parentToken}` }, '↑ Parent profile'),
      children.length === 0
        ? null
        : h(
            'span',
            {},
            'Sub-profiles: ',
            children.map((child) =>
              h(
                'a',
                { href: `${BASE}/${child.token}`, class: 'chip' },
                `${child.summary.method ?? child.type} ${child.summary.url ?? child.summary.name ?? child.token}`,
              ),
            ),
          ),
      profile.summary.incomplete === true
        ? h('span', { class: 'warn-text' }, 'Incomplete profile: see its alerts.')
        : null,
    ),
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
              ' ',
              alert.message,
            ),
          ),
        ),
  );
}
