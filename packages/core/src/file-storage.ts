import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { gunzip, gzip, gzipSync } from 'node:zlib';
import type { Profile, ProfileData, ProfileHeader } from './profile.ts';
import { splitProfile } from './profile.ts';
import type { ProfileQuery, ProfileStorage, Retention } from './storage.ts';
import {
  DEFAULT_RETENTION,
  headerMatches,
  listLimit,
  parseHeader,
  tokenMatches,
} from './storage.ts';
import { isProfileToken, tokenTime } from './token.ts';

const gzipAsync = promisify(gzip);
const gunzipAsync = promisify(gunzip);

const HEADER_FILE = /^([0-9a-z]{14})\.json$/;
const ANY_FILE = /^([0-9a-z]{14})\.(?:json|data\.json\.gz)$/;
const TEMPORARY_FILE = /\.tmp-[0-9a-f]+$/;

/** Name of the profile folder. */
export const PROFILE_DIRECTORY = '.apiprofiler';

export interface FileStorageOptions {
  /** The profile folder. Defaults to `resolveProfileDirectory()`. */
  readonly directory?: string;
  readonly retention?: Partial<Retention>;
  readonly now?: () => number;
  /** Minimum time between two prunes after writes, in milliseconds. */
  readonly pruneIntervalMs?: number;
}

/**
 * Stores each profile in two files of the profile folder: `<token>.json`, its header, and
 * `<token>.data.json.gz`, its data. Each file has one writer and is renamed into place, so
 * several processes share the folder without a lock; the header is written last, so a header
 * on disk means a complete profile.
 */
export class FileStorage implements ProfileStorage {
  readonly directory: string;
  readonly #retention: Retention;
  readonly #now: () => number;
  readonly #pruneIntervalMs: number;
  #lastPrune = 0;
  #pruning: Promise<number> | undefined;
  #created = false;

  constructor(options: FileStorageOptions = {}) {
    this.directory = resolve(options.directory ?? resolveProfileDirectory());
    this.#retention = { ...DEFAULT_RETENTION, ...options.retention };
    this.#now = options.now ?? Date.now;
    this.#pruneIntervalMs = options.pruneIntervalMs ?? 1000;
  }

  async write(profile: Profile): Promise<void> {
    const { token } = profile;
    if (!isProfileToken(token))
      throw new TypeError(`Not a profile token: ${JSON.stringify(token)}`);
    const { header, data } = splitProfile(profile);
    await this.#ensureDirectory();
    await this.#writeAtomic(this.#dataPath(token), await gzipAsync(JSON.stringify(data)));
    await this.#writeAtomic(this.#headerPath(token), JSON.stringify(header));
    this.#schedulePrune();
  }

