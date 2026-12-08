import type {
  DbCollector,
  ExceptionCollector,
  HttpClientCollector,
  LogsCollector,
} from './collectors.ts';
import type { AlertCode, CustomAlertCode, Profile, ProfileCounts } from './profile.ts';

/** What changed between two profiles: the proof that a change of code did what it should. */
export interface ProfileComparison {
  readonly durationMs: { readonly base: number; readonly head: number; readonly change: number };
  readonly status: { readonly base?: number; readonly head?: number };
  /** Each count of the summaries, on both sides. */
  readonly counts: Readonly<
    Record<string, { readonly base: number | undefined; readonly head: number | undefined }>
  >;
  /** Normalized queries run more often in the head, and how many more times. */
  readonly queriesAdded: readonly { readonly query: string; readonly count: number }[];
  readonly queriesRemoved: readonly { readonly query: string; readonly count: number }[];
  /** Outgoing calls (method and URL without its query) made more often in the head. */
  readonly callsAdded: readonly { readonly call: string; readonly count: number }[];
  readonly callsRemoved: readonly { readonly call: string; readonly count: number }[];
  /** Warnings and errors logged in the head only. */
  readonly newLogs: readonly string[];
  readonly newExceptions: readonly string[];
  readonly alertsAdded: readonly (AlertCode | CustomAlertCode)[];
  readonly alertsRemoved: readonly (AlertCode | CustomAlertCode)[];
}

/** Compares two profiles, the head against the base. */
export function compareProfiles(base: Profile, head: Profile): ProfileComparison {
  const [queriesAdded, queriesRemoved] = difference(
    tally(base, (profile) =>
      ((profile.collectors['db'] as DbCollector | undefined)?.queries ?? []).map(
        (query) => query.normalized,
      ),
    ),
    tally(head, (profile) =>
      ((profile.collectors['db'] as DbCollector | undefined)?.queries ?? []).map(
        (query) => query.normalized,
      ),
    ),
  );
  const calls = (profile: Profile): string[] =>
    ((profile.collectors['httpClient'] as HttpClientCollector | undefined)?.calls ?? []).map(
      (call) => `${call.method} ${call.url.split('?')[0]}`,
    );
  const [callsAdded, callsRemoved] = difference(tally(base, calls), tally(head, calls));
  const baseLogs = new Set(messages(base));
  const baseErrors = new Set(errors(base));
  const baseAlerts = new Set(base.summary.alerts);
  const headAlerts = new Set(head.summary.alerts);
  const names = new Set([
    ...Object.keys(base.summary.counts),
    ...Object.keys(head.summary.counts),
  ]) as Set<keyof ProfileCounts>;
  return {
    durationMs: {
      base: base.durationMs,
      head: head.durationMs,
      change: Math.round((head.durationMs - base.durationMs) * 1000) / 1000,
    },
    status: {
      ...(base.summary.status === undefined ? {} : { base: base.summary.status }),
      ...(head.summary.status === undefined ? {} : { head: head.summary.status }),
    },
    counts: Object.fromEntries(
      [...names].map((name) => [
        name,
        { base: base.summary.counts[name], head: head.summary.counts[name] },
      ]),
    ),
    queriesAdded: queriesAdded.map(([query, count]) => ({ query, count })),
    queriesRemoved: queriesRemoved.map(([query, count]) => ({ query, count })),
    callsAdded: callsAdded.map(([call, count]) => ({ call, count })),
    callsRemoved: callsRemoved.map(([call, count]) => ({ call, count })),
    newLogs: [...new Set(messages(head))].filter((message) => !baseLogs.has(message)),
    newExceptions: [...new Set(errors(head))].filter((error) => !baseErrors.has(error)),
    alertsAdded: [...headAlerts].filter((code) => !baseAlerts.has(code)),
    alertsRemoved: [...baseAlerts].filter((code) => !headAlerts.has(code)),
  };
}

function tally(profile: Profile, keys: (profile: Profile) => string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const key of keys(profile)) counts.set(key, (counts.get(key) ?? 0) + 1);
  return counts;
}

/** What the head has more of, and what it has less of, in the order first seen. */
function difference(
  base: Map<string, number>,
  head: Map<string, number>,
): [[string, number][], [string, number][]] {
  const added: [string, number][] = [];
  const removed: [string, number][] = [];
  for (const key of new Set([...base.keys(), ...head.keys()])) {
    const change = (head.get(key) ?? 0) - (base.get(key) ?? 0);
    if (change > 0) added.push([key, change]);
    if (change < 0) removed.push([key, -change]);
  }
  return [added, removed];
}

function messages(profile: Profile): string[] {
  return ((profile.collectors['logs'] as LogsCollector | undefined)?.entries ?? [])
    .filter((entry) => entry.level !== 'debug' && entry.level !== 'info' && entry.level !== 'log')
    .map((entry) => `${entry.level}: ${entry.message}`);
}

function errors(profile: Profile): string[] {
  return ((profile.collectors['exception'] as ExceptionCollector | undefined)?.errors ?? []).map(
    (error) => `${error.name}: ${error.message}`,
  );
}
