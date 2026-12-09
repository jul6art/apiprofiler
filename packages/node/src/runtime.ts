import { AsyncLocalStorage } from 'node:async_hooks';
import { readFileSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  ActiveProfile,
  AppInfo,
  ConfigCollector,
  MigrationsCollector,
  ProfileStorage,
  RouteEntry,
} from '@apiprofiler/core';
import { findProjectRoot, openProfileStorage, Recorder } from '@apiprofiler/core';
import type { McpActions } from '@apiprofiler/mcp';
import { CustomCollectors, invalidCollectorName } from './collector.ts';
import { collectConfig } from './config.ts';
import { readConfigFile } from './config-file.ts';
import { watchConsole } from './console.ts';
import { CpuSampler } from './cpu.ts';
import { watchEventLoop } from './event-loop.ts';
import { addSnippets, describeError } from './exceptions.ts';
import { watchGraphql } from './graphql.ts';
import { watchHttpServer } from './http-server.ts';
import { watchLlmCalls } from './llm.ts';
import type { MigrationDatabase } from './migrations.ts';
import { migrationFolders, readMigrations } from './migrations.ts';
import type { ProfilerOptions, ResolvedOptions } from './options.ts';
import { resolveOptions } from './options.ts';
import { explainPlan } from './otel/explain.ts';
import { hasMysqlPool, queryMysql } from './otel/mysql-pool.ts';
import { hasPgPool, queryPostgres } from './otel/pg-explain.ts';
import { hasPostgresJs, queryPostgresJs } from './otel/postgres-js.ts';
import { hasSqliteDatabase, querySqlite } from './otel/sqlite.ts';
import { watchProcess } from './process.ts';
import { Redirects } from './redirects.ts';
import { stopLocalServer } from './server.ts';

const RUNTIME = Symbol.for('apiprofiler.runtime');

/** Folder holding every `@apiprofiler/*` package: their frames are not the application's. */
const PACKAGES_ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));

/** Collection modes shown in the configuration panel. */
export type Mode = 'generic' | 'opentelemetry' | 'adapter';

/** Hooks the OpenTelemetry bridge installs when the preload is active. */
export interface SpanHooks {
  /** The profile of the active span, if any. */
  readonly activeProfile: () => ActiveProfile | undefined;
  /** The id of the active span, if any. */
  readonly activeSpanId: () => string | undefined;
  /** Names of the spans of a profile that have not ended. */
  readonly openSpans: (profile: ActiveProfile) => string[];
}

/**
 * The profiler of this process. There is one per process, kept on `globalThis` so that two
 * copies of this package (the preload's and the application's) share it.
 */
export class Runtime {
  options: ResolvedOptions;
  recorder: Recorder;
  readonly context: AsyncLocalStorage<ActiveProfile> = new AsyncLocalStorage<ActiveProfile>();
  readonly modes: Set<Mode> = new Set<Mode>(['generic']);
  /** The redirects answered in the last seconds, for the requests that follow them. */
  readonly redirects: Redirects = new Redirects();
  readonly projectRoot: string;
  /** An adapter serves the UI under `options.path` in the application. */
  mounted = false;
  /** Address of the local profiler server, once it listens. */
  localServer: { readonly port: number } | undefined;
  framework: { name: string; version: string } | undefined;
  /** The profile of the whole process, under `apiprofiler run`. */
  commandProfile: ActiveProfile | undefined;
  /** The application's route table, when its adapter can read it. */
  routes: (() => readonly RouteEntry[]) | undefined;
  spans: SpanHooks | undefined;
  /** The collectors of the application's own. */
  custom: CustomCollectors = new CustomCollectors(new Map());
  /** Samples the CPU of the requests that ask for it. */
  readonly cpu: CpuSampler = new CpuSampler(this);
  /** The options given to `start`, kept to merge later calls. */
  userOptions: ProfilerOptions = {};
  readonly #app: AppInfo;
  readonly #disposers: (() => void)[] = [];
  /** Stops the custom collectors' setup; set once the runtime watches. */
  #stopCustom: (() => void) | undefined;
  #config: ConfigCollector | undefined;
  #migrations: MigrationsCollector | undefined;
  #mcpActions: McpActions | undefined;
  readonly #reported = new Map<string, number>();

