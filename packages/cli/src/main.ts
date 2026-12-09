import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import {
  findProjectRoot,
  isProfileToken,
  openProfileStorage,
  resolveProfileDirectory,
} from '@apiprofiler/core';
import { dev, run } from './dev.ts';
import { importProfiles } from './import.ts';
import type { Plan } from './init.ts';
import { detectProject, diffOf, planInit, projectFiles, usesKoa } from './init.ts';

const VERSION = (
  JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
    version: string;
  }
).version;

const HELP = `apiprofiler ${VERSION}: a per-request profiler for JavaScript backends.

Usage:
  apiprofiler init [--yes] [--skip-install]   Set the project up: adapter, dev script, .gitignore, MCP server
  apiprofiler dev -- <command>               Run a command with the profiler preloaded
  apiprofiler run -- <command>               Profile a command as a whole (script, migration, job)
  apiprofiler open [<token>|latest] [--port <port>] [--no-browser]
                                             Serve the profiles of .apiprofiler/ and open the UI,
                                             even when the application is stopped
  apiprofiler import <file.json>…            Put profile files (a profiler's Download) in .apiprofiler/
  apiprofiler mcp [--dir <folder>] [--actions]
                                             Serve the profiles to a coding agent over stdio;
                                             --actions adds replay_request
  apiprofiler --version | --help

Profiles are kept in .apiprofiler/ at the root of the project (APIPROFILER_DIR to change it).`;

export async function main(argv: readonly string[]): Promise<number> {
  const [command, ...rest] = argv;
  switch (command) {
    case 'dev':
      return dev(rest[0] === '--' ? rest.slice(1) : rest);
    case 'run':
      return run(rest[0] === '--' ? rest.slice(1) : rest);
    case 'mcp': {
      const directory = optionValue(rest, '--dir');
      // Over stdio, the application is reached over HTTP: replay_request only.
      const replay = rest.includes('--actions') || process.env['APIPROFILER_MCP_ACTIONS'] === '1';
      const { serveStdio } = await import('@apiprofiler/mcp');
      await serveStdio({
        version: VERSION,
        ...(directory === undefined ? {} : { directory }),
        ...(replay ? { replay: true } : {}),
      });
      return await new Promise<number>(() => {
        // Serves until stdin closes; the process then exits on its own.
      });
    }
    case 'init':
      return init(rest);
    case 'open':
      return open(rest);
    case 'import': {
      if (rest.length === 0) {
        process.stderr.write('Give the profile files to import: apiprofiler import <file.json>…\n');
        return 2;
      }
      const directory = resolveProfileDirectory();
      const code = await importProfiles(openProfileStorage({ directory }), rest, (line) =>
        process.stdout.write(`${line}\n`),
      );
      process.stdout.write(`In ${directory}: open the profiler's list, or ask the MCP server.\n`);
      return code;
    }
    case '--version':
    case '-v':
      process.stdout.write(`${VERSION}\n`);
      return 0;
    case undefined:
    case '--help':
    case '-h':
    case 'help':
      process.stdout.write(`${HELP}\n`);
      return 0;
    default:
      process.stderr.write(`Unknown command: ${command}\n\n${HELP}\n`);
      return 2;
  }
}

