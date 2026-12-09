import { spawn } from 'node:child_process';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The Node options that load the profiler before the application. */
export function preloadOptions(
  register: string = import.meta.resolve('@apiprofiler/node/register'),
): string[] {
  return [`--import=${register}`, '--enable-source-maps'];
}

/**
 * The arguments of a command, with what it needs to run under the profiler:
 * - Bun and Deno read no NODE_OPTIONS: `bun app.ts`, `bun run app.ts`, `bun --watch app.ts` get
 *   `--preload`; `deno run` and `deno serve` get it after their subcommand;
 * - `fastify start -w` watches the whole project and restarts on any change: it would restart on
 *   each profile written, so `.apiprofiler` joins its `--ignore-watch` list.
 * Any other command is left as it is.
 */
export function runtimeArgs(
  file: string,
  args: readonly string[],
  register: string = fileURLToPath(import.meta.resolve('@apiprofiler/node/register')),
): string[] {
  const name = basename(file).replace(/\.exe$/i, '');
  if (args.includes('--preload')) return [...args];
  if (name === 'bun') return ['--preload', register, ...args];
  const [subcommand, ...rest] = args;
  if (name === 'deno' && (subcommand === 'run' || subcommand === 'serve'))
    return [subcommand, '--preload', register, ...rest];
  if (
    name === 'fastify' &&
    subcommand === 'start' &&
    rest.some((arg) => arg === '-w' || arg === '--watch')
  )
    return [subcommand, ...ignoreProfiles(rest)];
  return [...args];
}

/** fastify-cli's `--ignore-watch`, added to its defaults, with the profiles' folder in it. */
function ignoreProfiles(args: readonly string[]): string[] {
  const at = args.findIndex((arg) => arg === '--ignore-watch' || arg.startsWith('--ignore-watch='));
  if (at === -1) return [...args, '--ignore-watch=.apiprofiler'];
  const updated = [...args];
  const option = args[at] as string;
  if (option.includes('=')) updated[at] = `${option} .apiprofiler`;
  else if (at + 1 < args.length) updated[at + 1] = `${args[at + 1] as string} .apiprofiler`;
  return updated;
}

/** NODE_OPTIONS with the preload added once, keeping what was there. */
export function nodeOptions(
  current: string | undefined,
  options: readonly string[] = preloadOptions(),
): string {
  const existing = (current ?? '').trim();
  const missing = options.filter((option) => !existing.split(/\s+/).includes(option));
  return [existing, ...missing].filter((part) => part !== '').join(' ');
}

/**
 * Runs a command with the profiler preloaded in every Node process it starts: the
 * instrumentations must be in place before the application imports what they observe. Returns
 * the command's exit code.
 */
export function dev(
  command: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<number> {
  const [file, ...args] = command;
  if (file === undefined) {
    process.stderr.write(
      'Usage: apiprofiler dev -- <command>\nFor example: apiprofiler dev -- node --watch src/server.js\n',
    );
    return Promise.resolve(2);
  }
  const child = spawn(file, runtimeArgs(file, args), {
    stdio: 'inherit',
    env: { ...env, NODE_OPTIONS: nodeOptions(env['NODE_OPTIONS']) },
    shell: process.platform === 'win32',
  });
  const forward = (signal: NodeJS.Signals) => () => {
    child.kill(signal);
  };
  const signals: NodeJS.Signals[] = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  const handlers = signals.map((signal) => [signal, forward(signal)] as const);
  for (const [signal, handler] of handlers) process.on(signal, handler);

  return new Promise((resolve) => {
    child.on('error', (error) => {
      process.stderr.write(`apiprofiler: could not start ${file}: ${error.message}\n`);
      resolve(127);
    });
    child.on('exit', (code, signal) => {
      for (const [name, handler] of handlers) process.off(name, handler);
      resolve(code ?? (signal === null ? 1 : 128 + (signalNumbers[signal] ?? 0)));
    });
  });
}

const signalNumbers: Partial<Record<NodeJS.Signals, number>> = {
  SIGHUP: 1,
  SIGINT: 2,
  SIGTERM: 15,
  SIGKILL: 9,
};

/**
 * Runs a command as one profile of type command: a script, a migration, a job started by hand.
 * Each Node process it starts writes its own profile when it exits, with its exit code.
 */
export function run(
  command: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<number> {
  if (command.length === 0) {
    process.stderr.write(
      'Usage: apiprofiler run -- <command>\nFor example: apiprofiler run -- node scripts/migrate.js\n',
    );
    return Promise.resolve(2);
  }
  return dev(command, { ...env, APIPROFILER_RUN: command.join(' ') });
}
