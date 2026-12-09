import type { CpuCategory, CpuCollector, CpuHotFunction, CpuNode } from './collectors.ts';

/** A CPU profile as V8's inspector gives it (`Profiler.stop`). */
export interface V8CpuProfile {
  readonly nodes: readonly {
    readonly id: number;
    readonly callFrame: {
      readonly functionName: string;
      readonly url: string;
      readonly lineNumber: number;
      readonly columnNumber: number;
    };
    readonly children?: readonly number[];
  }[];
  /** Microseconds. */
  readonly startTime: number;
  readonly endTime: number;
  readonly samples?: readonly number[];
  readonly timeDeltas?: readonly number[];
}

export interface CpuProfileOptions {
  /** The interval V8 was asked to sample at, in microseconds. */
  readonly intervalUs: number;
  /** Where a script's URL is: a file of the application, a library, Node itself. */
  readonly describe: (url: string) => { readonly file?: string; readonly category: CpuCategory };
  /** At most this many nodes; the others' time stays in their parents' totals. */
  readonly maxNodes?: number;
  /** At most this many hot functions. */
  readonly maxHot?: number;
  /** Requests other than the profiled one that ran while V8 sampled. */
  readonly concurrent?: number;
}

/** V8's own nodes, by name. A map: a function may be called `toString`. */
const SPECIAL: ReadonlyMap<string, CpuCategory> = new Map([
  ['(program)', 'program'],
  ['(idle)', 'idle'],
  ['(garbage collector)', 'gc'],
]);

/**
 * The call tree of a V8 CPU profile, with the time of each node: its own (the samples that hit
 * it, each worth the time until the next sample) and its total (its own and its descendants').
 * Nodes are listed depth first, each with its parent's index; the smallest are left out past
 * `maxNodes`, or below a thousandth of the profile.
 */
export function cpuProfileOf(profile: V8CpuProfile, options: CpuProfileOptions): CpuCollector {
  const byId = new Map(profile.nodes.map((node) => [node.id, node]));
  const self = new Map<number, number>();
  const samples = profile.samples ?? [];
  const deltas = profile.timeDeltas ?? [];
  let time = profile.startTime;
  for (let index = 0; index < samples.length; index++) {
    time += deltas[index] ?? 0;
    const next = index + 1 < samples.length ? time + (deltas[index + 1] ?? 0) : profile.endTime;
    const id = samples[index] as number;
    self.set(id, (self.get(id) ?? 0) + Math.max(0, next - time) / 1000);
  }

  const total = new Map<number, number>();
  const totalOf = (id: number): number => {
    const known = total.get(id);
    if (known !== undefined) return known;
    // Depth first without recursion: a deep stack would overflow the profiler's own.
    const stack: { id: number; visited: boolean }[] = [{ id, visited: false }];
    while (stack.length > 0) {
      const top = stack[stack.length - 1] as { id: number; visited: boolean };
      const node = byId.get(top.id);
      const children = node?.children ?? [];
      if (!top.visited) {
        top.visited = true;
        for (const child of children)
          if (!total.has(child)) stack.push({ id: child, visited: false });
        continue;
      }
      stack.pop();
      total.set(
        top.id,
        (self.get(top.id) ?? 0) + children.reduce((sum, child) => sum + (total.get(child) ?? 0), 0),
      );
    }
    return total.get(id) ?? 0;
  };

  // The hot functions and the categories, from every node: the tree below may leave some out.
  const hot = new Map<string, { -readonly [K in keyof CpuHotFunction]: CpuHotFunction[K] }>();
  const categories: Partial<Record<CpuCategory, number>> = {};
  for (const node of profile.nodes) {
    const time = self.get(node.id) ?? 0;
    if (time === 0) continue;
    const described = describeNode(
      node.callFrame,
      node === profile.nodes[0] ? -1 : 0,
      time,
      0,
      options,
    );
    categories[described.category] = round((categories[described.category] ?? 0) + time);
    if (described.category === 'idle') continue;
    const key = `${described.name}\u0000${described.file ?? ''}\u0000${described.line ?? ''}`;
    const known = hot.get(key);
    if (known !== undefined) known.selfMs = round(known.selfMs + time);
    else
      hot.set(key, {
        name: described.name,
        ...(described.file === undefined ? {} : { file: described.file }),
        ...(described.line === undefined ? {} : { line: described.line }),
        category: described.category,
        selfMs: round(time),
      });
  }

  const root = profile.nodes[0];
  const durationMs = Math.max(0, (profile.endTime - profile.startTime) / 1000);
  const nodes: CpuNode[] = [];
  let truncated = false;
  if (root !== undefined) {
    const rootTotal = totalOf(root.id);
    const floor = rootTotal / 1000;
    const maxNodes = options.maxNodes ?? 3000;
    // Depth first, the heaviest children first, so that a cut keeps what matters.
    const queue: { id: number; parent: number }[] = [{ id: root.id, parent: -1 }];
    while (queue.length > 0) {
      const { id, parent } = queue.pop() as { id: number; parent: number };
      const node = byId.get(id);
      if (node === undefined) continue;
      const nodeTotal = totalOf(id);
      if (parent !== -1 && (nodeTotal <= floor || nodes.length >= maxNodes)) {
        truncated = true;
        continue;
      }
      const index = nodes.length;
      nodes.push(describeNode(node.callFrame, parent, self.get(id) ?? 0, nodeTotal, options));
      // Popped from the end: the heaviest first, and between equals the first called.
      const children = [...(node.children ?? [])].reverse().sort((a, b) => totalOf(a) - totalOf(b));
      for (const child of children) queue.push({ id: child, parent: index });
    }
  }
  return {
    intervalUs: options.intervalUs,
    durationMs: round(durationMs),
    samples: samples.length,
    nodes,
    hot: [...hot.values()].sort((a, b) => b.selfMs - a.selfMs).slice(0, options.maxHot ?? 25),
    categories,
    ...(truncated ? { truncated: true } : {}),
    ...(options.concurrent === undefined || options.concurrent === 0
      ? {}
      : { concurrent: options.concurrent }),
  };
}

function describeNode(
  frame: V8CpuProfile['nodes'][number]['callFrame'],
  parent: number,
  selfMs: number,
  totalMs: number,
  options: CpuProfileOptions,
): CpuNode {
  const special = SPECIAL.get(frame.functionName);
  const where =
    special !== undefined || frame.url === ''
      ? { category: special ?? (parent === -1 ? 'program' : 'node') }
      : options.describe(frame.url);
  const name =
    frame.functionName !== '' ? frame.functionName : parent === -1 ? '(root)' : '(anonymous)';
  return {
    parent,
    name,
    ...(where.file === undefined ? {} : { file: where.file }),
    ...(where.file === undefined || frame.lineNumber < 0 ? {} : { line: frame.lineNumber + 1 }),
    category: where.category,
    selfMs: round(selfMs),
    totalMs: round(totalMs),
  };
}

function round(ms: number): number {
  return Math.round(ms * 1000) / 1000;
}
