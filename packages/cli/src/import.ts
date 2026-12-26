import { readFile } from 'node:fs/promises';
import type { Profile, ProfileStorage } from '@apiprofiler/core';
import { createTokenGenerator, PROFILE_TYPES, SCHEMA_VERSION } from '@apiprofiler/core';

/** Why a value is not a profile this version can read; undefined when it is one. */
export function notAProfile(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null) return 'it is not a JSON object';
  const profile = value as Partial<Profile>;
  if (typeof profile.schemaVersion !== 'number') return 'it has no schemaVersion';
  if (profile.schemaVersion > SCHEMA_VERSION)
    return `it was written by a newer profiler (schema ${profile.schemaVersion})`;
  if (typeof profile.token !== 'string') return 'it has no token';
  if (!(PROFILE_TYPES as readonly unknown[]).includes(profile.type)) return 'its type is unknown';
  if (typeof profile.summary !== 'object' || profile.summary === null) return 'it has no summary';
  if (typeof profile.collectors !== 'object' || profile.collectors === null)
    return 'it has no collectors';
  if (!Array.isArray(profile.spans) || !Array.isArray(profile.alerts))
    return 'it has no spans or alerts';
  return undefined;
}

/**
 * Puts profile files (a profiler's Download) in the project's folder, where the UI and the MCP
 * server read them. Each gets a new token: tokens tell the age of a profile, and an old one would
 * be the first the retention removes; its parent stays where it came from. So does the port of the
 * application: on this machine it may be another service's, and a replay would go there.
 */
export async function importProfiles(
  storage: ProfileStorage,
  files: readonly string[],
  write: (line: string) => void,
): Promise<number> {
  const token = createTokenGenerator();
  let failed = 0;
  for (const file of files) {
    let value: unknown;
    try {
      value = JSON.parse(await readFile(file, 'utf8'));
    } catch (error) {
      write(`${file}: not read, ${error instanceof Error ? error.message : String(error)}`);
      failed++;
      continue;
    }
    const problem = notAProfile(value);
    if (problem !== undefined) {
      write(`${file}: not a profile, ${problem}`);
      failed++;
      continue;
    }
    const profile = value as Profile;
    const imported: Profile = {
      ...profile,
      token: token(),
      parentToken: null,
      collectors: withoutPort(profile.collectors),
    };
    await storage.write(imported);
    write(`${file}: profile ${profile.token} imported as ${imported.token}`);
  }
  return failed === 0 ? 0 : 1;
}

function withoutPort(collectors: Profile['collectors']): Profile['collectors'] {
  const request = collectors['request'];
  if (typeof request !== 'object' || request === null) return collectors;
  const { port: _port, ...rest } = request as Record<string, unknown>;
  return { ...collectors, request: rest };
}
