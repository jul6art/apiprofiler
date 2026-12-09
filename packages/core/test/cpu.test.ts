import { describe, expect, it } from 'vitest';
import type { V8CpuProfile } from '../src/cpu.ts';
import { cpuProfileOf } from '../src/cpu.ts';

function frame(functionName: string, url = '', lineNumber = -1) {
  return { functionName, url, lineNumber, columnNumber: 0 };
}

/**
 * (root) → handler → [query, render → stringify], and (garbage collector); one sample every
 * millisecond: handler 1, query 3, stringify 2, render 1, gc 1.
 */
const profile: V8CpuProfile = {
  nodes: [
    { id: 1, callFrame: frame('(root)'), children: [2, 6] },
    { id: 2, callFrame: frame('handler', 'file:///app/src/routes.js', 9), children: [3, 4] },
    { id: 3, callFrame: frame('query', 'file:///app/node_modules/pg/lib/client.js', 99) },
    { id: 4, callFrame: frame('render', 'file:///app/src/routes.js', 30), children: [5] },
    { id: 5, callFrame: frame('', 'node:internal/json', 0) },
    { id: 6, callFrame: frame('(garbage collector)') },
  ],
  startTime: 0,
  endTime: 8000,
  samples: [2, 3, 3, 3, 5, 5, 4, 6],
  timeDeltas: [0, 1000, 1000, 1000, 1000, 1000, 1000, 1000],
};

const describeUrl = (url: string) =>
  url.startsWith('node:')
    ? { file: url, category: 'node' as const }
    : url.includes('/node_modules/')
      ? { file: url.slice(url.indexOf('node_modules')), category: 'library' as const }
      : { file: url.replace('file:///app/', ''), category: 'app' as const };

describe('cpuProfileOf', () => {
  it('gives each node its own time and its total, depth first, the heaviest first', () => {
    const cpu = cpuProfileOf(profile, { intervalUs: 100, describe: describeUrl });
    expect(cpu).toMatchObject({ intervalUs: 100, durationMs: 8, samples: 8 });
    expect(
      cpu.nodes.map(({ parent, name, file, line, category, selfMs, totalMs }) => [
        parent,
        name,
        file,
        line,
        category,
        selfMs,
        totalMs,
      ]),
    ).toEqual([
      [-1, '(root)', undefined, undefined, 'program', 0, 8],
      [0, 'handler', 'src/routes.js', 10, 'app', 1, 7],
      [1, 'query', 'node_modules/pg/lib/client.js', 100, 'library', 3, 3],
      [1, 'render', 'src/routes.js', 31, 'app', 1, 3],
      [3, '(anonymous)', 'node:internal/json', 1, 'node', 2, 2],
      [0, '(garbage collector)', undefined, undefined, 'gc', 1, 1],
    ]);
    expect(cpu.truncated).toBeUndefined();
  });

  it('leaves the lightest nodes out past its limit, their time in their callers', () => {
    const cpu = cpuProfileOf(profile, { intervalUs: 100, describe: describeUrl, maxNodes: 3 });
    expect(cpu.nodes.map((node) => node.name)).toEqual(['(root)', 'handler', 'query']);
    expect(cpu.nodes[1]?.totalMs).toBe(7);
    expect(cpu.truncated).toBe(true);
  });

  it('takes a function named after a method of Object for a function', () => {
    const cpu = cpuProfileOf(
      {
        nodes: [
          { id: 1, callFrame: frame('(root)'), children: [2] },
          { id: 2, callFrame: frame('toString', 'file:///app/src/money.js', 4) },
        ],
        startTime: 0,
        endTime: 1000,
        samples: [2],
        timeDeltas: [0],
      },
      { intervalUs: 100, describe: describeUrl },
    );
    expect(cpu.nodes[1]).toMatchObject({ name: 'toString', category: 'app' });
    // The profile is written as data: nothing in it may be a function.
    expect(structuredClone(cpu)).toEqual(cpu);
  });

  it('says how many other requests ran while it sampled', () => {
    expect(
      cpuProfileOf(profile, { intervalUs: 100, describe: describeUrl, concurrent: 2 }).concurrent,
    ).toBe(2);
  });
});

describe('the hot functions and the categories', () => {
  it('add up the time of each function wherever it was called, the most first', () => {
    const cpu = cpuProfileOf(profile, { intervalUs: 100, describe: describeUrl, maxHot: 3 });
    expect(cpu.hot).toEqual([
      {
        name: 'query',
        file: 'node_modules/pg/lib/client.js',
        line: 100,
        category: 'library',
        selfMs: 3,
      },
      { name: '(anonymous)', file: 'node:internal/json', line: 1, category: 'node', selfMs: 2 },
      { name: 'handler', file: 'src/routes.js', line: 10, category: 'app', selfMs: 1 },
    ]);
    expect(cpu.categories).toEqual({ app: 2, library: 3, node: 2, gc: 1 });
  });

  it('are counted from every node, those the tree leaves out included', () => {
    const cpu = cpuProfileOf(profile, { intervalUs: 100, describe: describeUrl, maxNodes: 2 });
    expect(cpu.hot.map((entry) => entry.name)).toContain('(garbage collector)');
  });
});
