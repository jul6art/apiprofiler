import { BASE } from './api.ts';
import type { Child } from './dom.ts';
import { h, logo } from './dom.ts';
import { icon } from './icons.ts';

/**
 * The page frame: a dark band with the logo and the page's title, then optional blocks under
 * it (the profile's figures, as the WebProfiler's toolbar shows them), then the content.
 */
export function frame(
  band: { title: Child; aside?: Child; blocks?: Child },
  ...content: Child[]
): HTMLElement {
  return h(
    'div',
    { class: 'app' },
    h(
      'header',
      { class: 'band' },
      h(
        'div',
        { class: 'band-top' },
        h(
          'a',
          { class: 'brand', href: `${BASE}/` },
          logo(24),
          h('span', { class: 'wordmark' }, h('b', {}, 'api'), 'profiler'),
        ),
        h('span', { class: 'band-separator', 'aria-hidden': 'true' }, '/'),
        h('div', { class: 'band-title' }, band.title),
        h('span', { class: 'spacer' }),
        band.aside,
        h(
          'nav',
          { class: 'band-nav', 'aria-label': 'Profiler' },
          h('a', { href: `${BASE}/` }, 'Profiles'),
          h('a', { href: `${BASE}/latest` }, 'Latest'),
          h(
            'button',
            {
              type: 'button',
              class: 'band-help',
              'data-shortcuts': '',
              title: 'Keyboard shortcuts (?)',
              'aria-label': 'Keyboard shortcuts',
            },
            icon('keyboard', 16),
          ),
        ),
      ),
      band.blocks === undefined ? null : h('div', { class: 'band-blocks' }, band.blocks),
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
