import type { AlertCode, Profile, ProfileHeader, ProfileType } from './profile.ts';
import { isProfileToken, tokenTime } from './token.ts';

/** Filters of a profile search. Every filter that is set must match. */
export interface ProfileQuery {
  readonly type?: ProfileType;
  readonly method?: string;
  /** Case-insensitive part of the URL. */
  readonly urlContains?: string;
  readonly status?: number;
  readonly minStatus?: number;
  readonly maxStatus?: number;
  readonly minDurationMs?: number;
  /** `true`: any alert; a code: that alert. */
  readonly hasAlert?: boolean | AlertCode;
  readonly ip?: string;
  readonly parentToken?: string;
  /** Profiles created at or after this time, in milliseconds since the epoch. */
  readonly since?: number;
  /** Profiles created before this time, in milliseconds since the epoch. */
  readonly until?: number;
  /** Profiles older than this token: the cursor of the next page. */
  readonly before?: string;
  /** At most this many profiles, newest first. Defaults to 50, capped at 500. */
  readonly limit?: number;
}

export const DEFAULT_LIST_LIMIT = 50;
export const MAX_LIST_LIMIT = 500;

/** Where profiles are kept. Profiles are listed newest first. */
export interface ProfileStorage {
  write(profile: Profile): Promise<void>;
  /** Writes before the process exits; storages that cannot do it leave it out. */
  writeSync?(profile: Profile): void;
  read(token: string): Promise<Profile | undefined>;
  readHeader(token: string): Promise<ProfileHeader | undefined>;
  list(query?: ProfileQuery): Promise<ProfileHeader[]>;
  /** Removes the profiles beyond the retention; returns how many were removed. */
  prune(): Promise<number>;
  clear(): Promise<void>;
}

export interface Retention {
  readonly maxProfiles: number;
  readonly maxAgeMs: number;
}

export const DEFAULT_RETENTION: Retention = { maxProfiles: 500, maxAgeMs: 24 * 60 * 60 * 1000 };

/** The limit of a query, within bounds. */
export function listLimit(query: ProfileQuery): number {
  const limit = query.limit ?? DEFAULT_LIST_LIMIT;
  if (!Number.isFinite(limit) || limit < 1) return 1;
  return Math.min(Math.floor(limit), MAX_LIST_LIMIT);
}

/** Tells whether a token can match the time filters of a query, before its header is read. */
export function tokenMatches(token: string, query: ProfileQuery): boolean {
  if (query.before !== undefined && !(token < query.before)) return false;
  if (query.since !== undefined || query.until !== undefined) {
    const time = tokenTime(token);
    if (query.since !== undefined && time < query.since) return false;
    if (query.until !== undefined && time >= query.until) return false;
  }
  return true;
}

/** Tells whether a profile header matches a query. */
/**
 * A profile's header from its stored text, or nothing when the text is not one: a file damaged,
 * emptied, edited by hand or written under another name. Listing and reading rely on what is
 * checked here; a header that fails is left out instead of failing the whole list.
 */
export function parseHeader(text: string, token: string): ProfileHeader | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof value !== 'object' || value === null) return undefined;
  const header = value as { readonly [key: string]: unknown };
  const summary = header['summary'] as { readonly [key: string]: unknown } | null | undefined;
  return header['token'] === token &&
    typeof header['startedAt'] === 'string' &&
    typeof header['durationMs'] === 'number' &&
    typeof summary === 'object' &&
    summary !== null &&
    Array.isArray(summary['alerts']) &&
    typeof summary['counts'] === 'object' &&
    summary['counts'] !== null
    ? (value as ProfileHeader)
    : undefined;
}

export function headerMatches(header: ProfileHeader, query: ProfileQuery): boolean {
  const { summary } = header;
  if (!tokenMatches(header.token, query)) return false;
  if (query.type !== undefined && header.type !== query.type) return false;
  if (query.method !== undefined && summary.method?.toUpperCase() !== query.method.toUpperCase()) {
    return false;
  }
  if (
    query.urlContains !== undefined &&
    !(summary.url ?? '').toLowerCase().includes(query.urlContains.toLowerCase())
  ) {
    return false;
  }
  const status = summary.status;
  if (query.status !== undefined && status !== query.status) return false;
  if (query.minStatus !== undefined && (status === undefined || status < query.minStatus))
    return false;
  if (query.maxStatus !== undefined && (status === undefined || status > query.maxStatus))
    return false;
  if (query.minDurationMs !== undefined && header.durationMs < query.minDurationMs) return false;
  if (query.hasAlert === true && summary.alerts.length === 0) return false;
  if (query.hasAlert === false && summary.alerts.length > 0) return false;
  if (typeof query.hasAlert === 'string' && !summary.alerts.includes(query.hasAlert)) return false;
  if (query.ip !== undefined && summary.ip !== query.ip) return false;
  if (query.parentToken !== undefined && header.parentToken !== query.parentToken) return false;
  return true;
}

/** Throws unless the value is a profile token: tokens name files. */
export function assertToken(token: unknown): asserts token is string {
  if (!isProfileToken(token)) {
    throw new TypeError(`Not a profile token: ${JSON.stringify(token)}`);
  }
}
