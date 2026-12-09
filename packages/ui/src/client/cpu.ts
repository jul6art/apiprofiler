import type { CpuCategory, CpuCollector, CpuHotFunction, CpuNode } from '@apiprofiler/core';
import type { Child } from './dom.ts';
import { h, replaceChildren } from './dom.ts';
import { editorLink, shortPath } from './editor.ts';
import { duration } from './format.ts';

const CATEGORY_NAMES: Readonly<Record<CpuCategory, string>> = {
  app: 'Your code',
  library: 'Libraries',
  node: 'Node.js',
  gc: 'Garbage collector',
  program: 'V8',
  idle: 'Idle',
};
const CATEGORY_ORDER: readonly CpuCategory[] = ['app', 'library', 'node', 'gc', 'program', 'idle'];
/** Bars narrower than this share of the zoomed node are not drawn. */
const NARROWEST = 0.002;
/** A bar wide enough for its name. */
const NAMED = 0.035;
const MAX_DEPTH = 120;

/**
 * The CPU panel: where the time went (your code, libraries, Node, the garbage collector), the
 * functions that took the most of it, and the call tree as a flame graph, the callers above
 * their callees, each as wide as its total time; a click zooms on a function.
 */
export function cpuPanel(cpu: CpuCollector): Child {
  if (cpu.unavailable !== undefined)
    return h(
      'p',
      { class: 'none' },
      `No CPU profile: ${cpu.unavailable} Send the request again with the X-Apiprofiler-Cpu: 1 header, or with Replay with CPU profile.`,
    );
  const sampled = CATEGORY_ORDER.reduce(
    (sum, category) => sum + (cpu.categories[category] ?? 0),
    0,
  );
  return [
    h(
      'p',
      { class: 'muted' },
      `${cpu.samples} samples over ${duration(cpu.durationMs)}, V8 asked for one every ${cpu.intervalUs} µs.`,
      cpu.concurrent === undefined
        ? null
        : h(
            'span',
            { class: 'warn-text' },
            ` ${cpu.concurrent} other request${cpu.concurrent === 1 ? '' : 's'} ran meanwhile: ${cpu.concurrent === 1 ? 'its' : 'their'} work is in this profile too.`,
          ),
    ),
    subsection('Where the time went', categoryBar(cpu, sampled)),
    subsection('Hot functions', hotTable(cpu.hot, sampled)),
    subsection(
      'Flame graph',
      cpu.nodes.length === 0 ? h('p', { class: 'none' }, 'No sample.') : flameGraph(cpu),
      cpu.truncated === true
        ? h(
            'p',
            { class: 'muted' },
            'The smallest calls are left out; their time is in their callers.',
          )
        : null,
    ),
  ];
}

function subsection(title: string, ...content: Child[]): HTMLElement {
  return h('section', { class: 'subsection' }, h('h3', {}, title), content);
}

function categoryBar(cpu: CpuCollector, sampled: number): HTMLElement {
  const present = CATEGORY_ORDER.filter((category) => (cpu.categories[category] ?? 0) > 0);
  return h(
    'div',
    { class: 'cpu-categories' },
    h(
      'div',
      { class: 'cpu-stack', role: 'img', 'aria-label': 'Time by category' },
      present.map((category) =>
        h('span', {
          class: `cpu-${category}`,
          style: `width:${(100 * (cpu.categories[category] ?? 0)) / (sampled || 1)}%`,
          title: `${CATEGORY_NAMES[category]}: ${duration(cpu.categories[category] ?? 0)}`,
        }),
      ),
    ),
    h(
      'ul',
      { class: 'cpu-legend' },
      present.map((category) =>
        h(
          'li',
          {},
          h('span', { class: `swatch cpu-${category}` }),
          `${CATEGORY_NAMES[category]} `,
          h('strong', {}, duration(cpu.categories[category] ?? 0)),
          h('span', { class: 'muted' }, ` ${percent(cpu.categories[category] ?? 0, sampled)}`),
        ),
      ),
    ),
  );
}

function hotTable(hot: readonly CpuHotFunction[], sampled: number): Child {
  if (hot.length === 0) return h('p', { class: 'none' }, 'No function took time of its own.');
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
          ['Function', 'Where', 'Self', 'Share'].map((name) =>
            h('th', name === 'Self' || name === 'Share' ? { class: 'num' } : {}, name),
          ),
        ),
      ),
      h(
        'tbody',
        {},
        hot.map((entry) =>
          h(
            'tr',
            {},
            h(
              'td',
              {},
              h('span', {
                class: `swatch cpu-${entry.category}`,
                title: CATEGORY_NAMES[entry.category],
              }),
              h('code', {}, entry.name),
            ),
            h('td', {}, place(entry)),
            h('td', { class: 'num' }, duration(entry.selfMs)),
            h('td', { class: 'num' }, percent(entry.selfMs, sampled)),
          ),
        ),
      ),
    ),
  );
}

/** A function's file and line, a link to the editor for the application's own code. */
function place(node: Pick<CpuNode, 'file' | 'line' | 'category'>): Child {
  if (node.file === undefined) return h('span', { class: 'muted' }, '–');
  const label =
    node.line === undefined ? shortPath(node.file) : `${shortPath(node.file)}:${node.line}`;
  const link = node.category === 'app' ? editorLink(node.file, node.line ?? 1, 1) : undefined;
  return link === undefined
    ? h('code', { class: 'origin', title: node.file }, label)
    : h('a', { href: link, class: 'origin', title: `Open ${node.file} in the editor` }, label);
}

