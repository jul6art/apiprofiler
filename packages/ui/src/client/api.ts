import type { Profile, ProfileHeader } from '@apiprofiler/core';

function meta(name: string): string {
  return document.querySelector<HTMLMetaElement>(`meta[name="${name}"]`)?.content ?? '';
}

/** Path of the profiler, as the server rendered it into the page. */
export const BASE: string = meta('apiprofiler-base') || '/_profiler';
export const IDE: string = meta('apiprofiler-ide') || 'vscode';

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
