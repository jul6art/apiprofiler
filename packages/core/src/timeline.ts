import type { SpanRecord } from './profile.ts';

/**
 * Time spent per span category, each span counting only the time not covered by its children,
 * so that the categories add up to the time the spans cover.
 */
export function categoryTimes(spans: readonly SpanRecord[]): Record<string, number> {
  const children = new Map<string, SpanRecord[]>();
  for (const span of spans) {
    if (span.parentId === null) continue;
    const list = children.get(span.parentId);
    if (list === undefined) children.set(span.parentId, [span]);
    else list.push(span);
  }

  const times: Record<string, number> = {};
  for (const span of spans) {
    const covered = coveredTime(span, children.get(span.id) ?? []);
    const self = Math.max(0, span.duration - covered);
    times[span.category] = round3((times[span.category] ?? 0) + self);
  }
  return times;
}

/** Length of the union of the children's intervals, clipped to the parent. */
function coveredTime(parent: SpanRecord, children: readonly SpanRecord[]): number {
  const parentEnd = parent.start + parent.duration;
  const intervals = children
    .map(
      (child) =>
        [
          Math.max(child.start, parent.start),
          Math.min(child.start + child.duration, parentEnd),
        ] as const,
    )
    .filter(([start, end]) => end > start)
    .sort((a, b) => a[0] - b[0]);

  let covered = 0;
  let currentStart = Number.NEGATIVE_INFINITY;
  let currentEnd = Number.NEGATIVE_INFINITY;
  for (const [start, end] of intervals) {
    if (start > currentEnd) {
      if (currentEnd > currentStart) covered += currentEnd - currentStart;
      currentStart = start;
      currentEnd = end;
    } else if (end > currentEnd) {
      currentEnd = end;
    }
  }
  if (currentEnd > currentStart) covered += currentEnd - currentStart;
  return covered;
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}
