/**
 * The profile document, version 1.
 *
 * A profile is stored in two parts: its header (everything up to `app`), small and read by the
 * list, the toolbar and the MCP server; and its data (`collectors`, `spans`, `alerts`), read when
 * a profile is opened.
 */

import type { CustomSummary } from './collectors.ts';

/** Version of the profile schema written by this package. */
export const SCHEMA_VERSION = 1;

/** What produced a profile. */
export type ProfileType = 'request' | 'command' | 'job' | 'schedule';

/** The profile types, in display order. */
export const PROFILE_TYPES: readonly ProfileType[] = ['request', 'command', 'job', 'schedule'];

/** Codes of the alerts raised when a profile is closed. */
export type AlertCode =
  | 'n+1'
  | 'duplicate-query'
  | 'slow-query'
  | 'resolver-loop'
  | 'http-loop'
  | 'duplicate-http-call'
  | 'cache-loop'
  | 'llm-duplicate'
  | 'llm-loop'
  | 'large-response'
  | 'missing-translation'
  | 'pending-migrations'
  | 'event-loop-blocked'
  | 'profiler-overhead'
  | 'unhandled-rejection'
  | 'error-log'
  | 'deprecation'
  | 'incomplete';

/** The alert codes, in the order alerts are reported. */
export const ALERT_CODES: readonly AlertCode[] = [
  'n+1',
  'duplicate-query',
  'slow-query',
  'resolver-loop',
  'http-loop',
  'duplicate-http-call',
  'cache-loop',
  'llm-duplicate',
  'llm-loop',
  'large-response',
  'missing-translation',
  'pending-migrations',
  'event-loop-blocked',
  'profiler-overhead',
  'unhandled-rejection',
  'error-log',
  'deprecation',
  'incomplete',
];

export type AlertSeverity = 'warning' | 'error';

/** A place in the source code. */
export interface CodeLocation {
  readonly file: string;
  readonly line: number;
  readonly column?: number;
  readonly function?: string;
}

/** A finding of the analysis run when a profile is closed. */
/** The code of an alert a custom collector raises: its name, a slash, its own code. */
export type CustomAlertCode = `${string}/${string}`;

export interface Alert {
  readonly code: AlertCode | CustomAlertCode;
  readonly severity: AlertSeverity;
  /** A sentence built from the data only: the same profile always gives the same message. */
  readonly message: string;
  /** The data behind the alert, for instance the repeated query and its count. */
  readonly evidence: Readonly<Record<string, unknown>>;
  readonly origin?: CodeLocation;
}

/** Counters shown by the toolbar, the list and the MCP server. */
export interface ProfileCounts {
  readonly queries: number;
  readonly queryTimeMs: number;
  readonly httpCalls: number;
  readonly httpCallTimeMs: number;
  readonly logErrors: number;
  readonly logWarnings: number;
  readonly exceptions: number;
  readonly dumps: number;
  readonly cacheCalls: number;
  readonly messages: number;
  readonly mails: number;
  /** Transitions of state machines; absent before 1.1. */
  readonly transitions?: number;
  /** Translation keys used, and those missing in the locale asked for; absent before 1.1. */
  readonly translations?: number;
  readonly missingTranslations?: number;
  /** Messages of realtime connections, received and sent; absent before 1.1. */
  readonly realtime?: number;
  /** Notifications sent through a provider's API (SMS, chat, push, e-mail); absent before 1.1. */
  readonly notifications?: number;
  /** Calls to a language model; absent from the profiles of 1.0. */
  readonly llmCalls?: number;
  /** Their input and output tokens. */
  readonly llmTokens?: number;
}

export interface ProfileSummary {
  readonly method?: string;
  readonly url?: string;
  readonly status?: number;
  readonly route?: string;
  readonly handler?: string;
  /** Client address of a request. */
  readonly ip?: string;
  /** Name of a command, job or schedule. */
  readonly name?: string;
  /** Exit code of a command. */
  readonly exitCode?: number;
  /** The user the request was made as, in short. */
  readonly user?: string;
  /** The profile of the redirect that sent the client to this request. */
  readonly redirectedFrom?: string;
  readonly counts: ProfileCounts;
  readonly alerts: readonly (AlertCode | CustomAlertCode)[];
  /** What the custom collectors say of their entries, by name. */
  readonly custom?: Readonly<Record<string, CustomSummary>>;
  /** Data was left out of this profile; its `incomplete` alert says what. */
  readonly incomplete?: boolean;
}

export interface AppInfo {
  readonly name: string;
  readonly pid: number;
  readonly runtime: { readonly name: string; readonly version: string };
  readonly framework?: { readonly name: string; readonly version: string };
}

/** The part of a profile that the list reads. */
export interface ProfileHeader {
  readonly token: string;
  readonly schemaVersion: number;
  readonly type: ProfileType;
  readonly traceId: string | null;
  readonly parentToken: string | null;
  /** Start time, ISO 8601. */
  readonly startedAt: string;
  readonly durationMs: number;
  readonly summary: ProfileSummary;
  readonly app: AppInfo;
}

export type SpanCategory =
  | 'request'
  | 'middleware'
  | 'db'
  | 'cache'
  | 'http-client'
  | 'queue'
  | 'section'
  | 'other';

export type SpanKind = 'internal' | 'server' | 'client' | 'producer' | 'consumer';

export type AttributeValue = string | number | boolean | readonly (string | number | boolean)[];

/** A span of the timeline. Times are milliseconds from the start of the profile. */
export interface SpanRecord {
  readonly id: string;
  readonly parentId: string | null;
  readonly name: string;
  readonly kind: SpanKind;
  readonly category: SpanCategory;
  readonly start: number;
  readonly duration: number;
  readonly status: 'unset' | 'ok' | 'error';
  readonly attributes?: Readonly<Record<string, AttributeValue>>;
}

/** The data part of a profile. */
export interface ProfileData {
  readonly collectors: Readonly<Record<string, unknown>>;
  readonly spans: readonly SpanRecord[];
  readonly alerts: readonly Alert[];
}

export interface Profile extends ProfileHeader, ProfileData {}

/** Splits a profile into the two parts that are stored apart. */
export function splitProfile(profile: Profile): { header: ProfileHeader; data: ProfileData } {
  const { collectors, spans, alerts, ...header } = profile;
  return { header, data: { collectors, spans, alerts } };
}

/** Counters of an empty profile. */
export function emptyCounts(): ProfileCounts {
  return {
    queries: 0,
    queryTimeMs: 0,
    httpCalls: 0,
    httpCallTimeMs: 0,
    logErrors: 0,
    logWarnings: 0,
    exceptions: 0,
    dumps: 0,
    cacheCalls: 0,
    messages: 0,
    mails: 0,
  };
}
