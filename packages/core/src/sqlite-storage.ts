import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { DatabaseSync, StatementSync } from 'node:sqlite';
import { promisify } from 'node:util';
import { gunzip, gzip, gzipSync } from 'node:zlib';
import type { FileStorageOptions } from './file-storage.ts';
import { FileStorage, resolveProfileDirectory } from './file-storage.ts';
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
import { isProfileToken } from './token.ts';

const gzipAsync = promisify(gzip);
const gunzipAsync = promisify(gunzip);

type Statements = Record<'insert' | 'header' | 'row' | 'list', StatementSync>;

/** The database file of a profile folder kept in SQLite. */
export const SQLITE_FILE = 'profiles.db';

export interface SqliteStorageOptions {
  /** The database file; `profiles.db` of the profile folder by default. */
  readonly file?: string;
  readonly retention?: Partial<Retention>;
  readonly now?: () => number;
}

/**
 * Keeps the profiles in one SQLite database, with Node's own `node:sqlite`: a row per profile,
 * its header as JSON and its data compressed, a file instead of two a profile. The database runs
 * in WAL mode, so the application writes while the CLI and the MCP server read. `node:sqlite` is
 * loaded only when this storage is used: Node 22 says it is experimental.
 */
export class SqliteStorage implements ProfileStorage {
  readonly file: string;
  readonly #retention: Retention;
  readonly #now: () => number;
  #db: DatabaseSync | undefined;
  #statements: Statements | undefined;

  constructor(options: SqliteStorageOptions = {}) {
    this.file = resolve(options.file ?? join(resolveProfileDirectory(), SQLITE_FILE));
    this.#retention = { ...DEFAULT_RETENTION, ...options.retention };
    this.#now = options.now ?? Date.now;
  }

  async write(profile: Profile): Promise<void> {
    const { header, data } = this.#split(profile);
    this.#insert(header, await gzipAsync(JSON.stringify(data)));
  }

  writeSync(profile: Profile): void {
    const { header, data } = this.#split(profile);
    this.#insert(header, gzipSync(JSON.stringify(data)));
  }

  async read(token: string): Promise<Profile | undefined> {
    if (!isProfileToken(token)) return undefined;
    const row = this.#use().row.get(token) as { header: string; data: Uint8Array } | undefined;
    if (row === undefined) return undefined;
    const header = parseHeader(row.header, token);
    if (header === undefined) return undefined;
    try {
      const data = JSON.parse((await gunzipAsync(row.data)).toString('utf8')) as ProfileData;
      if (typeof data !== 'object' || data === null || Array.isArray(data))
        throw new SyntaxError('Not the data of a profile');
      return { ...header, ...data };
    } catch {
      return {
        ...header,
        summary: { ...header.summary, incomplete: true },
        collectors: {},
        spans: [],
        alerts: [],
      };
    }
  }

  async readHeader(token: string): Promise<ProfileHeader | undefined> {
    if (!isProfileToken(token)) return undefined;
    const row = this.#use().header.get(token) as { header: string } | undefined;
    return row === undefined ? undefined : parseHeader(row.header, token);
  }

  async list(query: ProfileQuery = {}): Promise<ProfileHeader[]> {
    const limit = listLimit(query);
    const headers: ProfileHeader[] = [];
    // Newest first, as tokens sort by time; the query's filters on each header.
    const rows = this.#use().list.iterate(query.before ?? '￿') as Iterable<{
      token: string;
      header: string;
    }>;
    for (const row of rows) {
      if (!tokenMatches(row.token, query)) continue;
      const header = parseHeader(row.header, row.token);
      if (header === undefined || !headerMatches(header, query)) continue;
      headers.push(header);
      if (headers.length >= limit) break;
    }
    return headers;
  }

  async prune(): Promise<number> {
    const db = this.#open();
    const oldest = (this.#now() - this.#retention.maxAgeMs).toString(36).padStart(8, '0');
    const byAge = db.prepare('DELETE FROM profiles WHERE token < ?').run(oldest).changes;
    const byCount = db
      .prepare(
        'DELETE FROM profiles WHERE token NOT IN (SELECT token FROM profiles ORDER BY token DESC LIMIT ?)',
      )
      .run(this.#retention.maxProfiles).changes;
    return Number(byAge) + Number(byCount);
  }

  async clear(): Promise<void> {
    this.#open().exec('DELETE FROM profiles');
  }

  /** Closes the database; the next call opens it again. */
  close(): void {
    this.#db?.close();
    this.#db = undefined;
    this.#statements = undefined;
  }

  #split(profile: Profile): ReturnType<typeof splitProfile> {
    if (!isProfileToken(profile.token))
      throw new TypeError(`Not a profile token: ${JSON.stringify(profile.token)}`);
    return splitProfile(profile);
  }

  #insert(header: ProfileHeader, data: Uint8Array): void {
    this.#use().insert.run(header.token, JSON.stringify(header), data);
    // The retention, at most once a hundred writes: a delete over an index is cheap.
    if (Math.random() < 0.01) void this.prune();
  }

  #use(): Statements {
    const db = this.#open();
    this.#statements ??= {
      insert: db.prepare('INSERT OR REPLACE INTO profiles (token, header, data) VALUES (?, ?, ?)'),
      header: db.prepare('SELECT header FROM profiles WHERE token = ?'),
      row: db.prepare('SELECT header, data FROM profiles WHERE token = ?'),
      list: db.prepare('SELECT token, header FROM profiles WHERE token < ? ORDER BY token DESC'),
    };
    return this.#statements;
  }

  #open(): DatabaseSync {
    if (this.#db !== undefined) return this.#db;
    const sqlite = process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite');
    mkdirSync(dirname(this.file), { recursive: true });
    const db = new sqlite.DatabaseSync(this.file);
    db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS profiles (
        token TEXT PRIMARY KEY,
        header TEXT NOT NULL,
        data BLOB NOT NULL
      ) WITHOUT ROWID;
    `);
    this.#db = db;
    return db;
  }
}

export type StorageKind = 'files' | 'sqlite';

export interface ProfileStorageOptions extends FileStorageOptions {
  /** `files` (two a profile) or `sqlite` (one database); APIPROFILER_STORAGE by default. */
  readonly kind?: StorageKind;
}

/**
 * The storage of a profile folder: SQLite when asked (the option, or APIPROFILER_STORAGE=sqlite),
 * or when the folder holds a SQLite database and nothing asks otherwise; files otherwise. The CLI
 * and the MCP server read what the application wrote, whichever it is.
 */
export function openProfileStorage(
  options: ProfileStorageOptions = {},
  env: Readonly<Record<string, string | undefined>> = process.env,
): ProfileStorage {
  const directory = resolve(options.directory ?? resolveProfileDirectory(process.cwd(), env));
  const asked = options.kind ?? storageKind(env['APIPROFILER_STORAGE']);
  const file = join(directory, SQLITE_FILE);
  const kind = asked ?? (existsSync(file) ? 'sqlite' : 'files');
  if (kind === 'sqlite') {
    return new SqliteStorage({
      file,
      ...(options.retention === undefined ? {} : { retention: options.retention }),
      ...(options.now === undefined ? {} : { now: options.now }),
    });
  }
  return new FileStorage({ ...options, directory });
}

function storageKind(value: string | undefined): StorageKind | undefined {
  return value === 'sqlite' || value === 'files' ? value : undefined;
}
