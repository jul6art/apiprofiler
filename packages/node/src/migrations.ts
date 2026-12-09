import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { MigrationSource } from '@apiprofiler/core';

/** Runs a read-only statement on the application's database. */
export type MigrationQuery = (statement: string) => Promise<readonly Record<string, unknown>[]>;

/** The application's database, where the tools record the migrations they ran. */
export interface MigrationDatabase {
  readonly dialect: 'postgresql' | 'mysql' | 'sqlite';
  readonly query: MigrationQuery;
}

/** A folder of migrations of a tool, and how to read what the database ran. */
interface Folder {
  readonly tool: MigrationSource['tool'];
  readonly directory: string;
  /** The migrations of the folder, oldest first, under the name the tool records. */
  readonly names: readonly string[];
  /** The names the database ran, from the tool's table. */
  readonly applied: (database: MigrationDatabase) => Promise<ReadonlySet<string>>;
}

const SCRIPT = /\.(?:[cm]?js|[cm]?ts)$/;

/** The folders of migrations of the project: Prisma's, Knex's and Drizzle's, by their files. */
export function migrationFolders(root: string): readonly Folder[] {
  const folders: Folder[] = [];
  const isDirectory = (path: string): boolean => existsSync(path) && statSync(path).isDirectory();

  const prisma = join(root, 'prisma', 'migrations');
  if (isDirectory(prisma)) {
    folders.push({
      tool: 'prisma',
      directory: 'prisma/migrations',
      names: readdirSync(prisma)
        .filter((name) => existsSync(join(prisma, name, 'migration.sql')))
        .sort(),
      applied: async ({ query }) =>
        new Set(
          (
            await query(
              'SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL',
            )
          ).map((row) => String(row['migration_name'])),
        ),
    });
  }

  if (
    ['js', 'ts', 'cjs', 'mjs'].some((extension) => existsSync(join(root, `knexfile.${extension}`)))
  ) {
    const directory = ['migrations', 'db/migrations', 'src/migrations', 'database/migrations'].find(
      (candidate) => isDirectory(join(root, candidate)),
    );
    if (directory !== undefined) {
      folders.push({
        tool: 'knex',
        directory,
        names: readdirSync(join(root, directory))
          .filter((name) => SCRIPT.test(name) && !name.endsWith('.d.ts'))
          .sort(),
        applied: async ({ query }) =>
          new Set(
            (await query('SELECT name FROM knex_migrations')).map((row) => String(row['name'])),
          ),
      });
    }
  }

  if (
    ['ts', 'js', 'mjs', 'cjs', 'json'].some((ext) =>
      existsSync(join(root, `drizzle.config.${ext}`)),
    )
  ) {
    const directory = ['drizzle', 'migrations', 'src/db/migrations', 'db/migrations'].find(
      (candidate) => existsSync(join(root, candidate, 'meta', '_journal.json')),
    );
    if (directory !== undefined) {
      const journal = JSON.parse(
        readFileSync(join(root, directory, 'meta', '_journal.json'), 'utf8'),
      ) as { entries?: { tag?: unknown; when?: unknown }[] };
      const entries = (journal.entries ?? []).filter(
        (entry): entry is { tag: string; when: number } =>
          typeof entry.tag === 'string' && typeof entry.when === 'number',
      );
      const tags = new Map(entries.map((entry) => [String(entry.when), entry.tag]));
      folders.push({
        tool: 'drizzle',
        directory,
        names: entries.map((entry) => entry.tag),
        // Drizzle records each migration by the time of its journal entry, in a schema of its
        // own on PostgreSQL.
        applied: async ({ dialect, query }) =>
          new Set(
            (
              await query(
                `SELECT created_at FROM ${dialect === 'postgresql' ? 'drizzle.' : ''}__drizzle_migrations`,
              )
            )
              .map((row) => tags.get(String(row['created_at'])))
              .filter((tag): tag is string => tag !== undefined),
          ),
      });
    }
  }
  // TypeORM: `<timestamp>-<Name>.ts` files, recorded by their timestamp in the migrations table.
  if (dependsOn(root, 'typeorm')) {
    const directory = [
      'src/migrations',
      'migrations',
      'src/database/migrations',
      'db/migrations',
    ].find(
      (candidate) =>
        isDirectory(join(root, candidate)) &&
        readdirSync(join(root, candidate)).some((name) => TYPEORM_FILE.test(name)),
    );
    if (directory !== undefined) {
      const files = readdirSync(join(root, directory))
        .filter((name) => TYPEORM_FILE.test(name) && !name.endsWith('.d.ts'))
        .sort();
      const names = new Map(
        files.map((name) => [name.split('-')[0] as string, name.replace(SCRIPT, '')]),
      );
      folders.push({
        tool: 'typeorm',
        directory,
        names: [...names.values()],
        applied: async ({ dialect, query }) =>
          new Set(
            (
              await query(
                `SELECT ${dialect === 'mysql' ? '`timestamp`' : '"timestamp"'} FROM migrations`,
              )
            )
              .map((row) => names.get(String(row['timestamp'])))
              .filter((name): name is string => name !== undefined),
          ),
      });
    }
  }
  return folders;
}

/** The tool's table, or its schema, does not exist: PostgreSQL's, MySQL's and SQLite's errors. */
function isMissingTable(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === '42P01' || code === '3F000' || code === 'ER_NO_SUCH_TABLE') return true;
  return error instanceof Error && /^no such table/.test(error.message);
}

const TYPEORM_FILE = /^\d{10,}-[\w-]+\.(?:[cm]?js|[cm]?ts)$/;

/** The project's package.json names the package among its dependencies. */
function dependsOn(root: string, name: string): boolean {
  try {
    const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as Record<
      string,
      Record<string, unknown> | undefined
    >;
    return ['dependencies', 'devDependencies'].some((key) => manifest[key]?.[name] !== undefined);
  } catch {
    return false;
  }
}

/**
 * The state of each folder of migrations against the database: what it ran, what it has not. A
 * table of the tool that does not exist yet means nothing ran; another error is reported.
 */
export async function readMigrations(
  folders: readonly Folder[],
  database: MigrationDatabase,
): Promise<MigrationSource[]> {
  const sources: MigrationSource[] = [];
  for (const folder of folders) {
    const checkedAt = new Date().toISOString();
    let applied: ReadonlySet<string>;
    try {
      applied = await folder.applied(database);
    } catch (error) {
      if (!isMissingTable(error)) {
        sources.push({
          tool: folder.tool,
          directory: folder.directory,
          applied: 0,
          pending: [],
          error: error instanceof Error ? error.message : String(error),
          checkedAt,
        });
        continue;
      }
      applied = new Set();
    }
    const ran = folder.names.filter((name) => applied.has(name));
    sources.push({
      tool: folder.tool,
      directory: folder.directory,
      applied: ran.length,
      pending: folder.names.filter((name) => !applied.has(name)),
      ...(ran.length === 0 ? {} : { lastApplied: ran[ran.length - 1] as string }),
      checkedAt,
    });
  }
  return sources;
}
