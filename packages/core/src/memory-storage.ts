import type { Profile, ProfileHeader } from './profile.ts';
import { splitProfile } from './profile.ts';
import type { ProfileQuery, ProfileStorage, Retention } from './storage.ts';
import { DEFAULT_RETENTION, headerMatches, listLimit } from './storage.ts';
import { isProfileToken, tokenTime } from './token.ts';

export interface MemoryStorageOptions {
  readonly retention?: Partial<Retention>;
  readonly now?: () => number;
}

/** Keeps profiles in memory: for tests, and for processes that must not touch the disk. */
export class MemoryStorage implements ProfileStorage {
  readonly #profiles = new Map<string, Profile>();
  readonly #retention: Retention;
  readonly #now: () => number;

  constructor(options: MemoryStorageOptions = {}) {
    this.#retention = { ...DEFAULT_RETENTION, ...options.retention };
    this.#now = options.now ?? Date.now;
  }

  async write(profile: Profile): Promise<void> {
    this.writeSync(profile);
  }

  writeSync(profile: Profile): void {
    this.#profiles.set(profile.token, structuredClone(profile));
    this.#prune();
  }

  async read(token: string): Promise<Profile | undefined> {
    const profile = isProfileToken(token) ? this.#profiles.get(token) : undefined;
    return profile === undefined ? undefined : structuredClone(profile);
  }

  async readHeader(token: string): Promise<ProfileHeader | undefined> {
    const profile = isProfileToken(token) ? this.#profiles.get(token) : undefined;
    return profile === undefined ? undefined : structuredClone(splitProfile(profile).header);
  }

  async list(query: ProfileQuery = {}): Promise<ProfileHeader[]> {
    const limit = listLimit(query);
    const headers: ProfileHeader[] = [];
    for (const token of [...this.#profiles.keys()].sort().reverse()) {
      const header = splitProfile(this.#profiles.get(token) as Profile).header;
      if (!headerMatches(header, query)) continue;
      headers.push(structuredClone(header));
      if (headers.length >= limit) break;
    }
    return headers;
  }

  async prune(): Promise<number> {
    return this.#prune();
  }

  async clear(): Promise<void> {
    this.#profiles.clear();
  }

  #prune(): number {
    const tokens = [...this.#profiles.keys()].sort();
    const oldest = this.#now() - this.#retention.maxAgeMs;
    const excess = tokens.length - this.#retention.maxProfiles;
    let removed = 0;
    tokens.forEach((token, index) => {
      if (index < excess || tokenTime(token) < oldest) {
        this.#profiles.delete(token);
        removed++;
      }
    });
    return removed;
  }
}
