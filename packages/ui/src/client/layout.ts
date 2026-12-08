import { BASE } from './api.ts';
import type { Child } from './dom.ts';
import { h, logo } from './dom.ts';

/** The page frame: the bar with the logo and the main links, then the content. */
export function frame(...content: Child[]): HTMLElement {
  return h(
    'div',
    { class: 'app' },
    h(
      'header',
      { class: 'topbar' },
      h(
        'a',
        { class: 'brand', href: `${BASE}/` },
        logo(26),
        h('span', { class: 'wordmark' }, h('b', {}, 'api'), 'profiler'),
      ),
      h(
        'nav',
        { class: 'topnav' },
        h('a', { href: `${BASE}/` }, 'Profiles'),
        h('a', { href: `${BASE}/latest` }, 'Latest'),
      ),
    ),
    h('main', { class: 'content' }, content),
  );
}

export function emptyState(title: string, ...details: Child[]): HTMLElement {
  return h(
    'div',
    { class: 'empty' },
    h('h2', {}, title),
    details.length === 0 ? null : h('p', {}, details),
  );
}