  writeSync(profile: Profile): void {
    const { token } = profile;
    if (!isProfileToken(token))
      throw new TypeError(`Not a profile token: ${JSON.stringify(token)}`);
    const { header, data } = splitProfile(profile);
    mkdirSync(this.directory, { recursive: true });
    for (const [path, content] of [
      [this.#dataPath(token), gzipSync(JSON.stringify(data))],
      [this.#headerPath(token), JSON.stringify(header)],
    ] as const) {
      const temporary = `${path}.tmp-${randomBytes(4).toString('hex')}`;
      writeFileSync(temporary, content);
      renameSync(temporary, path);
    }
  }

  async read(token: string): Promise<Profile | undefined> {
    const header = await this.readHeader(token);
    if (header === undefined) return undefined;
    let data: ProfileData;
    try {
      data = JSON.parse(
        (await gunzipAsync(await readFile(this.#dataPath(token)))).toString('utf8'),
      ) as ProfileData;
      if (typeof data !== 'object' || data === null || Array.isArray(data))
        throw new SyntaxError('Not the data of a profile');
    } catch {
      // Pruned between the two reads, or damaged: the header is still worth showing.
      return {
        ...header,
        summary: { ...header.summary, incomplete: true },
        collectors: {},
        spans: [],
        alerts: [],
      };
    }
    return { ...header, ...data };
  }

  async readHeader(token: string): Promise<ProfileHeader | undefined> {
    if (!isProfileToken(token)) return undefined;
    let text: string;
    try {
      text = await readFile(this.#headerPath(token), 'utf8');
    } catch {
      // Pruned meanwhile, or no file to read under that name (a folder, a file not readable).
      return undefined;
    }
    return parseHeader(text, token);
  }

  async list(query: ProfileQuery = {}): Promise<ProfileHeader[]> {
    const limit = listLimit(query);
    const tokens = (await this.#files())
      .map((name) => HEADER_FILE.exec(name)?.[1])
      .filter((token): token is string => token !== undefined && tokenMatches(token, query))
      .sort()
      .reverse();

    const headers: ProfileHeader[] = [];
    for (const token of tokens) {
      const header = await this.readHeader(token);
      if (header === undefined || !headerMatches(header, query)) continue;
      headers.push(header);
      if (headers.length >= limit) break;
    }
    return headers;
  }

  prune(): Promise<number> {
    this.#pruning ??= this.#prune().finally(() => {
      this.#pruning = undefined;
    });
    return this.#pruning;
  }

  async clear(): Promise<void> {
    for (const name of await this.#files()) {
      if (ANY_FILE.test(name)) await removeFile(join(this.directory, name));
    }
  }

  #headerPath(token: string): string {
    return join(this.directory, `${token}.json`);
  }

  #dataPath(token: string): string {
    return join(this.directory, `${token}.data.json.gz`);
  }

  async #ensureDirectory(): Promise<void> {
    if (this.#created && existsSync(this.directory)) return;
    await mkdir(this.directory, { recursive: true });
    this.#created = true;
  }

  async #writeAtomic(path: string, content: string | Uint8Array): Promise<void> {
    const temporary = `${path}.tmp-${randomBytes(4).toString('hex')}`;
    try {
      await writeFile(temporary, content);
      await rename(temporary, path);
    } catch (error) {
      await rm(temporary, { force: true });
      throw error;
    }
  }

  async #files(): Promise<string[]> {
    try {
      return await readdir(this.directory);
    } catch (error) {
      if (isMissing(error)) return [];
      throw error;
    }
  }

  #schedulePrune(): void {
    const now = this.#now();
    if (now - this.#lastPrune < this.#pruneIntervalMs) return;
    this.#lastPrune = now;
    this.prune().catch(() => {
      // Another process may prune the same folder: a failed prune is retried after a later write.
    });
  }

  async #prune(): Promise<number> {
    const names = await this.#files();
    const tokens = [
      ...new Set(
        names.map((name) => ANY_FILE.exec(name)?.[1]).filter((token) => token !== undefined),
      ),
    ].sort();
    const oldest = this.#now() - this.#retention.maxAgeMs;
    const excess = tokens.length - this.#retention.maxProfiles;
    let removed = 0;

    for (const [index, token] of tokens.entries()) {
      if (index >= excess && tokenTime(token) >= oldest) break;
      // Header first: a profile without its header is no longer listed.
      await removeFile(this.#headerPath(token));
      await removeFile(this.#dataPath(token));
      removed++;
    }

    // Temporary files of a process that died while writing.
    for (const name of names) {
      if (!TEMPORARY_FILE.test(name)) continue;
      const path = join(this.directory, name);
      try {
        if (this.#now() - (await stat(path)).mtimeMs > 60_000) await removeFile(path);
      } catch (error) {
        if (!isMissing(error)) throw error;
      }
    }
    return removed;
  }
}

/**
 * The profile folder of the project: `APIPROFILER_DIR` when set, otherwise `.apiprofiler/`
 * next to the nearest `package.json` above the working directory.
 */
export function resolveProfileDirectory(
  cwd: string = process.cwd(),
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const override = env['APIPROFILER_DIR'];
  if (override !== undefined && override !== '') return resolve(cwd, override);
  return join(findProjectRoot(cwd), PROFILE_DIRECTORY);
}

/** The nearest folder above `cwd` that holds a `package.json`, or `cwd` itself. */
export function findProjectRoot(cwd: string = process.cwd()): string {
  let directory = resolve(cwd);
  for (;;) {
    if (existsSync(join(directory, 'package.json'))) return directory;
    const parent = dirname(directory);
    if (parent === directory) return resolve(cwd);
    directory = parent;
  }
}

async function removeFile(path: string): Promise<void> {
  try {
    await unlink(path);
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
}

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT';
}