  constructor(options: ResolvedOptions) {
    this.options = options;
    this.projectRoot = findProjectRoot();
    this.#app = {
      name: options.service ?? readProjectName(this.projectRoot) ?? 'app',
      pid: process.pid,
      runtime: { name: 'node', version: process.version },
    };
    this.recorder = this.#createRecorder();
  }

  get storage(): ProfileStorage {
    return this.recorder.storage;
  }

  /** The MCP action tools, when the options turn them on; one object, so the server is reused. */
  get mcpActions(): McpActions | undefined {
    if (!this.options.mcpActions) return undefined;
    if (this.#mcpActions?.allowedHosts !== this.options.allowedHosts) {
      this.#mcpActions = {
        replay: true,
        explain: explainPlan,
        allowedHosts: this.options.allowedHosts,
      };
    }
    return this.#mcpActions;
  }

  /** Starts the collection: diagnostics channels, console, process events, event loop. */
  watch(): void {
    const off = new Set(this.options.disabledCollectors);
    this.#setupCustom();
    this.#disposers.push(() => this.#stopCustom?.());
    this.#disposers.push(
      watchHttpServer(this),
      ...(off.has('logs') ? [] : [watchConsole(this)]),
      watchProcess(this),
      watchEventLoop(this),
      ...(off.has('graphql') ? [] : [watchGraphql(this)]),
      ...(off.has('llm') ? [] : [watchLlmCalls(this)]),
      ...(off.has('migrations') ? [] : [this.#watchMigrations()]),
    );
    collectConfig(this.projectRoot)
      .then((config) => {
        this.#config = config;
      })
      .catch((error: unknown) => this.reportError(error));
  }

  /** Applies new options; profiles already open keep the old ones. */
  configure(options: ProfilerOptions): void {
    this.userOptions = options;
    this.options = resolveOptions(options);
    this.recorder = this.#createRecorder();
    // The new options may bring other collectors: they start over.
    if (this.#stopCustom !== undefined) this.#setupCustom();
  }

  /** The profile that data recorded now belongs to. */
  currentProfile(): ActiveProfile | undefined {
    const fromSpan = this.spans?.activeProfile();
    if (fromSpan !== undefined && fromSpan.state !== 'closed') return fromSpan;
    const stored = this.context.getStore();
    if (stored !== undefined && stored.state !== 'closed') return stored;
    const command = this.commandProfile;
    return command !== undefined && command.state !== 'closed' ? command : undefined;
  }

  /**
   * Profiles the whole process as one command (`apiprofiler run`): what happens outside a
   * request goes to it, and it is written when the process exits, with its exit code.
   */
  startCommand(name: string): ActiveProfile {
    const profile = this.recorder.open({ type: 'command', name });
    profile.framework = this.framework;
    this.commandProfile = profile;
    process.once('exit', (code) => {
      try {
        profile.exitCode = code;
        profile.finalizeNow();
        this.recorder.finishAllSync();
      } catch (error) {
        this.reportError(error);
      }
    });
    return profile;
  }

  /**
   * Runs a scheduled task (a cron job's tick) in a profile of its own, of type `schedule`: what it
   * does joins the profile, which closes when the task settles. A task that throws or rejects
   * still does, to the scheduler, after its error went in the profile. Outside a request only: a
   * task started by a request is part of it.
   */
  runScheduled<T>(name: string, task: () => T): T {
    const current = this.context.getStore();
    if (current !== undefined && current.isOpen) return task();
    const profile = this.recorder.open({ type: 'schedule', name });
    profile.framework = this.framework;
    const settle = (error?: unknown, failed = false): void => {
      try {
        if (failed) {
          profile.addException(
            { ...describeError(error, (file) => this.isProfilerFile(file)), source: 'handler' },
            error,
          );
        }
        profile.end();
      } catch (failure) {
        this.reportError(failure);
      }
    };
    let result: T;
    try {
      result = this.context.run(profile, task);
    } catch (error) {
      settle(error, true);
      throw error;
    }
    if (typeof (result as { then?: unknown } | null)?.then !== 'function') {
      settle();
      return result;
    }
    // A promise of the same outcome: one rejected still reaches the scheduler.
    return (result as unknown as Promise<unknown>).then(
      (value) => {
        settle();
        return value;
      },
      (error: unknown) => {
        settle(error, true);
        throw error;
      },
    ) as T;
  }

  /** Whether a file is code of the profiler itself: `<package>/dist` or `<package>/src`. */
  isProfilerFile(file: string): boolean {
    if (!file.startsWith(PACKAGES_ROOT + sep)) return false;
    const folder = file.slice(PACKAGES_ROOT.length + 1).split(sep)[1];
    return folder === 'dist' || folder === 'src';
  }

  /** Link to the page of a profile, as the `X-Debug-Token-Link` header gives it. */
  profileLink(token: string, host: string | undefined, secure: boolean): string {
    if (this.mounted && host !== undefined) {
      return `${secure ? 'https' : 'http'}://${host}${this.options.path}/${token}`;
    }
    const port = this.localServer?.port ?? this.options.port;
    return `http://127.0.0.1:${port}${this.options.path}/${token}`;
  }

  /** Writes a line on stderr. The profiler never logs through `console`: it would profile itself. */
  log(message: string): void {
    process.stderr.write(`[apiprofiler] ${message}\n`);
  }

  /** Reports an error of the profiler once a minute at most per message: never into the app. */
  reportError(error: unknown): void {
    const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
    const now = Date.now();
    const last = this.#reported.get(message);
    if (last !== undefined && now - last < 60_000) return;
    this.#reported.set(message, now);
    if (this.#reported.size > 100) this.#reported.clear();
    this.log(`internal error, the application is not affected:\n${message}`);
  }

  /** Stops the collection. Open profiles are finished and written. */
  async stop(): Promise<void> {
    for (const dispose of this.#disposers.splice(0)) {
      try {
        dispose();
      } catch (error) {
        this.reportError(error);
      }
    }
    await stopLocalServer(this);
    this.cpu.close();
    for (const profile of [...this.recorder.active]) profile.finalizeNow();
    await this.recorder.flush();
    if (getRuntime() === this) delete (globalThis as Record<symbol, unknown>)[RUNTIME];
  }

  #createRecorder(): Recorder {
    const storage = this.options.storage;
    this.custom = this.#customCollectors();
    const custom = this.custom;
    const report = (error: unknown): void => this.reportError(error);
    return new Recorder({
      customCollectors: custom.specs,
      hooks: {
        opened: (profile) => custom.profileStarted(profile, report),
        ending: (profile) => custom.profileEnding(profile, report),
      },
      storage:
        storage !== undefined && 'write' in storage
          ? storage
          : openProfileStorage(
              storage === undefined
                ? {}
                : {
                    ...(storage.directory === undefined ? {} : { directory: storage.directory }),
                    ...(storage.retention === undefined ? {} : { retention: storage.retention }),
                    ...(storage.kind === undefined ? {} : { kind: storage.kind }),
                  },
            ),
      app: this.#app,
      redact: this.options.redact,
      thresholds: this.options.thresholds,
      limits: { bodyBytes: this.options.maxBodyBytes },
      disabledCollectors: this.options.disabledCollectors,
      config: () => this.#configFor(),
      migrations: () => this.#migrations,
      beforeWrite: (profile) => addSnippets(profile),
      onError: (error) => this.reportError(error),
    });
  }

  /**
   * Reads now and then the migrations the database has run, against the project's folders of
   * migrations (Prisma, Knex, Drizzle, TypeORM), on the application's database once it has used
   * one (a pg or mysql2 pool, a SQLite database):
   * every 5 seconds until a first read, then every 30. Outside any profile, and not under
   * `apiprofiler run`, whose profile would take the queries.
   */
  #watchMigrations(): () => void {
    const folders = migrationFolders(this.projectRoot);
    if (folders.length === 0) return () => {};
    let next = 0;
    let reading = false;
    const timer = setInterval(() => {
      const database = migrationDatabase();
      if (
        reading ||
        Date.now() < next ||
        this.commandProfile !== undefined ||
        database === undefined
      )
        return;
      reading = true;
      this.context.exit(() => {
        readMigrations(folders, database)
          .then((sources) => {
            this.#migrations = { sources };
            next = Date.now() + 30_000;
          })
          .catch((error: unknown) => this.reportError(error))
          .finally(() => {
            reading = false;
          });
      });
    }, 5_000);
    timer.unref();
    return () => clearInterval(timer);
  }

  #setupCustom(): void {
    this.#stopCustom?.();
    this.#stopCustom = this.custom.setup(
      () => this.currentProfile(),
      (error) => this.reportError(error),
    );
  }

  /** The application's collectors, those whose name is taken or malformed left out with a word. */
  #customCollectors(): CustomCollectors {
    const valid = new Map(
      [...this.options.customCollectors].filter(([name]) => {
        const problem = invalidCollectorName(name);
        if (problem !== undefined) process.stderr.write(`[apiprofiler] ${problem}\n`);
        return problem === undefined;
      }),
    );
    return new CustomCollectors(valid);
  }

  #configFor(): ConfigCollector | undefined {
    const config = this.#config;
    if (config === undefined) return undefined;
    return {
      ...config,
      mode: [...this.modes],
      ...(this.framework === undefined ? {} : { framework: this.framework }),
    };
  }
}

