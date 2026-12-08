import type { PerformanceCollector, Profile, SpanRecord } from '@apiprofiler/core';
import type { Child } from './dom.ts';
import { h, replaceChildren } from './dom.ts';
import { bytes, duration } from './format.ts';

const CATEGORY_LABELS: Readonly<Record<string, string>> = {
  request: 'Request',
  middleware: 'Middleware',
  db: 'Database',
  cache: 'Cache',
  'http-client': 'HTTP client',
  queue: 'Queue',
  section: 'Section',
  other: 'Other',
};

const ZOOMS = [1, 1.5, 2, 3, 4, 6, 8];

/** The waterfall of the spans, as a tree, with a minimum duration filter and a zoom. */
export function renderTimeline(
  profile: Profile,
  performance: PerformanceCollector | undefined,
): Child {
  const ordered = treeOrder(profile.spans);
  const total = Math.max(
    profile.durationMs,
    ...profile.spans.map((span) => span.start + span.duration),
    0.001,
  );
  const rows = h('div', { class: 'waterfall-rows' });
  const waterfall = h('div', { class: 'waterfall' }, axis(total), rows);
  let minimum = 0;
  let zoom = 0;

  const draw = (): void => {
    waterfall.style.setProperty('--zoom', String(ZOOMS[zoom] ?? 1));
    replaceChildren(
      rows,
      ordered
        .filter(({ span }) => span.duration >= minimum)
        .map(({ span, depth }) =>
          h(
            'div',
            { class: `span-row category-${span.category}`, title: tooltip(span) },
            h(
              'div',
              { class: 'span-name', style: `padding-left: ${0.5 + depth * 0.9}rem` },
              span.status === 'error' ? h('span', { class: 'error-text' }, '✕ ') : null,
              span.name,
            ),
            h(
              'div',
              { class: 'span-track' },
              h('div', {
                class: 'span-bar',
                style: `left: ${(span.start / total) * 100}%; width: max(2px, ${(span.duration / total) * 100}%)`,
              }),
              h(
                'span',
                {
                  class: 'span-duration',
                  style: `left: calc(${((span.start + span.duration) / total) * 100}% + 4px)`,
                },
                duration(span.duration),
              ),
            ),
          ),
        ),
    );
  };

  const filter = h('input', {
    type: 'number',
    min: 0,
    step: 0.1,
    value: '0',
    'aria-label': 'Minimum duration in milliseconds',
  });
  filter.addEventListener('input', () => {
    minimum = Number(filter.value) || 0;
    draw();
  });
  const zoomLabel = h('span', { class: 'zoom-label' }, '×1');
  const setZoom = (delta: number): void => {
    zoom = Math.min(ZOOMS.length - 1, Math.max(0, zoom + delta));
    zoomLabel.textContent = `×${ZOOMS[zoom]}`;
    draw();
  };
  draw();

  const categories = Object.entries(performance?.categories ?? {}).sort(([, a], [, b]) => b - a);
  return [
    h(
      'div',
      { class: 'timeline-tools' },
      h('label', {}, 'Hide spans under ', filter, ' ms'),
      h(
        'div',
        { class: 'zoom' },
        h('button', { type: 'button', onclick: () => setZoom(-1), 'aria-label': 'Zoom out' }, '−'),
        zoomLabel,
        h('button', { type: 'button', onclick: () => setZoom(1), 'aria-label': 'Zoom in' }, '+'),
      ),
    ),
    categories.length === 0
      ? null
      : h(
          'div',
          { class: 'legend' },
          categories.map(([category, time]) =>
            h(
              'span',
              { class: `legend-item category-${category}` },
              h('span', { class: 'swatch' }),
              `${CATEGORY_LABELS[category] ?? category} ${duration(time)}`,
            ),
          ),
        ),
    ordered.length === 0
      ? h('p', { class: 'none' }, 'No span in this profile.')
      : h('div', { class: 'waterfall-scroll' }, waterfall),
    performance === undefined ? null : facts(profile, performance),
  ];
}

function facts(profile: Profile, performance: PerformanceCollector): Child {
  const { memory, eventLoop } = performance;
  return h(
    'dl',
    { class: 'facts perf-facts' },
    [
      ['Total', duration(profile.durationMs)],
      ['Profiler', duration(performance.profilerTimeMs)],
      ['Heap', `${bytes(memory.heapUsedStart)} → ${bytes(memory.heapUsedEnd)}`],
      ['RSS', bytes(memory.rss)],
      ['Event loop, max delay', duration(eventLoop.maxDelayMs)],
      [
        'Blocked',
        eventLoop.blocks.length === 0
          ? 'never'
          : eventLoop.blocks
              .map(
                (block) =>
                  `${duration(block.durationMs)} at +${duration(block.start)}${block.openSpans.length === 0 ? '' : ` (${block.openSpans.join(', ')})`}`,
              )
              .join('; '),
      ],
    ].map(([name, value]) => h('div', {}, h('dt', {}, name), h('dd', {}, value))),
  );
}

function axis(total: number): HTMLElement {
  const ticks = [0, 0.25, 0.5, 0.75, 1];
  return h(
    'div',
    { class: 'span-row axis' },
    h('div', { class: 'span-name' }),
    h(
      'div',
      { class: 'span-track' },
      ticks.map((tick) =>
        h('span', { class: 'tick', style: `left: ${tick * 100}%` }, duration(total * tick)),
      ),
    ),
  );
}

function tooltip(span: SpanRecord): string {
  const attributes = Object.entries(span.attributes ?? {})
    .slice(0, 12)
    .map(([key, value]) => `${key}: ${Array.isArray(value) ? value.join(', ') : String(value)}`);
  return [
    `${span.name} (${span.kind}, ${span.category})`,
    `start +${duration(span.start)}, ${duration(span.duration)}`,
    ...attributes,
  ].join('\n');
}

/** Spans in depth-first order, children by start time, with their depth. */
function treeOrder(spans: readonly SpanRecord[]): { span: SpanRecord; depth: number }[] {
  const ids = new Set(spans.map((span) => span.id));
  const children = new Map<string | null, SpanRecord[]>();
  for (const span of spans) {
    const parent = span.parentId !== null && ids.has(span.parentId) ? span.parentId : null;
    children.set(parent, [...(children.get(parent) ?? []), span]);
  }
  const ordered: { span: SpanRecord; depth: number }[] = [];
  const visit = (parent: string | null, depth: number): void => {
    for (const span of [...(children.get(parent) ?? [])].sort((a, b) => a.start - b.start)) {
      ordered.push({ span, depth });
      if (depth < 50) visit(span.id, depth + 1);
    }
  };
  visit(null, 0);
  return ordered;
}