function flameGraph(cpu: CpuCollector): HTMLElement {
  let nodes: readonly CpuNode[] = cpu.nodes;
  let children: number[][] = childrenOf(nodes);
  const crumbs = h('nav', { class: 'flame-crumbs', 'aria-label': 'Zoom' });
  const graph = h('div', { class: 'flame' });
  const detail = h(
    'p',
    { class: 'flame-detail muted' },
    'Hover a function for its times; click to zoom on it.',
  );

  const draw = (focus: number): void => {
    const root = nodes[focus];
    if (root === undefined) return;
    const total = root.totalMs > 0 ? root.totalMs : 1;
    const rows: HTMLElement[] = [];
    // Depth first without recursion; each bar starts where its previous sibling ended.
    const stack: { index: number; depth: number; left: number }[] = [
      { index: focus, depth: 0, left: 0 },
    ];
    while (stack.length > 0) {
      const { index, depth, left } = stack.pop() as { index: number; depth: number; left: number };
      const node = nodes[index] as CpuNode;
      const width = node.totalMs / total;
      if ((width < NARROWEST && index !== focus) || depth > MAX_DEPTH) continue;
      rows[depth] ??= h('div', { class: 'flame-row' });
      rows[depth].append(
        h(
          'button',
          {
            type: 'button',
            class: `flame-bar cpu-${node.category}`,
            style: `left:${left * 100}%;width:${width * 100}%`,
            title: describe(node),
            onmouseenter: () => replaceChildren(detail, describe(node)),
            onclick: () => draw(index),
          },
          width >= NAMED ? node.name : '',
        ),
      );
      let offset = left;
      const placed: { index: number; depth: number; left: number }[] = [];
      for (const child of children[index] ?? []) {
        placed.push({ index: child, depth: depth + 1, left: offset });
        offset += (nodes[child]?.totalMs ?? 0) / total;
      }
      stack.push(...placed.reverse());
    }
    replaceChildren(graph, rows);
    // The path from the root to the zoomed function, each step a way back.
    const path: number[] = [];
    for (let index = focus; index >= 0; index = nodes[index]?.parent ?? -1) path.unshift(index);
    replaceChildren(
      crumbs,
      path.map((index, position) => {
        const node = nodes[index] as CpuNode;
        const label = position === 0 ? 'All' : node.name;
        return [
          position === 0 ? null : ' › ',
          index === focus
            ? h('strong', {}, label)
            : h('button', { type: 'button', onclick: () => draw(index) }, label),
        ];
      }),
    );
  };
  const own = cpu.nodes.some((node) => node.category === 'app');
  const toggle = own
    ? h(
        'label',
        { class: 'flame-toggle' },
        h('input', {
          type: 'checkbox',
          onchange: (event: Event) => {
            nodes = (event.target as HTMLInputElement).checked ? ownCode(cpu.nodes) : cpu.nodes;
            children = childrenOf(nodes);
            draw(0);
          },
        }),
        ' Your code only: the time of libraries and Node goes to the code that called them',
      )
    : null;
  draw(0);
  return h('div', { class: 'flame-graph' }, toggle, crumbs, graph, detail);
}

function childrenOf(nodes: readonly CpuNode[]): number[][] {
  const children: number[][] = nodes.map(() => []);
  nodes.forEach((node, index) => {
    if (node.parent >= 0) children[node.parent]?.push(index);
  });
  return children;
}

/**
 * The tree with the application's functions only: each other node's time, its own and what the
 * tree left out below it, goes to the nearest function of the application above it, or to the
 * root. The same function called twice from one place becomes one node.
 */
function ownCode(nodes: readonly CpuNode[]): CpuNode[] {
  const below = nodes.map(() => 0);
  for (const node of nodes)
    if (node.parent >= 0) below[node.parent] = (below[node.parent] ?? 0) + node.totalMs;
  const kept: { -readonly [K in keyof CpuNode]: CpuNode[K] }[] = [];
  const target: number[] = [];
  const siblings = new Map<string, number>();
  nodes.forEach((node, index) => {
    // Its own time, and the time of the children the profile left out.
    const time = Math.max(0, node.totalMs - (below[index] ?? 0));
    const parent = node.parent < 0 ? -1 : (target[node.parent] ?? 0);
    if (index === 0 || node.category === 'app') {
      const key = `${parent}\u0000${node.name}\u0000${node.file ?? ''}\u0000${node.line ?? ''}`;
      const same = index === 0 ? undefined : siblings.get(key);
      if (same !== undefined) {
        target[index] = same;
        (kept[same] as { selfMs: number }).selfMs += time;
        return;
      }
      target[index] = kept.length;
      siblings.set(key, kept.length);
      kept.push({ ...node, parent, selfMs: time, totalMs: 0 });
      return;
    }
    target[index] = parent;
    const owner = kept[parent];
    if (owner !== undefined) owner.selfMs += time;
  });
  // Children come after their parents: the totals add up from the end.
  for (let index = kept.length - 1; index >= 0; index--) {
    const node = kept[index] as { parent: number; selfMs: number; totalMs: number };
    node.totalMs += node.selfMs;
    const parent = kept[node.parent];
    if (parent !== undefined) parent.totalMs += node.totalMs;
  }
  return kept;
}

function describe(node: CpuNode): string {
  const where =
    node.file === undefined
      ? ''
      : ` · ${shortPath(node.file)}${node.line === undefined ? '' : `:${node.line}`}`;
  return `${node.name}${where} · ${duration(node.totalMs)} in all, ${duration(node.selfMs)} of its own`;
}

function percent(part: number, whole: number): string {
  if (whole <= 0) return '–';
  const share = (100 * part) / whole;
  return `${share < 10 ? share.toFixed(1) : Math.round(share)} %`;
}
