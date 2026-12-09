import { Session } from 'node:inspector';
import { relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ActiveProfile, CpuCategory, CpuCollector, V8CpuProfile } from '@apiprofiler/core';
import { cpuProfileOf } from '@apiprofiler/core';

/** The request header that asks for the CPU profile of a request: `X-Apiprofiler-Cpu: 1`. */
export const CPU_HEADER = 'x-apiprofiler-cpu';
/** V8 is asked for a sample every 100 µs; it takes them as often as the system lets it. */
const INTERVAL_US = 100;

interface Sampled {
  readonly profile: ActiveProfile;
  concurrent: number;
}

/** What the sampler needs of the runtime. */
export interface CpuSamplerHost {
  readonly projectRoot: string;
  isProfilerFile(file: string): boolean;
  reportError(error: unknown): void;
}

/**
 * Samples the CPU while a request that asks for it runs, with V8's profiler through an inspector
 * session of the process: the call tree goes in the request's CPU panel. V8 samples the whole
 * process, so one request at a time; the requests that ran meanwhile are counted, since their
 * work is in the profile too.
 */
export class CpuSampler {
  readonly #host: CpuSamplerHost;
  /** `null`: the runtime has no inspector (Bun, Deno), or it failed. */
  #session: Session | null | undefined;
  #current: Sampled | undefined;

  constructor(host: CpuSamplerHost) {
    this.#host = host;
  }

  /** The header of a request asks for its CPU profile. */
  static asked(value: unknown): boolean {
    const header = Array.isArray(value) ? value[0] : value;
    return header === '1' || header === 'true';
  }

  /** A request opened: sampled if it asks for it, counted if another one is. */
  requestStarted(profile: ActiveProfile, asked: boolean): void {
    const current = this.#current;
    if (current !== undefined) current.concurrent += 1;
    if (!asked) return;
    if (current !== undefined) {
      profile.setCpuProfile(unavailable('Another request was being profiled: one at a time.'));
      return;
    }
    const session = this.#connect();
    if (session === null) {
      profile.setCpuProfile(unavailable('This runtime gives no access to the V8 profiler.'));
      return;
    }
    try {
      post(session, 'Profiler.setSamplingInterval', { interval: INTERVAL_US });
      post(session, 'Profiler.start');
      this.#current = { profile, concurrent: 0 };
    } catch (error) {
      this.#host.reportError(error);
      profile.setCpuProfile(unavailable('The V8 profiler did not start.'));
    }
  }

  /** The request answered: its CPU profile, if it is the one sampled. */
  requestEnded(profile: ActiveProfile): void {
    const current = this.#current;
    if (current?.profile !== profile) return;
    this.#current = undefined;
    try {
      const session = this.#connect();
      const result =
        session === null ? undefined : post<{ profile: V8CpuProfile }>(session, 'Profiler.stop');
      if (result === undefined) {
        profile.setCpuProfile(unavailable('The V8 profiler gave no profile.'));
        return;
      }
      profile.setCpuProfile(
        cpuProfileOf(result.profile, {
          intervalUs: INTERVAL_US,
          describe: (url) => this.#describe(url),
          concurrent: current.concurrent,
        }),
      );
    } catch (error) {
      this.#host.reportError(error);
    }
  }

  /** Stops sampling, when the profiler stops. */
  close(): void {
    try {
      if (this.#current !== undefined && this.#session) post(this.#session, 'Profiler.stop');
      this.#session?.disconnect();
    } catch {
      // The process is going away.
    }
    this.#current = undefined;
    this.#session = undefined;
  }

  #connect(): Session | null {
    if (this.#session !== undefined) return this.#session;
    try {
      const session = new Session();
      session.connect();
      post(session, 'Profiler.enable');
      this.#session = session;
    } catch {
      this.#session = null;
    }
    return this.#session;
  }

  /** A script's place: the application's files relative to the project, a library by its path. */
  #describe(url: string): { file?: string; category: CpuCategory } {
    if (url.startsWith('node:')) return { file: url, category: 'node' };
    let path = url;
    if (url.startsWith('file://')) {
      try {
        path = fileURLToPath(url);
      } catch {
        return { file: url, category: 'library' };
      }
    }
    const modules = path.lastIndexOf(`${sep}node_modules${sep}`);
    if (modules !== -1) return { file: path.slice(modules + 1), category: 'library' };
    if (this.#host.isProfilerFile(path)) return { file: path, category: 'library' };
    // The application's files keep their full path, as the other panels' lines do: the editor
    // opens them.
    const inProject = relative(this.#host.projectRoot, path);
    if (!inProject.startsWith('..') && !inProject.startsWith(sep))
      return { file: path, category: 'app' };
    return { file: path, category: 'library' };
  }
}

function unavailable(reason: string): CpuCollector {
  return {
    intervalUs: INTERVAL_US,
    durationMs: 0,
    samples: 0,
    nodes: [],
    hot: [],
    categories: {},
    unavailable: reason,
  };
}

/**
 * A command to the inspector of this thread, which answers before `post` returns; a runtime that
 * answers later gives `undefined`.
 */
function post<T = unknown>(session: Session, method: string, params?: object): T | undefined {
  let answer: T | undefined;
  let failure: Error | null = null;
  session.post(method, params ?? {}, (error: Error | null, result?: unknown) => {
    failure = error;
    answer = result as T;
  });
  if (failure !== null) throw failure;
  return answer;
}
