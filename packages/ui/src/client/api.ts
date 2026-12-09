import type { Profile, ProfileComparison, ProfileHeader } from '@apiprofiler/core';

function meta(name: string): string {
  return document.querySelector<HTMLMetaElement>(`meta[name="${name}"]`)?.content ?? '';
}

/** Path of the profiler, as the server rendered it into the page. */
export const BASE: string = meta('apiprofiler-base') || '/_profiler';
export const IDE: string = meta('apiprofiler-ide') || 'vscode';
/** The application turned the actions on (`mcp.actions`): queries can be explained. */
export const CAN_EXPLAIN: boolean = meta('apiprofiler-actions').split(' ').includes('explain');
/** The application turned the actions on: requests can be replayed. */
export const CAN_REPLAY: boolean = meta('apiprofiler-actions').split(' ').includes('replay');

/** Sends a recorded request again, without its cookies and authorization; its new profile. */
export async function replayProfile(
  token: string,
  cpu = false,
): Promise<{ token?: string; status: number; durationMs: number; leftOut: string[] }> {
  const response = await fetch(`${BASE}/api/profiles/${token}/replay${cpu ? '?cpu=1' : ''}`, {
    method: 'POST',
    headers: { accept: 'application/json' },
  });
  const body = (await response.json().catch(() => ({}))) as {
    token?: string;
    status?: number;
    durationMs?: number;
    leftOut?: string[];
    error?: string;
  };
  if (!response.ok || body.status === undefined)
    throw new Error(body.error ?? `The request could not be replayed (${response.status}).`);
  return {
    ...(body.token === undefined ? {} : { token: body.token }),
    status: body.status,
    durationMs: body.durationMs ?? 0,
    leftOut: body.leftOut ?? [],
  };
}

/** The plan of a recorded query, from the application's database. */
export async function explainQuery(token: string, queryId: number): Promise<string> {
  const response = await fetch(`${BASE}/api/profiles/${token}/queries/${queryId}/explain`, {
    method: 'POST',
    headers: { accept: 'application/json' },
  });
  const body = (await response.json().catch(() => ({}))) as { plan?: string; error?: string };
  if (!response.ok || body.plan === undefined)
    throw new Error(body.error ?? `The query could not be explained (${response.status}).`);
  return body.plan;
}

export async function listProfiles(params: URLSearchParams): Promise<ProfileHeader[]> {
  const response = await fetch(`${BASE}/api/profiles?${params.toString()}`, {
    headers: { accept: 'application/json' },
  });
  if (!response.ok) throw new Error(`The list could not be read (${response.status}).`);
  return (await response.json()) as ProfileHeader[];
}

export type ProfileResult =
  | { readonly kind: 'found'; readonly profile: Profile }
  | { readonly kind: 'pending' }
  | { readonly kind: 'missing'; readonly message: string };

export async function readProfile(token: string): Promise<ProfileResult> {
  const response = await fetch(`${BASE}/api/profiles/${token}`, {
    headers: { accept: 'application/json' },
  });
  if (response.ok) return { kind: 'found', profile: (await response.json()) as Profile };
  const body = (await response.json().catch(() => ({}))) as { error?: string; pending?: boolean };
  if (body.pending === true) return { kind: 'pending' };
  return {
    kind: 'missing',
    message: body.error ?? `The profile could not be read (${response.status}).`,
  };
}

export async function childProfiles(token: string): Promise<ProfileHeader[]> {
  const response = await fetch(`${BASE}/api/profiles/${token}/children`, {
    headers: { accept: 'application/json' },
  });
  return response.ok ? ((await response.json()) as ProfileHeader[]) : [];
}

/** The header of a profile: its summary, without its panels. */
export async function readHeader(token: string): Promise<ProfileHeader> {
  const response = await fetch(`${BASE}/api/profiles/${token}/summary`, {
    headers: { accept: 'application/json' },
  });
  const body = (await response.json().catch(() => ({}))) as ProfileHeader & { error?: string };
  if (!response.ok)
    throw new Error(body.error ?? `The profile could not be read (${response.status}).`);
  return body;
}

/** What changed between two profiles, the head against the base. */
export async function compareProfiles(
  base: string,
  head: string,
): Promise<ProfileComparison & { base: ProfileHeader; head: ProfileHeader }> {
  const query = new URLSearchParams({ base, head });
  const response = await fetch(`${BASE}/api/compare?${query.toString()}`, {
    headers: { accept: 'application/json' },
  });
  const body = (await response.json().catch(() => ({}))) as ProfileComparison & {
    base: ProfileHeader;
    head: ProfileHeader;
    error?: string;
  };
  if (!response.ok)
    throw new Error(body.error ?? `The profiles could not be compared (${response.status}).`);
  return body;
}