/** The runtime of this process, if the profiler was started. */
export function getRuntime(): Runtime | undefined {
  return (globalThis as Record<symbol, Runtime | undefined>)[RUNTIME];
}

/**
 * Starts the profiler, once per process; later calls apply their options to the running
 * profiler. Returns nothing when the profiler is disabled.
 */
export function start(options: ProfilerOptions = {}): Runtime | undefined {
  const existing = getRuntime();
  if (existing !== undefined) {
    if (Object.keys(options).length > 0)
      existing.configure({ ...existing.userOptions, ...options });
    return existing;
  }
  // The configuration file first; options given in code (an adapter's) win over it.
  const fromFile = readConfigFile(findProjectRoot(), (message) =>
    process.stderr.write(`[apiprofiler] ${message}\n`),
  );
  const merged = fromFile === undefined ? options : { ...fromFile.options, ...options };
  const resolved = resolveOptions(merged);
  if (!resolved.enabled) return undefined;
  const runtime = new Runtime(resolved);
  runtime.userOptions = merged;
  (globalThis as Record<symbol, Runtime>)[RUNTIME] = runtime;
  runtime.watch();
  return runtime;
}

function readProjectName(root: string): string | undefined {
  try {
    const name = (
      JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { name?: unknown }
    ).name;
    return typeof name === 'string' && name !== '' ? name : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The database the application uses, for the migrations panel: a pg pool, a postgres.js
 * connection, a mysql2 pool, SQLite.
 */
function migrationDatabase(): MigrationDatabase | undefined {
  if (hasPgPool()) return { dialect: 'postgresql', query: queryPostgres };
  if (hasPostgresJs())
    return { dialect: 'postgresql', query: (statement) => queryPostgresJs(statement) };
  if (hasMysqlPool()) return { dialect: 'mysql', query: queryMysql };
  if (hasSqliteDatabase()) return { dialect: 'sqlite', query: querySqlite };
  return undefined;
}