async function init(options: readonly string[]): Promise<number> {
  const root = findProjectRoot(process.cwd());
  let project: ReturnType<typeof detectProject>;
  try {
    project = detectProject(root);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
  const plan = planInit(project, projectFiles(root));
  const skipInstall = options.includes('--skip-install');
  print(
    project.framework ?? (usesKoa(project.manifest) ? 'koa, through the preload' : undefined),
    project.manager,
    plan,
    skipInstall,
  );

  if (plan.changes.length === 0 && (skipInstall || plan.install.length === 0)) {
    process.stdout.write('\nNothing to change: the project is already set up.\n');
    return 0;
  }
  if (!options.includes('--yes') && !options.includes('-y')) {
    if (!process.stdin.isTTY) {
      process.stdout.write('\nRun again with --yes to apply these changes.\n');
      return 1;
    }
    const prompt = createInterface({ input: process.stdin, output: process.stdout });
    const answer = (await prompt.question('\nApply these changes? [Y/n] ')).trim().toLowerCase();
    prompt.close();
    if (answer !== '' && answer !== 'y' && answer !== 'yes') {
      process.stdout.write('Nothing was changed.\n');
      return 1;
    }
  }

  for (const change of plan.changes) {
    const path = join(root, change.path);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, change.after);
  }
  if (!skipInstall) {
    for (const command of plan.install) {
      const [file, ...args] = command as [string, ...string[]];
      const result = spawnSync(file, args, {
        cwd: root,
        stdio: 'inherit',
        shell: process.platform === 'win32',
      });
      if (result.status !== 0) {
        process.stderr.write(`\n${command.join(' ')} failed: run it by hand.\n`);
        return result.status ?? 1;
      }
    }
  }
  process.stdout.write(
    `\nDone. Start the application with your dev script, send a request, then open the link in its X-Debug-Token-Link header${
      project.framework === undefined
        ? ' or http://127.0.0.1:7357/_profiler'
        : ', or /_profiler on the application'
    }.\n`,
  );
  return 0;
}

function print(
  framework: string | undefined,
  manager: string,
  plan: Plan,
  skipInstall: boolean,
): void {
  const out = process.stdout;
  out.write(`apiprofiler init: ${framework ?? 'no framework found (generic mode)'}, ${manager}\n`);
  for (const change of plan.changes) {
    out.write(
      `\n${change.before === null ? 'Create' : 'Change'} ${change.path}: ${change.reason}\n${diffOf(change)}\n`,
    );
  }
  if (plan.install.length > 0) {
    out.write(`\n${skipInstall ? 'Skipped (--skip-install), run by hand' : 'Install'}:\n`);
    for (const command of plan.install) out.write(`  ${command.join(' ')}\n`);
  }
  for (const note of plan.notes) out.write(`\nNote: ${note}\n`);
}

/**
 * Serves the profiles of the project's folder, the UI and the MCP server, on 127.0.0.1, and opens
 * the UI in the browser, on a profile when one is named; until Ctrl+C.
 */
async function open(args: readonly string[]): Promise<number> {
  const portOption = optionValue(args, '--port');
  const target = args.find((arg, index) => !arg.startsWith('--') && args[index - 1] !== '--port');
  if (target !== undefined && target !== 'latest' && !isProfileToken(target)) {
    process.stderr.write(`Not a profile token: ${target}. Give a token, or latest.
`);
    return 2;
  }
  const port = portOption === undefined ? undefined : Number(portOption);
  if (port !== undefined && (!Number.isInteger(port) || port < 0 || port > 65_535)) {
    process.stderr.write(`Not a port: ${portOption}.
`);
    return 2;
  }
  const directory = resolveProfileDirectory();
  const { serveProfiles } = await import('@apiprofiler/node');
  const served = await serveProfiles({ directory, ...(port === undefined ? {} : { port }) });
  const url = target === undefined ? served.url : `${served.url}/${target}`;
  process.stdout.write(`The profiles of ${directory}, on ${url} (Ctrl+C to stop).\n`);
  if (!args.includes('--no-browser')) openBrowser(url);
  return await new Promise<number>(() => {
    // Serves until the process is stopped.
  });
}

/** Opens a URL in the default browser; says where to go when there is none. */
function openBrowser(url: string): void {
  const [command, ...args] =
    process.platform === 'darwin'
      ? ['open', url]
      : process.platform === 'win32'
        ? ['cmd', '/c', 'start', '""', url]
        : ['xdg-open', url];
  try {
    const child = spawn(command as string, args, { stdio: 'ignore', detached: true });
    child.on('error', () => process.stdout.write(`Open ${url} in a browser.\n`));
    child.unref();
  } catch {
    process.stdout.write(`Open ${url} in a browser.\n`);
  }
}

function optionValue(options: readonly string[], name: string): string | undefined {
  const index = options.indexOf(name);
  if (index !== -1) return options[index + 1];
  return options.find((option) => option.startsWith(`${name}=`))?.slice(name.length + 1);
}

if (process.argv[1] !== undefined && import.meta.url.endsWith('/dist/main.js')) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      process.stderr.write(
        `apiprofiler: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
      );
      process.exitCode = 1;
    },
  );
}
